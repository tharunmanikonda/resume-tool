import "./job-site-config.js";

const DEFAULT_SERVER = "http://127.0.0.1:5001";
const LOCAL_SERVER_CANDIDATES = [
  DEFAULT_SERVER,
  "http://127.0.0.1:5002",
  "http://localhost:5001",
  "http://localhost:5002",
];

let activeServerUrl = "";
const AUTOFILL_SCRIPTS = ["autofill-config.js", "autofill-matcher.js", "autofill-content.js"];
const ATS_HOST_SUFFIXES = [
  "lever.co", "greenhouse.io", "workday.com", "myworkdayjobs.com", "myworkdaysite.com",
  "linkedin.com", "ashbyhq.com", "ashby.com", "icims.com", "taleo.net", "oraclecloud.com",
  "smartrecruiters.com", "jobvite.com", "avature.net", "successfactors.com", "phenompeople.com",
  "phenom.com", "careers.google.com", "google.com", "dice.com",
];
const autofillProfileCache = new Map();
const autofillProfileRequests = new Map();
const applicationScanTimers = new Map();

async function configuredServerUrl() {
  const stored = await chrome.storage.local.get("resumeServerUrl");
  return String(stored.resumeServerUrl || DEFAULT_SERVER).replace(/\/$/, "");
}

async function probeServer(base) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1400);
  try {
    const response = await fetch(`${base}/api/extension/status`, { signal: controller.signal });
    if (!response.ok) return false;
    const payload = await response.json().catch(() => null);
    return !!payload?.success;
  } catch (_) {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function serverUrl({ forceDiscovery = false } = {}) {
  if (activeServerUrl && !forceDiscovery) return activeServerUrl;
  const configured = await configuredServerUrl();
  const candidates = [...new Set([configured, ...LOCAL_SERVER_CANDIDATES])];
  for (const candidate of candidates) {
    if (await probeServer(candidate)) {
      activeServerUrl = candidate;
      if (candidate !== configured) {
        await chrome.storage.local.set({ resumeServerUrl: candidate });
      }
      return candidate;
    }
  }
  activeServerUrl = "";
  return configured;
}

async function configureExtension() {
  const stored = await chrome.storage.local.get("resumeServerUrl");
  if (!stored.resumeServerUrl) await chrome.storage.local.set({ resumeServerUrl: DEFAULT_SERVER });
  if (chrome.sidePanel?.setPanelBehavior) {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
  }
  const jobsTabs = await chrome.tabs.query({ url: [
    "https://www.linkedin.com/jobs/*",
    "https://hiring.cafe/*",
    "https://www.hiring.cafe/*",
    "https://hiringcafe.com/*",
    "https://www.hiringcafe.com/*",
    "https://www.dice.com/*",
    "https://dice.com/*",
    "https://jobs.dover.com/*",
    "*://jobs.lever.co/*",
    "*://boards.greenhouse.io/*",
    "*://*.greenhouse.io/*",
    "*://jobs.ashbyhq.com/*",
    "*://*.ashbyhq.com/*",
    "*://ats.rippling.com/*",
    "*://*.rippling.com/*",
  ] });
  await Promise.all(jobsTabs.map((tab) => {
    if (!tab.id) return Promise.resolve();
    const script = jobReaderScriptForUrl(tab.url);
    return script
      ? chrome.scripting.executeScript({ target: { tabId: tab.id }, files: [script] }).catch(() => {})
      : Promise.resolve();
  }));
  const webTabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  await Promise.all(webTabs.filter((tab) => isInspectableWebUrl(tab.url)).map((tab) => {
    if (!tab.id) return Promise.resolve();
    return chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["application-assistant.js"] }).catch(() => {});
  }));
  await Promise.all(webTabs.filter((tab) => !isSupportedJobReaderUrl(tab.url) || globalThis.ResumeJobSites.platform(tab.url)).map((tab) => {
    if (!tab.id) return Promise.resolve();
    return chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["panel-host.js"] }).catch(() => {});
  }));
  await Promise.all(webTabs.filter((tab) => isKnownAtsUrl(tab.url)).map((tab) => ensureAutofillRuntime(tab)));
  await Promise.all(webTabs.filter((tab) => isInspectableWebUrl(tab.url)).map((tab) => chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["job-site-config.js", "job-board-content-script.js", "resume-pill.js"] }).catch(() => {})));
}

configureExtension();
chrome.runtime.onInstalled.addListener(configureExtension);
chrome.runtime.onStartup.addListener(configureExtension);

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.resumeServerUrl) {
    activeServerUrl = "";
    autofillProfileCache.clear();
  }
});

function isLinkedInJobsUrl(url) {
  return String(url || "").startsWith("https://www.linkedin.com/jobs/");
}

function isDiceUrl(url) {
  try {
    const parsed = new URL(String(url || ""));
    return parsed.protocol === "https:" && ["dice.com", "www.dice.com"].includes(parsed.hostname.toLowerCase());
  } catch (_) {
    return false;
  }
}

function isDiceJobDetailUrl(url) {
  if (!isDiceUrl(url)) return false;
  return /^\/job-detail\/[^/]+\/?$/i.test(new URL(String(url)).pathname);
}

function isHiringCafeUrl(url) {
  try {
    const parsed = new URL(String(url || ""));
    return parsed.protocol === "https:" && ["hiring.cafe", "www.hiring.cafe", "hiringcafe.com", "www.hiringcafe.com"].includes(parsed.hostname.toLowerCase());
  } catch (_) {
    return false;
  }
}

function isHiringCafeJobUrl(url) {
  if (!isHiringCafeUrl(url)) return false;
  const parsed = new URL(url);
  return /^\/job\/[^/]+\/?$/.test(parsed.pathname) || Boolean(parsed.searchParams.get("v"));
}

function isSupportedJobReaderUrl(url) {
  return Boolean(globalThis.ResumeJobSites.platform(url)) || isLinkedInJobsUrl(url) || isHiringCafeUrl(url) || isDiceUrl(url) || isSupportedAtsJobUrl(url);
}

function jobReaderScriptForUrl(url) {
  if (isLinkedInJobsUrl(url)) return "content-script.js";
  if (isDiceUrl(url)) return "dice-content-script.js";
  if (isHiringCafeUrl(url)) return "hiringcafe-content-script.js";
  if (isSupportedAtsJobUrl(url)) return "ats-content-script.js";
  if (globalThis.ResumeJobSites.platform(url) || isInspectableWebUrl(url)) return "job-board-content-script.js";
  return "";
}

function isSupportedAtsJobUrl(url) {
  try {
    const parsed = new URL(String(url || ""));
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    if (host === "jobs.dover.com") return /^\/[a-f0-9-]{36}\/[a-f0-9-]{36}\/?$/i.test(parsed.pathname);
    if (host === "jobs.lever.co" || host.endsWith(".lever.co")) return path.split("/").filter(Boolean).length >= 2;
    if (host === "boards.greenhouse.io" || host.endsWith(".greenhouse.io")) return path.includes("/jobs/") || parsed.searchParams.has("gh_jid");
    if (host === "jobs.ashbyhq.com" || host.endsWith(".ashbyhq.com") || host.endsWith(".ashby.com")) return path.split("/").filter(Boolean).length >= 2;
    if (host === "ats.rippling.com" || host.endsWith(".rippling.com")) return path.includes("/jobs/") || path.includes("/job/");
    return false;
  } catch (_) {
    return false;
  }
}

function isKnownAtsUrl(url) {
  try {
    const host = new URL(String(url || "")).hostname.toLowerCase();
    return ATS_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  } catch (_) {
    return false;
  }
}

function isInspectableWebUrl(url) {
  try {
    const parsed = new URL(String(url || ""));
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    return !["127.0.0.1", "localhost"].includes(parsed.hostname.toLowerCase());
  } catch (_) {
    return false;
  }
}

function applicationApprovalKey(tabId) {
  return `resumeAutofillApproval:${tabId}`;
}

function applicationScope(url) {
  const parsed = new URL(String(url || ""));
  const identifierKeys = [
    "currentJobId", "jobId", "job_id", "jobReqId", "requisitionId", "requisition_id",
    "gh_jid", "lever-origin", "postingId",
  ];
  for (const key of identifierKeys) {
    const value = parsed.searchParams.get(key);
    if (value) return `${parsed.origin}|${key}:${value}`;
  }
  const pathname = parsed.pathname
    .replace(/\/+/g, "/")
    .replace(/\/(apply|application)(?:\/.*)?$/i, "/$1")
    .replace(/\/$/, "");
  return `${parsed.origin}${pathname}`;
}

async function applicationApproval(tab) {
  if (!tab?.id || !isInspectableWebUrl(tab.url)) return null;
  const key = applicationApprovalKey(tab.id);
  const stored = await chrome.storage.session.get(key);
  const approval = stored[key];
  if (!approval) return null;
  const origin = new URL(tab.url).origin;
  const scope = applicationScope(tab.url);
  if (
    approval.origin !== origin
    || approval.scope !== scope
    || Number(approval.expiresAt || 0) <= Date.now()
  ) {
    await chrome.storage.session.remove(key);
    return null;
  }
  return approval;
}

async function setApplicationApproval(tab, identityId = "") {
  const key = applicationApprovalKey(tab.id);
  const approval = {
    mode: "application",
    origin: new URL(tab.url).origin,
    scope: applicationScope(tab.url),
    identityId: String(identityId || ""),
    approvedAt: Date.now(),
    expiresAt: Date.now() + 2 * 60 * 60 * 1000,
  };
  await chrome.storage.session.set({ [key]: approval });
  return approval;
}

async function clearApplicationApproval(tabId) {
  if (tabId) await chrome.storage.session.remove(applicationApprovalKey(tabId));
}

async function ensureAutofillRuntime(tab, { allowGeneric = false } = {}) {
  if (!tab?.id || !isInspectableWebUrl(tab.url)) return false;
  if (!allowGeneric && !isKnownAtsUrl(tab.url)) return false;
  if (allowGeneric) {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      files: AUTOFILL_SCRIPTS,
    }).catch(() => {});
    return true;
  }
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "AUTOFILL_SCAN_FRAME" }, { frameId: 0 });
  } catch (_) {
    await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: AUTOFILL_SCRIPTS }).catch(() => {});
  }
  return true;
}

async function activeWebTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

async function sendToAutofillFrames(tab, message, { allowGeneric = true } = {}) {
  if (!tab?.id || !isInspectableWebUrl(tab.url)) return [];
  if (!allowGeneric && !isKnownAtsUrl(tab.url)) return [];
  await ensureAutofillRuntime(tab, { allowGeneric });
  const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id }).catch(() => [{ frameId: 0 }]);
  const responses = await Promise.all((frames || [{ frameId: 0 }]).map(async (frame) => {
    try {
      return await chrome.tabs.sendMessage(tab.id, message, { frameId: frame.frameId });
    } catch (_) {
      return null;
    }
  }));
  return responses.filter(Boolean);
}

function aggregateAutofillStatus(tab, responses, { genericInspection = false } = {}) {
  const statuses = responses.filter((item) => item && typeof item.totalFields === "number");
  const fields = statuses.flatMap((item) => item.fields || []);
  const questionMap = new Map();
  fields.filter((field) => field.applicationQuestion && !field.filled).forEach((field) => {
    const key = field.questionId || `${field.frameUrl || ""}|${field.name || ""}|${field.label || ""}`;
    if (!questionMap.has(key)) questionMap.set(key, field);
  });
  return {
    success: true,
    supported: Boolean(tab && (isKnownAtsUrl(tab.url) || genericInspection && isInspectableWebUrl(tab.url))),
    pageUrl: tab?.url || "",
    pageTitle: tab?.title || "",
    platform: statuses.find((item) => item.platform && item.platform !== "generic")?.platform || statuses[0]?.platform || "",
    applicationPage: statuses.some((item) => item.applicationPage),
    totalFields: statuses.reduce((sum, item) => sum + item.totalFields, 0),
    filledFields: statuses.reduce((sum, item) => sum + item.filledFields, 0),
    matchedFields: statuses.reduce((sum, item) => sum + item.matchedFields, 0),
    fileFields: statuses.reduce((sum, item) => sum + item.fileFields, 0),
    continueEnabled: statuses.some((item) => item.continueEnabled !== false),
    fields,
    questions: Array.from(questionMap.values()),
  };
}

async function refreshAutofillStatusForTab(
  tab,
  {
    identityId = "",
    genericInspection = true,
    notifyPage = true,
  } = {},
) {
  if (!tab?.id || !isInspectableWebUrl(tab.url)) {
    return aggregateAutofillStatus(tab, [], { genericInspection: false });
  }
  const responses = await sendToAutofillFrames(
    tab,
    { type: "AUTOFILL_SCAN_FRAME", identityId },
    { allowGeneric: genericInspection },
  );
  const status = aggregateAutofillStatus(tab, responses, { genericInspection });
  if (notifyPage) {
    chrome.tabs.sendMessage(tab.id, { type: "AUTOFILL_PAGE_STATUS", status }).catch(() => {});
  }
  if (tab.active) {
    chrome.runtime.sendMessage({ type: "AUTOFILL_ACTIVE_STATUS_CHANGED", tabId: tab.id, status }).catch(() => {});
  }
  return status;
}

function scheduleApplicationScan(tabId, delay = 450) {
  clearTimeout(applicationScanTimers.get(tabId));
  applicationScanTimers.set(tabId, setTimeout(async () => {
    applicationScanTimers.delete(tabId);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || !isInspectableWebUrl(tab.url)) return;
    await refreshAutofillStatusForTab(tab).catch(() => {});
  }, delay));
}

async function getAutofillProfile(identityId = "") {
  const key = String(identityId || "");
  const cached = autofillProfileCache.get(key);
  if (cached && Date.now() - cached.at < 30000) return cached.value;
  if (autofillProfileRequests.has(key)) return autofillProfileRequests.get(key);
  const query = key ? `?identity_id=${encodeURIComponent(key)}` : "";
  const request = apiRequest({ path: `/api/extension/autofill-profile${query}` })
    .then((payload) => {
      autofillProfileCache.set(key, { at: Date.now(), value: payload });
      return payload;
    })
    .finally(() => autofillProfileRequests.delete(key));
  autofillProfileRequests.set(key, request);
  return request;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

async function resumeFileForDraft(draftId) {
  const draftResult = await apiRequest({ path: `/api/extension/drafts/${encodeURIComponent(draftId)}` });
  const draft = draftResult.draft;
  if (!draft?.pdf_path || draft.pdf_stale || draft.status !== "pdf_ready" || Number(draft.pdf_revision || 0) !== Number(draft.resume_revision || 1)) throw new Error("Generate the latest PDF before attaching it.");
  const base = await serverUrl();
  const response = await fetch(`${base}/api/download?path=${encodeURIComponent(draft.pdf_path)}&preview=true`);
  if (!response.ok) throw new Error("The generated resume file is unavailable.");
  return {
    base64: arrayBufferToBase64(await response.arrayBuffer()),
    filename: String(draft.pdf_path).split(/[\\/]/).pop() || "resume.pdf",
    mimeType: response.headers.get("content-type") || "application/pdf",
  };
}

function currentRecentPdfDrafts(drafts) {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  return (drafts || [])
    .filter((draft) => {
      const generatedAt = new Date(draft?.pdf_generated_at || "").getTime();
      return Boolean(
        draft?.pdf_path
        && !draft.pdf_stale
        && Number(draft.pdf_revision || 0) === Number(draft.resume_revision || 1)
        && Number.isFinite(generatedAt)
        && generatedAt >= cutoff
      );
    })
    .sort((left, right) => (
      new Date(right.pdf_generated_at || "").getTime()
      - new Date(left.pdf_generated_at || "").getTime()
    ));
}

async function recentPdfDrafts() {
  const payload = await apiRequest({ path: "/api/extension/drafts?limit=50" });
  return currentRecentPdfDrafts(payload.drafts);
}

async function latestRecentPdfDraft() {
  return (await recentPdfDrafts())[0] || null;
}

function resumeDraftOption(draft) {
  return {
    id: draft.id,
    company_name: draft.company_name || "",
    role_title: draft.role_title || "",
    pdf_generated_at: draft.pdf_generated_at || "",
    filename: String(draft.pdf_path || "").split(/[\\/]/).pop() || "resume.pdf",
    resume_revision: draft.resume_revision,
  };
}

async function attachResumeForDraft(tab, selectedDraft) {
  if (!selectedDraft) {
    throw new Error("Generate a new PDF in the Resume tab before attaching it.");
  }
  const file = await resumeFileForDraft(selectedDraft.id);
  const responses = await sendToAutofillFrames(tab, {
    type: "AUTOFILL_ATTACH_FRAME",
    ...file,
  });
  const attached = responses.find((item) => item.success);
  if (!attached) {
    throw new Error(
      responses.find((item) => item.error)?.error
      || "No compatible resume upload field was found.",
    );
  }
  const status = await refreshAutofillStatusForTab(tab);
  return {
    ...attached,
    status,
    draft: resumeDraftOption(selectedDraft),
  };
}

async function answerApplicationQuestion(message) {
  const question = String(message.question || "").replace(/\s+/g, " ").trim();
  const questionId = String(message.questionId || "").trim();
  if (!question || !questionId) throw new Error("Select an application question first.");

  const draftPayload = await apiRequest({ path: "/api/extension/drafts?limit=50" });
  const availableDrafts = currentRecentPdfDrafts(draftPayload.drafts);
  const requestedDraftId = String(message.draftId || "").trim();
  const selectedDraft = requestedDraftId
    ? availableDrafts.find((draft) => draft.id === requestedDraftId)
    : availableDrafts[0];
  if (!selectedDraft) {
    throw new Error(
      requestedDraftId
        ? "The selected resume is no longer current. Choose another PDF generated in the last 24 hours."
        : "Generate a new PDF before asking AI. Answers use PDFs from the last 24 hours.",
    );
  }

  const response = await apiRequest({
    path: `/api/extension/drafts/${encodeURIComponent(selectedDraft.id)}/application-answer`,
    method: "POST",
    body: {
      question,
      max_characters: Math.max(0, Number(message.maxLength || 0)),
    },
  });
  const answer = String(response.answer?.answer || "").trim();
  if (!answer) throw new Error("The AI returned an empty answer.");

  const storageKey = `resumeAutofillAnswers:${selectedDraft.id}`;
  const stored = await chrome.storage.local.get(storageKey);
  const existing = stored[storageKey] && typeof stored[storageKey] === "object"
    ? stored[storageKey]
    : {};
  const saved = {
    answer,
    resume_revision: selectedDraft.resume_revision,
    created_at: new Date().toISOString(),
  };
  await chrome.storage.local.set({
    [storageKey]: { ...existing, [questionId]: saved },
  });
  return {
    success: true,
    answer,
    questionId,
    draft: {
      id: selectedDraft.id,
      company_name: selectedDraft.company_name || "",
      role_title: selectedDraft.role_title || "",
      resume_revision: selectedDraft.resume_revision,
    },
  };
}

async function ensureJobReader(tab) {
  const script = jobReaderScriptForUrl(tab?.url);
  if (!tab?.id || !script) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "READ_JOB_CONTEXT" });
  } catch (_) {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["job-site-config.js", script] });
  }
}

async function activeJobTab() {
  const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const active = activeTabs.find((tab) => isSupportedJobReaderUrl(tab.url));
  if (active) return active;
  const activeWeb = activeTabs.find((tab) => isInspectableWebUrl(tab.url));
  if (activeWeb) return activeWeb;
  const tabs = await chrome.tabs.query({ url: [
    "https://www.linkedin.com/jobs/*",
    "https://hiring.cafe/*",
    "https://www.hiring.cafe/*",
    "https://hiringcafe.com/*",
    "https://www.hiringcafe.com/*",
    "https://www.dice.com/job-detail/*",
    "https://dice.com/job-detail/*",
    "https://jobs.dover.com/*",
    "*://jobs.lever.co/*",
    "*://boards.greenhouse.io/*",
    "*://*.greenhouse.io/*",
    "*://jobs.ashbyhq.com/*",
    "*://*.ashbyhq.com/*",
    "*://ats.rippling.com/*",
    "*://*.rippling.com/*",
  ] });
  return tabs
    .filter((tab) => isLinkedInJobsUrl(tab.url) || isDiceJobDetailUrl(tab.url) || isHiringCafeJobUrl(tab.url) || isSupportedAtsJobUrl(tab.url))
    .sort((left, right) => (right.lastAccessed || 0) - (left.lastAccessed || 0))[0] || null;
}

async function contextForTab(tabId) {
  if (!tabId) return null;
  const key = `jobContext:${tabId}`;
  const legacyKey = `linkedinJobContext:${tabId}`;
  const stored = await chrome.storage.session.get([key, legacyKey]);
  return stored[key] || stored[legacyKey] || null;
}

async function apiRequest(message) {
  const base = await serverUrl();
  const request = async (serverBase) => {
    if (message.storageToken) {
      const endpoint = new URL(serverBase);
      if (endpoint.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) {
        throw new Error("Resume storage requires HTTPS for remote servers.");
      }
    }
    const response = await fetch(`${serverBase}${message.path}`, {
      method: message.method || "GET",
      headers: { ...(message.body === undefined ? {} : { "Content-Type": "application/json" }), ...(message.storageToken ? { Authorization: `Bearer ${message.storageToken}` } : {}) },
      body: message.body === undefined ? undefined : JSON.stringify(message.body),
      ...(message.storageToken ? { redirect: "error" } : {}),
    });
    const payload = await response.json().catch(() => ({ success: false, error: `Server returned ${response.status}` }));
    return { response, payload };
  };

  let result;
  try {
    result = await request(base);
  } catch (error) {
    if (message.storageToken) throw error;
    const discovered = await serverUrl({ forceDiscovery: true });
    result = await request(discovered);
  }
  if (result.response.status === 404 && !message.storageToken) {
    const discovered = await serverUrl({ forceDiscovery: true });
    if (discovered !== base) result = await request(discovered);
  }
  if (!result.response.ok) throw new Error(result.payload.error || `Request failed (${result.response.status})`);
  return result.payload;
}

const jobContextTokens = new Map();
const jobDateRequests = new Map();

function greenhouseJobApiUrl(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || !(host === "greenhouse.io" || host.endsWith(".greenhouse.io"))) return "";
    const parts = url.pathname.split("/").filter(Boolean);
    const id = url.pathname.match(/\/jobs\/(\d+)/)?.[1] || url.searchParams.get("gh_jid");
    const label = host.split(".")[0];
    const board = ["boards", "job-boards"].includes(label) ? parts[0] : label;
    if (!/^\d+$/.test(id || "") || !/^[a-z0-9_-]+$/i.test(board || "")) return "";
    return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${id}`;
  } catch (_) {
    return "";
  }
}

async function fetchJobDates(context) {
  const endpoint = greenhouseJobApiUrl(context.url);
  if (!endpoint) return null;
  const cached = jobDateRequests.get(endpoint);
  if (cached && Date.now() - cached.at < 300000) return cached.promise;
  const promise = (async () => {
    try {
      const response = await fetch(endpoint, { credentials: "omit", signal: AbortSignal.timeout(4000) });
      if (!response.ok) return null;
      const job = await response.json();
      if (String(job.id) !== endpoint.split("/").pop()) return null;
      const dates = {};
      if (typeof job.first_published === "string" && Number.isFinite(Date.parse(job.first_published))) {
        dates.posted_at = job.first_published;
        dates.posted_at_source = "greenhouse_api";
      }
      if (typeof job.updated_at === "string" && Number.isFinite(Date.parse(job.updated_at))) dates.updated_at = job.updated_at;
      return Object.keys(dates).length ? dates : null;
    } catch (_) {
      return null;
    }
  })();
  jobDateRequests.set(endpoint, { at: Date.now(), promise });
  return promise;
}

async function publishJobContext(tabId, context, token) {
  if (jobContextTokens.get(tabId) !== token) return;
  await chrome.storage.session.set({ [`jobContext:${tabId}`]: context });
  if (jobContextTokens.get(tabId) !== token) return;
  chrome.action.setBadgeBackgroundColor({ color: "#0f9f78", tabId }).catch(() => {});
  chrome.action.setBadgeText({ text: "JOB", tabId }).catch(() => {});
  chrome.runtime.sendMessage({ type: "JOB_CONTEXT_CHANGED", tabId, context }).catch(() => {});
  chrome.tabs.sendMessage(tabId, { type: "RESUME_PILL_CONTEXT", context }).catch(() => {});
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "JOB_CONTEXT") {
    const tabId = sender.tab?.id;
    if (!tabId) return false;
    const token = Symbol();
    jobContextTokens.set(tabId, token);
    const context = message.context;
    publishJobContext(tabId, context, token)
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    fetchJobDates(context).then((dates) => {
      if (!dates || jobContextTokens.get(tabId) !== token) return;
      return publishJobContext(tabId, { ...context, source_metadata: { ...context.source_metadata, ...dates } }, token);
    }).catch(() => {});
    return true;
  }

  if (message?.type === "GREENHOUSE_SEARCH_RESULTS") {
    apiRequest({
      path: "/api/job-leads/import-greenhouse-search",
      method: "POST",
      body: { search_url: message.search_url || "", results: message.results || [] },
    })
      .then((payload) => sendResponse(payload))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "JOB_CONTEXT_CLEARED") {
    const tabId = sender.tab?.id;
    if (!tabId) return false;
    jobContextTokens.delete(tabId);
    chrome.storage.session.remove([`jobContext:${tabId}`, `linkedinJobContext:${tabId}`]).then(() => {
      chrome.action.setBadgeText({ text: "", tabId }).catch(() => {});
      chrome.runtime.sendMessage({ type: "JOB_CONTEXT_CHANGED", tabId, context: null }).catch(() => {});
      chrome.tabs.sendMessage(tabId, { type: "RESUME_PILL_CONTEXT", context: null }).catch(() => {});
      sendResponse({ success: true });
    });
    return true;
  }

  if (message?.type === "TOGGLE_ACTIVE_RESUME_PANEL") {
    const tabId = sender.tab?.id;
    if (!tabId) return false;
    chrome.tabs.sendMessage(tabId, { type: "TOGGLE_RESUME_PANEL" }).catch(() => {
      if (sender.tab?.windowId && chrome.sidePanel?.open) {
        chrome.sidePanel.open({ windowId: sender.tab.windowId }).catch(() => {});
      }
    });
    sendResponse({ success: true });
    return false;
  }

  if (message?.type === "GET_ACTIVE_CONTEXT") {
    activeJobTab()
      .then(async (tab) => {
        await ensureJobReader(tab).catch(() => {});
        if (message.forceRefresh && tab) {
          await new Promise((resolve) => setTimeout(resolve, 700));
        }
        return { tab, context: tab ? await contextForTab(tab.id) : null };
      })
      .then(sendResponse)
      .catch((error) => sendResponse({ error: error.message }));
    return true;
  }

  if (message?.type === "API_REQUEST") {
    if (message.storageToken && (sender.id !== chrome.runtime.id ||
        !String(sender.url || "").startsWith(chrome.runtime.getURL("sidepanel.html")) ||
        !/^\/api\/extension\/drafts\/[A-Za-z0-9_-]+\/save-resume$/.test(message.path || ""))) {
      sendResponse({ success: false, error: "Storage requests must come from the resume panel." });
      return false;
    }
    apiRequest(message)
      .then((payload) => {
        if (String(message.path || "").includes("/autofill-profile") && message.method && message.method !== "GET") {
          autofillProfileCache.clear();
        }
        sendResponse(payload);
      })
      .catch((error) => sendResponse({ success: false, error: error.message, connectionError: true }));
    return true;
  }

  if (message?.type === "AUTOFILL_GET_PROFILE") {
    getAutofillProfile(message.identityId)
      .then((payload) => sendResponse({ success: true, profile: payload.profile, application: payload.application }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "AUTOFILL_GET_ACTIVE_STATUS") {
    activeWebTab()
      .then((tab) => refreshAutofillStatusForTab(tab, {
        identityId: message.identityId || "",
        genericInspection: Boolean(message.inspectGeneric),
      }))
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "AUTOFILL_FILL_ACTIVE") {
    activeWebTab()
      .then(async (tab) => {
        const responses = await sendToAutofillFrames(tab, {
          type: "AUTOFILL_FILL_FRAME",
          identityId: message.identityId || "",
          approved: true,
          safeOnly: Boolean(message.safeOnly),
          overwriteExisting: Boolean(message.overwriteExisting),
        });
        const filledCount = responses.reduce((sum, item) => sum + Number(item.filledCount || 0), 0);
        const skippedCount = responses.reduce((sum, item) => sum + Number(item.skippedCount || 0), 0);
        const errors = responses.flatMap((item) => item.errors || []);
        const status = await refreshAutofillStatusForTab(tab, { identityId: message.identityId || "" });
        return { success: filledCount > 0, filledCount, skippedCount, errors, status };
      })
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "AUTOFILL_FILL_SINGLE") {
    activeWebTab()
      .then(async (tab) => {
        const responses = await sendToAutofillFrames(tab, {
          type: "AUTOFILL_FILL_FIELD",
          identityId: message.identityId || "",
          approved: true,
          fieldName: message.fieldName || "",
          fieldLabel: message.fieldLabel || "",
          overwriteExisting: message.overwriteExisting !== false,
        });
        const filledCount = responses.reduce((sum, item) => sum + Number(item.filledCount || 0), 0);
        const status = await refreshAutofillStatusForTab(tab, { identityId: message.identityId || "" });
        return { success: filledCount > 0, filledCount, status };
      })
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "AUTOFILL_WORKDAY_EXPERIENCE") {
    const requestedDraftId = String(message.draftId || "").trim();
    activeWebTab()
      .then(async (tab) => {
        const draftPayload = await apiRequest({ path: `/api/extension/drafts/${encodeURIComponent(requestedDraftId)}` });
        const experience = draftPayload?.draft?.preview?.experience
          || draftPayload?.draft?.resume_snapshot?.experience
          || draftPayload?.draft?.resume_content?.experience
          || [];
        if (!experience.length) throw new Error("No structured experience JSON found in the selected resume draft.");
        const responses = await sendToAutofillFrames(tab, {
          type: "AUTOFILL_FILL_WORKDAY_EXPERIENCE",
          experience,
          overwriteExisting: Boolean(message.overwriteExisting),
          onlyIndex: Number.isInteger(message.onlyIndex) ? message.onlyIndex : null,
        });
        const filledCount = responses.reduce((sum, item) => sum + Number(item.filledCount || 0), 0);
        const status = await refreshAutofillStatusForTab(tab, { identityId: message.identityId || "" });
        return { success: filledCount > 0, filledCount, status, error: responses.find((r) => r.error)?.error };
      })
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "AUTOFILL_WORKDAY_EDUCATION") {
    const requestedDraftId = String(message.draftId || "").trim();
    activeWebTab()
      .then(async (tab) => {
        const draftPayload = await apiRequest({ path: `/api/extension/drafts/${encodeURIComponent(requestedDraftId)}` });
        const education = draftPayload?.draft?.preview?.education
          || draftPayload?.draft?.resume_snapshot?.education
          || [];
        if (!education.length) throw new Error("No structured education JSON found in the selected resume draft.");
        const responses = await sendToAutofillFrames(tab, {
          type: "AUTOFILL_FILL_WORKDAY_EDUCATION",
          education,
          overwriteExisting: Boolean(message.overwriteExisting),
        });
        const filledCount = responses.reduce((sum, item) => sum + Number(item.filledCount || 0), 0);
        const status = await refreshAutofillStatusForTab(tab, { identityId: message.identityId || "" });
        return { success: filledCount > 0, filledCount, status, error: responses.find((r) => r.error)?.error };
      })
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "AUTOFILL_GET_PAGE_STATE") {
    activeWebTab()
      .then(async (tab) => {
        const responses = await sendToAutofillFrames(tab, {
          type: "AUTOFILL_GET_PAGE_STATE",
          identityId: message.identityId || "",
        });
        const primary = responses.find((r) => r?.success && (r.screeningQuestions?.length || r.fileFields?.length || r.step !== "application")) || responses.find((r) => r?.success);
        return primary || { success: false, error: "Could not inspect page state." };
      })
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "AUTOFILL_FILL_ANSWERS") {
    activeWebTab()
      .then(async (tab) => {
        const responses = await sendToAutofillFrames(tab, {
          type: "AUTOFILL_FILL_ANSWERS",
          answers: message.answers || [],
          overwriteExisting: Boolean(message.overwriteExisting),
        });
        const filledCount = responses.reduce((sum, item) => sum + Number(item.filledCount || 0), 0);
        const status = await refreshAutofillStatusForTab(tab, { identityId: message.identityId || "" });
        return { success: filledCount > 0, filledCount, status };
      })
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "AUTOFILL_WORKDAY_AUTH") {
    activeWebTab()
      .then(async (tab) => {
        const identityId = String(message.identityId || "");
        const [profileData, stored] = await Promise.all([
          getAutofillProfile(identityId),
          chrome.storage.local.get("workdayAccountPassword"),
        ]);
        const email = profileData?.profile?.email || profileData?.email || "";
        const password = message.password || stored?.workdayAccountPassword || "";
        if (!email) throw new Error("No email found on the selected contact identity.");
        const responses = await sendToAutofillFrames(tab, {
          type: "AUTOFILL_FILL_WORKDAY_AUTH",
          email,
          password,
        });
        const filledCount = responses.reduce((sum, item) => sum + Number(item.filledCount || 0), 0);
        const needPassword = responses.some((r) => r.needsPassword);
        if (!filledCount && needPassword && !password) {
          throw new Error("Set your Workday/ATS password in Autofill Profile or Extension Settings first.");
        }
        return { success: filledCount > 0, filledCount, error: responses.find((r) => r.error)?.error };
      })
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "AUTOFILL_ATTACH_RESUME") {
    const requestedDraftId = String(message.draftId || "").trim();
    const requestedTab = sender.tab?.id && isInspectableWebUrl(sender.tab.url)
      ? Promise.resolve(sender.tab)
      : activeWebTab();
    Promise.all([requestedTab, recentPdfDrafts()])
      .then(([tab, drafts]) => {
        const selectedDraft = drafts.find((draft) => draft.id === requestedDraftId);
        if (!selectedDraft) {
          throw new Error("The selected resume is no longer current. Choose another PDF generated in the last 24 hours.");
        }
        return attachResumeForDraft(tab, selectedDraft);
      })
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "AUTOFILL_GET_RECENT_RESUMES") {
    recentPdfDrafts()
      .then((drafts) => sendResponse({
        success: true,
        drafts: drafts.map(resumeDraftOption),
      }))
      .catch((error) => sendResponse({ success: false, error: error.message, drafts: [] }));
    return true;
  }

  if (message?.type === "AUTOFILL_ATTACH_CURRENT_RESUME") {
    const tab = sender.tab;
    if (!tab?.id || !isInspectableWebUrl(tab.url)) {
      sendResponse({ success: false, error: "Open a job application page first." });
      return false;
    }
    latestRecentPdfDraft()
      .then((draft) => attachResumeForDraft(tab, draft))
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "AUTOFILL_ANSWER_QUESTION") {
    answerApplicationQuestion(message)
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "AUTOFILL_STATUS_CHANGED") {
    if (sender.tab?.id) scheduleApplicationScan(sender.tab.id);
    sendResponse({ success: true });
    return false;
  }

  if (message?.type === "AUTOFILL_APPLICATION_CANDIDATE") {
    const tab = sender.tab;
    if (!tab?.id || !isInspectableWebUrl(tab.url)) {
      sendResponse({ success: false, error: "This page cannot be inspected." });
      return false;
    }
    refreshAutofillStatusForTab(tab)
      .then((status) => sendResponse({ success: true, status }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "AUTOFILL_APPLICATION_GONE") {
    const tabId = sender.tab?.id;
    clearApplicationApproval(tabId)
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "AUTOFILL_GET_APPROVAL") {
    applicationApproval(sender.tab)
      .then((approval) => sendResponse({ success: true, approval }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "AUTOFILL_CONFIRM_FILL") {
    const tab = sender.tab;
    if (!tab?.id || !isInspectableWebUrl(tab.url)) {
      sendResponse({ success: false, error: "Open a job application page first." });
      return false;
    }
    (async () => {
      const statusBefore = await refreshAutofillStatusForTab(tab);
      if (!statusBefore.applicationPage) throw new Error("No job application form was detected on this page.");
      const identityId = String(message.identityId || "");
      if (message.mode === "application" && statusBefore.continueEnabled !== false) {
        await setApplicationApproval(tab, identityId);
      } else {
        await clearApplicationApproval(tab.id);
      }
      const responses = await sendToAutofillFrames(tab, {
        type: "AUTOFILL_FILL_FRAME",
        identityId,
        approved: true,
        safeOnly: true,
        overwriteExisting: Boolean(message.overwriteExisting),
      });
      const filledCount = responses.reduce((sum, item) => sum + Number(item.filledCount || 0), 0);
      const skippedCount = responses.reduce((sum, item) => sum + Number(item.skippedCount || 0), 0);
      const errors = responses.flatMap((item) => item.errors || []);
      const status = await refreshAutofillStatusForTab(tab, { identityId });
      chrome.tabs.sendMessage(tab.id, { type: "AUTOFILL_APPROVAL_CHANGED" }).catch(() => {});
      return { success: filledCount > 0, filledCount, skippedCount, errors, status };
    })()
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "GET_SERVER_URL") {
    serverUrl().then((url) => sendResponse({ url })).catch((error) => sendResponse({ url: DEFAULT_SERVER, error: error.message }));
    return true;
  }

  if (message?.type === "OPEN_EDITOR") {
    const reviewQuery = message.review ? "&review=1" : "";
    serverUrl().then((base) => chrome.tabs.create({
      url: `${base}/?draft=${encodeURIComponent(message.draftId)}${reviewQuery}`,
    }));
    sendResponse({ success: true });
    return true;
  }

  if (message?.type === "OPEN_APP") {
    serverUrl().then((base) => chrome.tabs.create({ url: base }));
    sendResponse({ success: true });
    return true;
  }

  if (message?.type === "OPEN_LINKEDIN_JOB") {
    const jobUrl = String(message.url || "");
    if (!/^https:\/\/(www\.)?linkedin\.com\/jobs\/view\/\d+\/?(?:[?#].*)?$/i.test(jobUrl)) {
      sendResponse({ success: false, error: "This draft does not have a valid LinkedIn job URL." });
      return false;
    }
    chrome.tabs.create({ url: jobUrl, active: Boolean(message.active) })
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "OPEN_SOURCE_JOB") {
    const jobUrl = String(message.url || "");
    const isLinkedIn = /^https:\/\/(www\.)?linkedin\.com\/jobs\/view\/\d+\/?(?:[?#].*)?$/i.test(jobUrl);
    const isDice = /^https:\/\/(www\.)?dice\.com\/job-detail\/[a-z0-9-]+\/?(?:[?#].*)?$/i.test(jobUrl);
    const isAts = isSupportedAtsJobUrl(jobUrl);
    const isAdditional = globalThis.ResumeJobSites.isDetail(jobUrl);
    const isSavedCareerPage = message.source === "career_page" && isInspectableWebUrl(jobUrl);
    if (!isLinkedIn && !isDice && !isHiringCafeJobUrl(jobUrl) && !isAts && !isAdditional && !isSavedCareerPage) {
      sendResponse({ success: false, error: "This draft does not have a valid supported job URL." });
      return false;
    }
    chrome.tabs.create({ url: jobUrl, active: Boolean(message.active) })
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "OPEN_LINKEDIN_SEARCH") {
    const searchUrl = String(message.url || "");
    if (!/^https:\/\/(www\.)?linkedin\.com\/search\/results\/(people|content)\/?(?:[?#].*)?$/i.test(searchUrl)) {
      sendResponse({ success: false, error: "This is not a valid LinkedIn people or post search URL." });
      return false;
    }
    chrome.tabs.create({ url: searchUrl, active: true })
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "OPEN_LINKEDIN_JOB_SEARCH") {
    const searchUrl = String(message.url || "");
    let parsed = null;
    try {
      parsed = new URL(searchUrl);
    } catch (_) {
      parsed = null;
    }
    const allowedTimeRanges = new Set(["r3600", "r14400", "r21600", "r43200", "r64800", "r86400", "r172800"]);
    const validLinkedInJobSearch = parsed
      && parsed.protocol === "https:"
      && ["linkedin.com", "www.linkedin.com"].includes(parsed.hostname.toLowerCase())
      && parsed.pathname === "/jobs/search/"
      && parsed.searchParams.has("keywords")
      && allowedTimeRanges.has(parsed.searchParams.get("f_TPR"))
      && parsed.searchParams.get("sortBy") === "DD";
    if (!validLinkedInJobSearch) {
      sendResponse({ success: false, error: "This is not a valid recent LinkedIn job search." });
      return false;
    }
    chrome.tabs.create({ url: searchUrl, active: true })
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  function detectAtsFromUrl(rawUrl) {
    const url = String(rawUrl || "").toLowerCase();
    if (!url) return "";
    if (/myworkdayjobs\.com|myworkdaysite\.com|workday\.com|\bworkday\b/.test(url)) return "workday";
    if (/greenhouse\.io|\bgreenhouse\b|\bgrnhse\b/.test(url)) return "greenhouse";
    if (/lever\.co|\blever\b/.test(url)) return "lever";
    if (/ashbyhq\.com|ashby\.com|\bashby\b/.test(url)) return "ashby";
    if (/icims\.com|\bicims\b/.test(url)) return "icims";
    if (/oraclecloud\.com|\boracle\b/.test(url)) return "oracle";
    if (/taleo\.net|\btaleo\b/.test(url)) return "taleo";
    if (/successfactors\.(com|eu)|sapsf\.(com|eu)|\bsuccessfactors\b/.test(url)) return "successfactors";
    if (/smartrecruiters\.com|\bsmartrecruiters\b/.test(url)) return "smartrecruiters";
    if (/jobvite\.com|\bjobvite\b/.test(url)) return "jobvite";
    if (/avature\.net|\bavature\b/.test(url)) return "avature";
    if (/phenompeople\.com|phenom\.com|\bphenom\b/.test(url)) return "phenom";
    if (/higherme\.com|\bhigherme\b/.test(url)) return "higherme";
    return /^https?:/.test(url) ? "career_site" : "";
  }

  async function resolveHiringCafeAts(tabId) {
    const logs = [];
    let capturedUrl = "";
    let spawnedTabId = null;
    const isExternal = (u) => {
      if (!u || !/^https?:/i.test(u)) return false;
      try {
        const host = new URL(u).hostname.toLowerCase();
        return !["hiring.cafe", "www.hiring.cafe", "hiringcafe.com", "www.hiringcafe.com"].includes(host);
      } catch (_) {
        return false;
      }
    };
    const onCreated = (tab) => {
      if (tab.openerTabId !== tabId) return;
      spawnedTabId = tab.id;
      const candidate = tab.pendingUrl || tab.url || "";
      logs.push(`tab.onCreated:${candidate}`);
      if (isExternal(candidate)) capturedUrl = candidate;
      chrome.tabs.remove(tab.id).catch(() => {});
    };
    const onUpdated = (updatedTabId, info, tab) => {
      if (updatedTabId !== spawnedTabId && tab?.openerTabId !== tabId) return;
      const candidate = info.url || tab?.pendingUrl || tab?.url || "";
      if (candidate) logs.push(`tab.onUpdated:${candidate}`);
      if (isExternal(candidate)) {
        capturedUrl = candidate;
        chrome.tabs.remove(updatedTabId).catch(() => {});
      }
    };
    const onBeforeNav = (details) => {
      if (details.tabId === spawnedTabId && details.frameId === 0) {
        logs.push(`webNav:${details.url}`);
        if (isExternal(details.url)) {
          capturedUrl = details.url;
          chrome.tabs.remove(details.tabId).catch(() => {});
        }
      }
    };
    chrome.tabs.onCreated.addListener(onCreated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.webNavigation.onBeforeNavigate.addListener(onBeforeNav);
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        func: async () => {
          const stepLogs = [];
          let foundUrl = "";
          let foundPrefix = "";
          const isExternalUrl = (u) => {
            if (!u || !/^https?:/i.test(String(u))) return false;
            try {
              const host = new URL(String(u), location.href).hostname.toLowerCase();
              return !["hiring.cafe", "www.hiring.cafe", "hiringcafe.com", "www.hiringcafe.com"].includes(host);
            } catch (_) {
              return false;
            }
          };

          const dialogs = [...document.querySelectorAll("[role='dialog']")].filter((el) => {
            const r = el.getBoundingClientRect();
            const st = getComputedStyle(el);
            return r.width > 100 && r.height > 100 && st.display !== "none" && st.visibility !== "hidden" && Number(st.opacity || "1") > 0;
          }).sort((a, b) => {
            const ra = a.getBoundingClientRect();
            const rb = b.getBoundingClientRect();
            return (rb.width * rb.height) - (ra.width * ra.height);
          });
          const dialog = dialogs[0] || null;
          const scope = dialog || document;
          stepLogs.push(`dialogs:${dialogs.length}|scope:${dialog ? "dialog" : "document"}`);

          const modalTextSlug = String(scope.querySelector("h1, h2, [class*='company']")?.parentElement?.textContent || scope.textContent || "")
            .slice(0, 400).toLowerCase().replace(/[^a-z0-9]+/g, "");
          try {
            const entries = performance.getEntriesByType("resource") || [];
            const apiUrls = entries.map((e) => String(e?.name || "")).filter((n) => n.includes("/api/job-description"));
            stepLogs.push(`recentJobApis:${apiUrls.slice(-2).join(",")}`);
            for (let i = entries.length - 1; i >= 0; i -= 1) {
              const name = String(entries[i]?.name || "");
              const m = name.match(/\/api\/[^?#]+\?[^#]*\bid=([a-z0-9-]+?)___([^&#]+)/i);
              if (m?.[1] && m?.[2]) {
                const candidatePrefix = m[1].toLowerCase();
                const segments = m[2].split("___").map((s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "")).filter((s) => s.length >= 3 && !["com", "org", "net", "jobs", "careers"].includes(s));
                const matchedSeg = segments.find((seg) => modalTextSlug.includes(seg));
                if (matchedSeg) {
                  foundPrefix = candidatePrefix;
                  stepLogs.push(`prefix:${foundPrefix}(matched:${matchedSeg})`);
                } else {
                  stepLogs.push(`stalePrefixIgnored:${candidatePrefix}_${segments.join(",")}`);
                }
                break;
              }
            }
          } catch (err) {
            stepLogs.push(`perfErr:${err?.message || err}`);
          }

          const externalAnchor = [...scope.querySelectorAll("a[href]")].find((a) => isExternalUrl(a.href) && /\bapply\b/i.test(`${a.textContent || ""} ${a.getAttribute("aria-label") || ""} ${a.href}`));
          if (externalAnchor) {
            stepLogs.push(`externalAnchor:${externalAnchor.href}`);
            return { foundUrl: externalAnchor.href, applyClickUrl: "", foundPrefix, stepLogs };
          }
          if (foundPrefix && ["workday", "greenhouse", "grnhse", "lever", "ashby", "icims", "oracle", "taleo", "successfactors", "smartrecruiters", "jobvite", "avature", "phenom", "higherme"].includes(foundPrefix)) {
            return { foundUrl: "", applyClickUrl: "", foundPrefix, stepLogs };
          }

          let applyClickUrl = "";
          const isApplyClick = (u) => /\/applyclick\//i.test(String(u || ""));
          const origOpen = window.open;
          const origAnchorClick = HTMLAnchorElement.prototype.click;
          const origDispatch = EventTarget.prototype.dispatchEvent;
          const origFetch = window.fetch;
          window.open = function (url) {
            stepLogs.push(`window.open:${String(url || "")}`);
            if (isExternalUrl(url)) {
              foundUrl = new URL(String(url), location.href).href;
              return null;
            }
            if (isApplyClick(url)) {
              applyClickUrl = new URL(String(url), location.href).href;
              return null;
            }
            const locObj = {
              replace(v) {
                stepLogs.push(`win.loc.replace:${v}`);
                if (isExternalUrl(v)) foundUrl = new URL(String(v), location.href).href;
                else if (isApplyClick(v)) applyClickUrl = new URL(String(v), location.href).href;
              },
              assign(v) {
                stepLogs.push(`win.loc.assign:${v}`);
                if (isExternalUrl(v)) foundUrl = new URL(String(v), location.href).href;
                else if (isApplyClick(v)) applyClickUrl = new URL(String(v), location.href).href;
              },
            };
            Object.defineProperty(locObj, "href", {
              get: () => foundUrl || applyClickUrl,
              set: (v) => {
                stepLogs.push(`win.loc.href:${v}`);
                if (isExternalUrl(v)) foundUrl = new URL(String(v), location.href).href;
                else if (isApplyClick(v)) applyClickUrl = new URL(String(v), location.href).href;
              },
            });
            return new Proxy({ closed: false, close() {}, focus() {}, location: locObj }, {
              set(target, prop, value) {
                if (prop === "location") {
                  stepLogs.push(`win.loc=${value}`);
                  if (isExternalUrl(value)) { foundUrl = new URL(String(value), location.href).href; return true; }
                  if (isApplyClick(value)) { applyClickUrl = new URL(String(value), location.href).href; return true; }
                }
                target[prop] = value;
                return true;
              },
            });
          };
          HTMLAnchorElement.prototype.click = function () {
            stepLogs.push(`a.click:${this.href || ""}`);
            if (isExternalUrl(this.href)) { foundUrl = new URL(this.href, location.href).href; return; }
            return origAnchorClick.apply(this, arguments);
          };
          EventTarget.prototype.dispatchEvent = function (evt) {
            if (this instanceof HTMLAnchorElement && evt?.type === "click") {
              stepLogs.push(`a.dispatch:${this.href || ""}`);
              if (isExternalUrl(this.href)) { foundUrl = new URL(this.href, location.href).href; return true; }
            }
            return origDispatch.apply(this, arguments);
          };
          window.fetch = async function () {
            const resp = await origFetch.apply(this, arguments);
            try {
              const reqUrl = typeof arguments[0] === "string" ? arguments[0] : (arguments[0]?.url || "");
              if (reqUrl.includes("apply")) stepLogs.push(`fetch:${reqUrl}`);
              const clone = resp.clone();
              const ct = clone.headers.get("content-type") || "";
              if (ct.includes("application/json")) {
                const text = await clone.text();
                const match = text.match(/https:\/\/[^"'\s\\]+/);
                if (match && isExternalUrl(match[0])) {
                  stepLogs.push(`fetchJsonUrl:${match[0]}`);
                  foundUrl = match[0];
                }
              }
            } catch (_) {}
            return resp;
          };
          try {
            const findApplyControls = (root) => [...root.querySelectorAll("button, a, [role='button']")].filter((el) => {
              const r = el.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0) return false;
              const t = `${el.textContent || ""} ${el.getAttribute("aria-label") || ""}`.replace(/\s+/g, " ").trim();
              return /\bapply\b/i.test(t) && !/\b(applied|apply process|encouraged to apply|mark job as applied)\b/i.test(t) && t.length <= 60;
            });
            let applyBtns = findApplyControls(scope);
            if (!applyBtns.length && scope !== document) {
              applyBtns = findApplyControls(document);
            }
            stepLogs.push(`applyBtns:${applyBtns.map((b) => `${b.tagName}:${(b.textContent || b.getAttribute("aria-label") || "").trim()}`).join("|")}`);
            const btn = applyBtns[0] || document.querySelector("button[data-testid='job-page-apply']");
            if (btn) {
              if (btn.tagName === "A" && isExternalUrl(btn.href)) {
                foundUrl = new URL(btn.href, location.href).href;
                stepLogs.push(`anchorHref:${foundUrl}`);
              } else {
                stepLogs.push(`clicking:${btn.tagName}:${(btn.textContent || "").trim()}`);
                btn.click();
              }
            } else {
              const allVisibleBtns = [...scope.querySelectorAll("button, a, [role='button']")].filter((el) => el.getBoundingClientRect().width > 0).slice(0, 12).map((el) => `${el.tagName}:${(el.textContent || "").trim().slice(0, 25)}`);
              stepLogs.push(`noApplyBtn|sample:${allVisibleBtns.join(",")}`);
            }
            const deadline = Date.now() + 2400;
            while (!foundUrl && !applyClickUrl && Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 60));
            }
          } finally {
            window.open = origOpen;
            HTMLAnchorElement.prototype.click = origAnchorClick;
            EventTarget.prototype.dispatchEvent = origDispatch;
            window.fetch = origFetch;
          }
          return { foundUrl, applyClickUrl, foundPrefix, stepLogs };
        },
      });
      const res = results?.[0]?.result || {};
      const allLogs = [...(res.stepLogs || []), ...logs];
      let applyUrl = capturedUrl || res.foundUrl || "";
      if (!applyUrl && res.applyClickUrl) {
        try {
          const resp = await fetch(res.applyClickUrl, { method: "GET", redirect: "follow" });
          if (resp?.url && isExternal(resp.url)) {
            applyUrl = resp.url;
            allLogs.push(`applyClickResolved:${applyUrl}`);
          }
        } catch (err) {
          allLogs.push(`applyClickErr:${err?.message || err}`);
        }
      }
      const atsPlatform = applyUrl ? detectAtsFromUrl(applyUrl) : (res.foundPrefix ? detectAtsFromUrl(res.foundPrefix) : "");
      console.log("[HiringCafe ATS]", { tabId, applyUrl, atsPlatform, logs: allLogs });
      return {
        success: Boolean(atsPlatform || applyUrl),
        applyUrl,
        atsPlatform,
        debug: allLogs.join(" | ").slice(0, 600),
      };
    } catch (error) {
      console.warn("[HiringCafe ATS] failed:", error);
      return { success: false, applyUrl: "", atsPlatform: "", debug: `err:${error.message}` };
    } finally {
      chrome.tabs.onCreated.removeListener(onCreated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.webNavigation.onBeforeNavigate.removeListener(onBeforeNav);
    }
  }

  if (message?.type === "RESOLVE_HIRINGCAFE_ATS") {
    const targetPromise = sender?.tab?.id ? Promise.resolve(sender.tab) : activeWebTab();
    targetPromise
      .then((tab) => resolveHiringCafeAts(tab.id))
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, applyUrl: "", atsPlatform: "", debug: `tabErr:${error.message}` }));
    return true;
  }

  if (message?.type === "OPEN_DISCOVERY_SEARCH") {
    const searchUrl = String(message.url || "");
    let parsed = null;
    try {
      parsed = new URL(searchUrl);
    } catch (_) {
      parsed = null;
    }
    const validGoogleSearch = parsed
      && parsed.protocol === "https:"
      && ["google.com", "www.google.com"].includes(parsed.hostname.toLowerCase())
      && parsed.pathname === "/search"
      && parsed.searchParams.has("q")
      && parsed.searchParams.get("tbs")?.includes("qdr:d");
    if (!validGoogleSearch) {
      sendResponse({ success: false, error: "This is not a valid 24-hour Google discovery search." });
      return false;
    }
    chrome.tabs.create({ url: searchUrl, active: true })
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.type === "OPEN_JOB_SEARCH_RESOURCE") {
    const resourceUrl = String(message.url || "");
    let parsed = null;
    try {
      parsed = new URL(resourceUrl);
    } catch (_) {
      parsed = null;
    }
    const allowedResources = new Set([
      "https://chromewebstore.google.com/detail/froghireai-ai-resume-job/jabnaledogdghdbckajlnbipcdicinom",
      "https://www.froghire.ai/help/faq",
    ]);
    if (!parsed || parsed.protocol !== "https:" || !allowedResources.has(resourceUrl)) {
      sendResponse({ success: false, error: "This is not a valid job-search resource." });
      return false;
    }
    chrome.tabs.create({ url: resourceUrl, active: true })
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  return false;
});

chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
  if (details.frameId !== 0) return;
  chrome.tabs.sendMessage(details.tabId, { type: "READ_JOB_CONTEXT" }).catch(() => {});
  chrome.tabs.sendMessage(details.tabId, { type: "AUTOFILL_NAVIGATION_CHANGED", url: details.url }).catch(() => {});
});

chrome.webNavigation.onReferenceFragmentUpdated.addListener((details) => {
  if (details.frameId !== 0) return;
  chrome.tabs.sendMessage(details.tabId, { type: "AUTOFILL_NAVIGATION_CHANGED", url: details.url }).catch(() => {});
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.sendMessage(tabId, { type: "READ_JOB_CONTEXT" }).catch(() => {});
  chrome.tabs.sendMessage(tabId, { type: "AUTOFILL_NAVIGATION_CHANGED" }).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url && changeInfo.status !== "complete") return;
  chrome.tabs.sendMessage(tabId, { type: "AUTOFILL_NAVIGATION_CHANGED", url: changeInfo.url || "" }).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  jobContextTokens.delete(tabId);
  clearTimeout(applicationScanTimers.get(tabId));
  applicationScanTimers.delete(tabId);
  clearApplicationApproval(tabId).catch(() => {});
  chrome.storage.session.remove([`jobContext:${tabId}`, `linkedinJobContext:${tabId}`]).catch(() => {});
});
