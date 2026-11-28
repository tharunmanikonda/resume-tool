# Job automation using ChatGPT and Codex Cloud

For the latest agreed end-to-end workflow, question-answering rules, real-site certificate blocker and future unattended mode, see [Cloud job application process](cloud-job-application-process.md). The notes below preserve earlier planning and milestone history.

Status: local probe and real default-cloud synthetic submission probe passed on 2026-11-08. Cloud success required disabling Chromium's inner sandbox for the explicitly approved diagnostic. No employer submission or production deployment. This replaces the earlier proposal requiring an external MCP backend.

## Submission feasibility gate

Actual cloud test update: after the user signed in, the web app exposed a default Cloud environment despite the earlier CLI returning no environments. A real cloud task installed Playwright 1.65.0 and Chromium 158.0.8127.18 on Debian 13.6 with Node 24.22.1. A loopback fixture server started, but the first Chromium launch with `chromiumSandbox: true` exited with SIGTRAP and `No usable sandbox!`. PDF creation, fill, upload, and submission were not reached in that first attempt. See `cloud-submission-runtime-result.json`. No security controls were disabled in that first attempt. That result blocks the tested sandboxed configuration, not every possible browser configuration. The user subsequently explicitly approved an isolated retry without Chromium's inner sandbox; that retry PASSED. Chromium created a PDF, filled the sample form, selected the PDF, checked fixture approval, submitted multipart data, and read browser confirmation. The server verified every field and the exact 14,474-byte PDF hash. Browser requests outside the loopback fixture were rejected. Cleanup confirmed the browser exited and the server closed. No outer cloud controls were changed. The approval covers only this synthetic diagnostic, not real employer pages.

Decision: proceed with the command-driven preparation and submission integration design because core cloud submission mechanics passed. Do not enable real-site unattended submission until its remaining gates pass. Codex reasoning can replace JEV's decisions, but a working browser executor is still required. Native browser use is documented as unsupported in Codex Cloud; that alone does not prove a separately launched Playwright process is impossible.

Added `ops/check_submission_runtime.mjs`. It binds a loopback-only fixture, launches sandboxed headless Chromium, fills synthetic candidate fields, creates and selects a PDF, posts a multipart form to the fixture, verifies the uploaded PDF hash, and reads back confirmation. Browser requests outside that fixture are aborted. No employer or real candidate data is involved.

The test passed locally on macOS arm64 on 2026-11-08. This establishes the probe works locally, not that Linux or Codex Cloud supports it. The initial restricted local execution could not bind a port; the successful run used normal local execution outside that restriction.

Cloud access: the CLI returned no tasks or selectable environments. After browser sign-in, the web app offered a default Cloud environment, and that environment ran both attempts. The earlier CLI result did not establish a lack of default web cloud execution.

The repository probe keeps sandboxing enabled by default. Do not silently change it to reproduce the isolated diagnostic. Configure the repository environment with Node dependencies, browser libraries, LibreOffice, and fonts; then determine an acceptable isolation configuration for real employer pages. The successful cloud task used its own equivalent fixture in a temporary project, not the uncommitted local repository script.

If the cloud probe fails because a dependency is missing, correct the setup and retry. If the runtime disallows browser launch or the required local communication, stop the Codex-Cloud-only browser submission route. If it passes, continue to read-only navigation on a target ATS, then controlled upload/form checks on an authorized test destination. A fixture pass does not establish employer network access, login, CAPTCHA handling, mobile approval, scheduling, or reliable success detection on actual ATS sites.

Plan A: Codex reasoning plus the repository's browser worker inside Codex Cloud, conditional on those tests. Plan B within the user's ChatGPT-only constraint: use ChatGPT Work's cloud browser only if exact resume transfer/upload and approval can be demonstrated. Otherwise offer generated resumes and prepared answers for manual submission; do not quietly add paid hosting or claim that full submission is supported.

## Requirements

ChatGPT app is the only interface, including on mobile. No additional hosting service. Generate resumes automatically and require approval before submitting each application. Use Codex reasoning instead of JEV's model dependency. Reuse existing resume rules, templates, rendering, and tracking where practical.

## Verified findings

Official documentation confirms remote repository command execution, mobile continuation, and repository skills in Codex Cloud. Environment creation/publishing happens on web or desktop. Tasks can continue while the user's computer is asleep.

A feasible preparation architecture is: Codex reads job data and candidate facts, decides eligibility, prepares structured resume content, runs deterministic checks, and invokes this repository's renderer. This is a proposed integration, not implemented behavior. Codex performs the reasoning directly; the subscription-oriented path must bypass existing external model API calls.

Local source inspection:

- job_discovery.py already supports Greenhouse, Lever, Ashby, Rippling, and Jobbie with normalized leads and deduplication.
- app.py currently calls /v1/responses for generation and /v1/decisions for classification. Cloud execution alone does not replace those API dependencies.
- resume_document_renderer.render_resume_document accepts finished structured resume content with no AI call. A local synthetic smoke check generated DOCX and reproducible JSON, verified the document content, and confirmed ai_calls == 0. Temporary outputs were removed.
- PDF conversion requires LibreOffice and fonts. Cloud installation, rendering, and layout remain untested.

The OpenAI Decisions API is a separate API endpoint, not the name of a special Codex subscription model. The active Codex model can perform the decision role instead; model access and usage limits depend on the account.

## Submission limitations

Codex Cloud documentation lists computer and browser use as unsupported. Shell access does not establish support for JEV's browser worker. Scripted Chromium has now passed the isolated cloud fixture with the inner sandbox disabled under explicit diagnostic approval. A sandboxed launch failed. This is not a supported-security assessment for untrusted employer pages.

ChatGPT Work separately documents a cloud browser on web/mobile, including sign-in on eligible Plus/Pro accounts during rollout. This is a potential route for approved submissions within ChatGPT. It does not establish access to Codex task files, resume uploads, or execution of JEV's worker. These require actual account testing.

No custom repository environment was created. A real task in the default cloud environment executed the synthetic probe. No employer form was filled and no real application was submitted.

## Remaining acceptance checks

1. Configure a private repository environment and verify discovery and read-only ATS navigation against allowed source hosts. Select an acceptable browser isolation strategy before visiting untrusted sites; the diagnostic sandbox exception must not become the production default without review.
2. Have Codex produce grounded resume JSON; validate and render DOCX/PDF with the required runtime and fonts.
3. Review and open generated files from the ChatGPT mobile app.
4. For Plan A, keep the exact PDF and approved answer snapshot in the same cloud worker. For Plan B only, verify transfer to ChatGPT Work's separate browser.
5. Test upload and form completion on one target ATS without submitting.
6. Submit one application only after explicit approval for the exact job/document/answers, and verify employer confirmation.
7. Test whether a cloud scheduled task can invoke this repository workflow. General scheduled-task support does not prove resumption of a published Codex environment.

## State and approvals

Saved Codex VM state is recoverable by default for up to seven days after the last turn/resume. New tasks have isolated workspaces. This is not an indefinite application database. Establish persistence/export within the user's accepted services. Do not silently introduce hosting or commit private resumes, credentials, or application records to GitHub.

Approval binds destination, job, exact PDF revision/hash, candidate identity, and answers. Material changes revoke approval. Missing facts/new questions return to review. An uncertain submission outcome must be reconciled before retrying.

## Implementation direction

Implemented the first command-driven preparation path in `cloud_application.py`: public Greenhouse job/question capture, candidate/evidence export, Codex-authored proposals, deterministic source/identity/option checks, and revision-specific document/review output. It contains no employer write operation. The existing API-based app and extension flow is unchanged. See `cloud-application-workflow.md` for commands and scope.

The real Censys job 8684280002 was read from the default cloud task using public HTTPS GET. Its original predecessor 8846269002 returned 404. The preview retains the seniority/experience gap, missing specialist evidence, location inconsistency, optional self-identification and unresolved required fields. A local one-page tailored PDF was visually inspected. Forty-one focused tests passed across preparation, existing rendering, and context handoff. Private candidate packages and generated files stay under ignored `outputs/`; they must not be committed to the public repository.

The default cloud task subsequently ran the actual preview pipeline with a minimal private evidence/proposal package and the pinned public renderer. It produced a one-page PDF and review artifacts, preserving the proposal and unknown answers. The PDF opened successfully in the ChatGPT web file viewer. Delivery required supported `/workspace/output` copies and ordinary `sandbox:` Markdown links; custom file-citation directives did not render. See `cloud-preparation-verification.json`. Actual phone access, published reusable setup, employer-browser isolation, approval-bound submission and scheduling remain separate gates.

Reuse selected JEV readers and form-mapping ideas where useful. Pin copied upstream code and retain its MIT notice. Previously inspected JEV code has a macOS Chrome path, visible local browser startup, external model calls, and unattended submission modes, so it is not cloud-compatible as-is.

An external MCP server, separate mobile UI, and paid hosting are not prerequisites for the preparation path. Browser submission and unattended scheduling remain separate verification gates.

## Sources

- https://learn.chatgpt.com/docs/environments/cloud-environments
- https://learn.chatgpt.com/docs/build-skills
- https://learn.chatgpt.com/docs/browser
- https://learn.chatgpt.com/docs/automations
- https://developers.openai.com/api/docs/guides/decisions
- Upstream previously inspected: https://github.com/qbeka/jev-job-search
