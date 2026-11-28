// Run inside the target Codex Cloud environment. No employer is contacted.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { platform, arch } from 'node:os';
import { chromium } from 'playwright';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const checks = [];
let browser;
let receipt;
let expectedPdf;
let origin;
const server = createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<html><body><h1>Synthetic application test</h1>
        <form method="post" action="/submit" enctype="multipart/form-data">
        <label>Name<input name="name" required></label>
        <label>Email<input name="email" type="email" required></label>
        <label>Resume<input name="resume" type="file" accept="application/pdf" required></label>
        <label><input name="approved" type="checkbox" required>Approve fixture submission</label>
        <button type="submit">Submit test</button></form></body></html>`);
      return;
    }
    if (req.method === 'POST' && req.url === '/submit') {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) throw new Error('Fixture upload exceeds size limit');
        chunks.push(chunk);
      }
      const request = new Request(`${origin}/submit`, {
        method: 'POST', headers: { 'content-type': req.headers['content-type'] },
        body: Buffer.concat(chunks),
      });
      const form = await request.formData();
      const file = form.get('resume');
      assert.equal(form.get('name'), 'Synthetic Candidate');
      assert.equal(form.get('email'), 'candidate@example.invalid');
      assert.equal(form.get('approved'), 'on');
      assert.equal(file.name, 'synthetic-resume.pdf');
      assert.equal(file.type, 'application/pdf');
      const received = Buffer.from(await file.arrayBuffer());
      assert.equal(hash(received), hash(expectedPdf));
      receipt = { confirmed: true, bytes: received.length, sha256: hash(received) };
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(receipt));
      return;
    }
    res.writeHead(404).end();
  } catch (error) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ confirmed: false, error: error.message }));
  }
});

try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
  checks.push('local fixture server');
  browser = await chromium.launch({
    headless: true, chromiumSandbox: true,
    ...(process.env.SUBMISSION_TEST_CHROMIUM_PATH
      ? { executablePath: process.env.SUBMISSION_TEST_CHROMIUM_PATH } : {}),
  });
  checks.push('sandboxed headless Chromium launch');
  const context = await browser.newContext();
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(origin);
  expectedPdf = await page.pdf({ format: 'A4' });
  assert.ok(expectedPdf.subarray(0, 5).equals(Buffer.from('%PDF-')));
  checks.push('synthetic PDF generation');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Synthetic Candidate');
  await page.getByRole('textbox', { name: 'Email' }).fill('candidate@example.invalid');
  await page.getByLabel('Resume').setInputFiles({
    name: 'synthetic-resume.pdf', mimeType: 'application/pdf', buffer: expectedPdf,
  });
  checks.push('form fill and PDF file selection');
  await page.getByRole('checkbox').check();
  await Promise.all([
    page.waitForURL(`${origin}/submit`),
    page.getByRole('button', { name: 'Submit test' }).click(),
  ]);
  assert.equal(receipt?.confirmed, true);
  assert.deepEqual(JSON.parse(await page.locator('body').innerText()), receipt);
  checks.push('multipart upload with exact PDF hash and confirmation readback');
  console.log(JSON.stringify({
    success: true, platform: platform(), arch: arch(), checks,
    scope: 'Local fixture only. Does not verify employer networking, login, CAPTCHA, mobile approval, or scheduling.',
  }, null, 2));
} catch (error) {
  console.log(JSON.stringify({ success: false, platform: platform(), checks, error: error.message }, null, 2));
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
