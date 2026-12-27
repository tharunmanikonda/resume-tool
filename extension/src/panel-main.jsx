import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./panel.css";

const JD_SIGNAL_RE = /\b(?:years?|yoe|bachelor|master|phd|degree|diploma|certification|certified|required|requirement|qualifications?|responsibilities|minimum|preferred|experience\s+with|proficient|familiarity|hands-on|api|rest|graphql|sql|nosql|python|java|javascript|typescript|golang|rust|c\+\+|c#|\.net|react|angular|vue|node\.?js|fastapi|django|flask|spring\s*boot|aws|azure|gcp|google\s+cloud|kubernetes|docker|terraform|bicep|ci\/cd|git|github|gitlab|kafka|redis|postgres|postgresql|mysql|mongodb|snowflake|databricks|spark|airflow|dbt|llm|rag|genai|ai|ml|machine\s+learning|android|ios|kotlin|swift|xcode|android\s+studio|charles\s+proxy|flutter|react\s+native|qa|sdet|selenium|playwright|cypress|jest|pytest|datadog|prometheus|grafana|opentelemetry|linux|power\s*platform|power\s*apps|power\s*automate|power\s*bi|dataverse|dynamics\s*365|d365|copilot\s*studio|remote|hybrid|onsite|on-site|clearance|sponsorship|visa|salary|pay\s+range|\$\d+)\b/i;
const JD_BOILERPLATE_RE = /(?:equal\s+opportunity\s+employer|does\s+not\s+discriminate|without\s+regard\s+to\s+race|eeoc_knowyourrights|\(eeoc?\)\s*rights\s+as\s+an\s+applicant|protected\s+veteran|veteran\s+status|e-?verify|reasonable\s+accommodation|affirmative\s+action|401\s*\(?k\)?|dental\s*,?\s*vision|dental\s+plan|vision\s+benefit|medical\s+plan\s+options|high\s+deductible\s+health\s+plan|health\s+savings\s+account|health\s*&\s*welfare|flexible\s+spending\s+account|benefit\s+summary|paid\s+parental\s+leave|caregiver\s+leave|employee\s+stock\s+(?:purchase|acquisition)|espp|esap|tuition\s+reimbursement|(?:basic|supplemental|company\s+paid|voluntary)\s+(?:life|ad&d|benefits)|(?:short|long)\s+term\s+disability|pet\s+insurance|health\s+advocate|employee\s+discount\s+program|floating\s+holidays|paid\s+holidays|permissive\s+time\s+away|employee\s+assistance\s+program|crisis\s+concierge|go\s+hilton|no\s+agency\s+solicitation|unsolicited\s+r[eé]sum[eé]s?|staffing\s+firms|third[-\s]party\s+vendors|reserves\s+the\s+right\s+to\s+amend\s+its\s+policies|participate\s+in\s+our\s+live\s+interviews\s+and\s+complete\s+any\s+assessments\s+without\s+ai|artificial\s+intelligence\s+language\s+tools|dice\s+id:|position\s+id:|posted\s+\d+\s+days?\s+ago)/i;

function compactJdPreview(jd) {
  const raw = String(jd || "").trim();
  if (raw.length < 900) return { compacted: raw, removed: [] };
  const lines = raw.split(/\r?\n/);
  const kept = [];
  const removed = [];
  lines.forEach((line, idx) => {
    const stripped = line.trim();
    if (!stripped) {
      if (kept.length && kept[kept.length - 1] !== "") kept.push("");
      return;
    }
    if (idx === 0 || stripped.toLowerCase().startsWith("target role title:")) {
      kept.push(line);
      return;
    }
    if (JD_BOILERPLATE_RE.test(stripped) && !JD_SIGNAL_RE.test(stripped)) {
      removed.push(stripped);
      return;
    }
    kept.push(line);
  });
  const compacted = kept.join("\n").trim();
  if (compacted.length < 400 || compacted.length < raw.length * 0.35) {
    return { compacted: raw, removed: [] };
  }
  return { compacted, removed };
}

const ACTIVE_STATUSES = new Set(["queued", "analyzing", "generating_core", "generating_experience", "reviewing", "pdf_generating"]);
const UNRESOLVED_AUDIT_STATUSES = new Set(["not_started", "running", "reviewing", "changes_suggested", "manual_attention", "technical_failed", "stale"]);
const RESOLVED_AUDIT_STATUSES = new Set(["approved", "applied", "kept_current"]);
const DRAFT_SYNC_KEY = "resumeDraftsUpdatedAt";
const SELECTED_DRAFT_SYNC_KEY = "resumeSelectedDraft";
const STATUS_LABELS = {
  duplicate_review: "Decision",
  queued: "Waiting",
  analyzing: "Analyzing",
  generating_core: "Core",
  generating_experience: "Experience",
  reviewing: "Reviewing",
  ready: "Ready",
  pdf_generating: "PDF",
  pdf_ready: "PDF Ready",
  failed: "Failed",
  skipped: "Skipped",
  applied: "Applied",
};
const GENERATION_STAGE_LABELS = {
  jd_story_selection: "Selecting work stories…",
  jd_story_routing: "Identifying the job family…",
  jd_story_requirements: "Checking experience requirements…",
  jd_story_decision: "Preparing selected work stories…",
  jd_plan: "Planning project stories…",
  jd_targeting: "Checking the project direction…",
  jd_plan_repair: "Refining project stories…",
  jd_draft: "Generating your resume…",
  jd_core: "Writing title, summary and skills…",
  jd_experience: "Writing experience bullets…",
  jd_draft_repair: "Refining resume content…",
  jd_review: "Reviewing your resume…",
};

function send(message) {
  try {
    if (!chrome.runtime?.id) {
      return Promise.resolve({ success: false, error: "The extension was reloaded. Refresh this page to reconnect." });
    }
    return chrome.runtime.sendMessage(message).catch(() => ({
      success: false,
      error: "The extension was reloaded. Refresh this page to reconnect.",
    }));
  } catch (_) {
    return Promise.resolve({ success: false, error: "The extension was reloaded. Refresh this page to reconnect." });
  }
}

async function api(path, options = {}) {
  const result = await send({ type: "API_REQUEST", path, method: options.method || "GET", body: options.body, storageToken: options.storageToken });
  if (!result?.success) {
    const error = new Error(result?.error || "The local resume server is unavailable.");
    error.data = result;
    throw error;
  }
  return result;
}

function skillsText(skillsPayload) {
  return (skillsPayload?.updated_skills || []).map((skill) => {
    const items = Array.isArray(skill.items) ? skill.items.join(", ") : String(skill.items || "");
    return `${skill.category}: ${items}`;
  }).join("\n");
}

function experienceEditsFromDraft(draft) {
  if (!draft) return [];
  const historyByKey = Object.fromEntries((draft.experience_history_snapshot || []).map((item) => [item.key, item]));
  const generatedByKey = {
    ...((draft.experience_recent || {}).experience || {}),
    ...((draft.experience_older || {}).experience || {}),
  };
  const previewExperience = draft.preview?.experience || [];
  return (draft.enabled_experience_keys || []).map((key, index) => {
    const history = historyByKey[key] || {};
    const generated = generatedByKey[key] || previewExperience[index] || {};
    return {
      key,
      company: history.company || generated.company || "",
      location: history.location || generated.location || "",
      dates: history.dates || generated.dates || "",
      title: generated.title || history.title || "",
      bullets_text: (generated.bullets || []).join("\n"),
    };
  });
}

function quickEditValuesFromDraft(draft) {
  return {
    title: draft?.title_summary?.updated_title || draft?.preview?.title || "",
    summary: draft?.title_summary?.updated_summary || draft?.preview?.summary || "",
    skills_text: skillsText(draft?.skills),
    experience: experienceEditsFromDraft(draft),
  };
}

function emptyContext() {
  return { source: "", external_job_id: "", url: "", company_name: "", role_title: "", location: "", job_description: "" };
}

function CptStatus({ cpt }) {
  if (!cpt) return null;
  const passed = cpt.status === "green";
  const state = passed ? "passed" : cpt.status === "red" ? "red" : "review";
  return (
    <div className={`cpt-status ${state}`}>
      <strong>{passed ? "CPT check passed" : cpt.status === "red" ? "CPT check not accepting" : "CPT check needs review"}</strong>
      <p>{cpt.message}</p>
      {cpt.matched_company_name ? <small>Matched: {cpt.matched_company_name}</small> : null}
      {cpt.cpt_agreement ? <small>Agreement: {cpt.cpt_agreement}</small> : null}
      {cpt.warning ? <small>{cpt.warning}</small> : null}
    </div>
  );
}

function JobFitStatus({ jobFit }) {
  if (!jobFit) return null;
  const suitable = jobFit.status === "suitable";
  return (
    <div className={`job-fit-status ${suitable ? "suitable" : "not-suitable"}`}>
      <strong>{suitable ? "Suitable" : "Not suitable"}</strong>
      <p>{jobFit.message}</p>
      {!suitable && (jobFit.reasons || []).slice(1).map((reason) => <p className="job-fit-reason" key={reason}>{reason}</p>)}
      {jobFit.category_label ? <small>Category: {jobFit.category_label}</small> : null}
      <small>{jobFit.cached ? "Reused the result for this job." : "Checked with OpenAI Decisions."}</small>
    </div>
  );
}

function emptyAssistantState() {
  return { recipient_name: "", reachout: "", question: "", followups: [] };
}

function assistantStorageKey(draftId) {
  return `resumeDraftAssistant:${draftId}`;
}

function autofillAnswerStorageKey(draftId) {
  return `resumeAutofillAnswers:${draftId}`;
}

function draftPdfIsCurrent(draft) {
  if (!draft?.pdf_path || draft.pdf_stale) return false;
  return Number(draft.pdf_revision || 0) === Number(draft.resume_revision || 1);
}

function auditStatusFromDraft(draft) {
  return String(draft?.audit_status || "not_started").trim().toLowerCase();
}

function auditReviewResolved(draft) {
  return RESOLVED_AUDIT_STATUSES.has(auditStatusFromDraft(draft));
}

function auditReviewUnresolved(draft) {
  return !auditReviewResolved(draft);
}

function auditReviewBusy(draft) {
  return ["running", "reviewing"].includes(auditStatusFromDraft(draft));
}

function canRegenerateDraft(draft, busy = "") {
  return !!draft?.id && !draft.locked && !ACTIVE_STATUSES.has(draft.status) && !auditReviewBusy(draft) && !busy.startsWith("audit-");
}

function auditStateFromDraft(draft, isReviewing = false) {
  const status = isReviewing ? "running" : auditStatusFromDraft(draft);
  const changes = Array.isArray(draft?.audit_result?.review_groups) ? draft.audit_result.review_groups.length : 0;
  const labels = {
    running: "Reviewing",
    reviewing: "Reviewing",
    approved: "Passed",
    changes_suggested: `${changes} change${changes === 1 ? "" : "s"} suggested`,
    manual_attention: "Needs manual work",
    technical_failed: "Review failed",
    stale: "Resume changed; review again",
    applied: "Luna reviewed",
    kept_current: "Current resume kept",
  };
  return {
    status,
    label: labels[status] || "Not reviewed",
    unresolved: UNRESOLVED_AUDIT_STATUSES.has(status),
    resolved: RESOLVED_AUDIT_STATUSES.has(status),
  };
}

function auditValueText(value) {
  if (value == null) return "";
  if (Array.isArray(value)) {
    return value.map((item) => {
      if (!item || typeof item !== "object") return String(item);
      const items = Array.isArray(item.items) ? item.items.join(", ") : String(item.items || "");
      return item.category ? `${item.category}: ${items}` : JSON.stringify(item);
    }).join("\n");
  }
  if (value && typeof value === "object") {
    if (value.skill) return value.category ? `${value.category}: ${value.skill}` : String(value.skill);
    if (Array.isArray(value.skills)) {
      return value.category ? `${value.category}: ${value.skills.join(", ")}` : value.skills.join(", ");
    }
    const items = Array.isArray(value.items) ? value.items.join(", ") : String(value.items || "");
    if (value.category) return `${value.category}: ${items}`;
    return JSON.stringify(value);
  }
  return String(value);
}

function auditReviewGroups(draft) {
  if (Array.isArray(draft?.audit_result?.review_groups)) return draft.audit_result.review_groups;
  return Array.isArray(draft?.review_groups) ? draft.review_groups : [];
}

function resumeVersionsFromDraft(draft) {
  return draft?.resume_versions && typeof draft.resume_versions === "object"
    ? draft.resume_versions
    : {};
}

function versionHasResume(version) {
  return !!version && typeof version === "object" && !!(version.resume_snapshot || version.resume_content);
}

function originalResumeVersion(draft) {
  const original = resumeVersionsFromDraft(draft).original;
  return versionHasResume(original) ? original : null;
}

function reviewedResumeVersion(draft) {
  const versions = resumeVersionsFromDraft(draft);
  const activeKey = String(draft?.active_resume_version || "");
  if (activeKey !== "original" && versionHasResume(versions[activeKey])) return versions[activeKey];
  if (versionHasResume(versions.manual)) return versions.manual;
  if (versionHasResume(versions.luna_reviewed)) return versions.luna_reviewed;
  return {
    resume_snapshot: draft?.preview || null,
    resume_content: draft?.resume_content || "",
  };
}

function defaultResumeVersionView(draft) {
  const versions = resumeVersionsFromDraft(draft);
  if (versionHasResume(versions.luna_reviewed)) return "luna_reviewed";
  return String(draft?.active_resume_version || "") === "original" && originalResumeVersion(draft)
    ? "original"
    : "luna_reviewed";
}

function recentPdfDrafts(drafts) {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  return (drafts || []).filter((item) => {
    const generatedAt = new Date(item.pdf_generated_at || "").getTime();
    return draftPdfIsCurrent(item) && Number.isFinite(generatedAt) && generatedAt >= cutoff;
  });
}

function generatedAgo(value) {
  const elapsed = Date.now() - new Date(value || "").getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0) return "recently";
  const minutes = Math.max(1, Math.floor(elapsed / 60000));
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}

function sourceIdentity(value) {
  if (!value) return "";
  const source = String(value.source || "").trim().toLowerCase()
    || (/hiring(?:\.cafe|cafe\.com)/i.test(String(value.url || value.canonical_url || "")) ? "hiringcafe" : "")
    || (/dice\.com/i.test(String(value.url || value.canonical_url || "")) ? "dice" : "linkedin");
  const explicitId = String(value.external_job_id || "").trim();
  if (explicitId) return `${source}:${explicitId}`;
  const url = String(value.url || value.canonical_url || "");
  const linkedinId = url.match(/\/jobs\/view\/(\d+)/)?.[1] || url.match(/[?&]currentJobId=(\d+)/)?.[1];
  const diceId = url.match(/\/job-detail\/([^/?#]+)/)?.[1];
  const hiringCafeId = source === "hiringcafe" ? (url.match(/\/job\/([^/?#]+)/)?.[1]?.split("-").pop() || new URLSearchParams(url.split("?")[1]?.split("#")[0] || "").get("v")) : "";
  if (hiringCafeId) return `${source}:${hiringCafeId}`;
  if (linkedinId || diceId) return `${source}:${linkedinId || diceId}`;
  return [source, value.company_name || "", value.role_title || ""].map((item) => String(item).trim().toLowerCase()).join(":");
}

function jobDateDisplay(value, now = Date.now()) {
  const raw = String(value || "").trim();
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})(?:$|T)/);
  if (!match) return { text: "", note: "" };
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const parsed = new Date(dateOnly ? `${raw}T12:00:00Z` : raw);
  if (!Number.isFinite(parsed.getTime())) return { text: "", note: "" };
  const future = !dateOnly && hasTimezone && parsed.getTime() > now + 60000;
  const omitTime = dateOnly || !hasTimezone || future;
  const sourceDateOnly = dateOnly || !hasTimezone;
  const displayDate = sourceDateOnly ? new Date(`${match[1]}T12:00:00Z`) : parsed;
  const text = displayDate.toLocaleString(undefined, omitTime
    ? { year: "numeric", month: "short", day: "numeric", ...(sourceDateOnly ? { timeZone: "UTC" } : {}) }
    : { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  return { text, note: future ? "Site reports a future time" : !dateOnly && !hasTimezone ? "Site did not provide a timezone" : "" };
}

function formatJobDate(value) {
  return jobDateDisplay(value).text;
}

function JobDates({ metadata }) {
  const posted = jobDateDisplay(metadata.posted_at);
  const updated = jobDateDisplay(metadata.updated_at);
  const provenance = metadata.posted_at_source === "greenhouse_api" ? "Greenhouse public API" : "Job page metadata";
  return <div className="job-meta job-dates">
    <span title={posted.text ? `${provenance}: ${metadata.posted_at}` : "This site did not provide a publication date"}>{posted.text ? `Posted: ${posted.text}` : metadata.posted_text ? `Posted: ${metadata.posted_text}` : "Posted date unavailable"}{posted.note ? ` (${posted.note})` : ""}</span>
    {updated.text ? <span title={metadata.updated_at}> · Updated: {updated.text}{updated.note ? ` (${updated.note})` : ""}</span> : null}
  </div>;
}

function sourceLabel(value) {
  const source = String(typeof value === "string" ? value : value?.source || "").trim().toLowerCase();
  if (source === "hiringcafe") return "HiringCafe";
  const labels = { breezy: "Breezy HR", workday: "Workday", icims: "iCIMS", smartrecruiters: "SmartRecruiters", workable: "Workable", oracle: "Oracle Recruiting", taleo: "Taleo", successfactors: "SuccessFactors", jobvite: "Jobvite", bamboohr: "BambooHR", personio: "Personio", indeed: "Indeed", glassdoor: "Glassdoor", ziprecruiter: "ZipRecruiter", monster: "Monster", usajobs: "USAJOBS", avature: "Avature", phenom: "Phenom", career_page: "Career site" };
  if (labels[source]) return labels[source];
  if (source === "dover") return "Dover";
  if (source === "dice") return "Dice";
  if (source === "linkedin") return "LinkedIn";
  return source ? source.charAt(0).toUpperCase() + source.slice(1) : "Job site";
}

function linkedinSearchUrl(type, query) {
  return `https://www.linkedin.com/search/results/${type}/?keywords=${encodeURIComponent(query)}&origin=GLOBAL_SEARCH_HEADER`;
}

function googleRecentSearchUrl(query) {
  const params = new URLSearchParams({
    q: query,
    tbs: "qdr:d,sbd:1",
    filter: "0",
  });
  return `https://www.google.com/search?${params.toString()}`;
}

function linkedinJobSearchUrl({ keywords, location = "United States", timeRange = "r86400", workType = "", experience = "", jobType = "" }) {
  const params = new URLSearchParams({
    keywords,
    location,
    f_TPR: timeRange,
    sortBy: "DD",
  });
  if (workType) params.set("f_WT", workType);
  if (experience) params.set("f_E", experience);
  if (jobType) params.set("f_JT", jobType);
  return `https://www.linkedin.com/jobs/search/?${params.toString()}`;
}

function hiringCafeJobSearchUrl({ keywords, dateFetchedPastNDays = 2 }) {
  const searchState = JSON.stringify({ jobTitleQuery: keywords, dateFetchedPastNDays });
  return `https://hiringcafe.com/classic?${new URLSearchParams({ searchState }).toString()}`;
}

const LINKEDIN_JOB_SEARCHES = [
  {
    group: "Core SWE",
    items: [
      { label: "Software engineer/developer", keywords: '("Software Engineer" OR "Software Developer" OR "Software Development Engineer")', workType: "" },
    ],
  },
  {
    group: "Intern / New Grad",
    items: [
      { label: "SWE internships", keywords: '("Software Engineer" OR "Software Developer" OR "Software Development Engineer" OR "Software Engineering") AND ("Intern" OR "Internship")', workType: "", experience: "1,2", jobType: "I" },
      { label: "SWE co-ops", keywords: '("Software Engineer" OR "Software Developer" OR "Software Development Engineer" OR "Software Engineering") AND ("Co-op" OR "Co op" OR "Coop" OR "Cooperative Education")', workType: "", experience: "1,2", jobType: "F,I" },
      { label: "New grad SWE", keywords: '("Software Engineer" OR "Software Developer" OR "Software Development Engineer") AND ("New Grad" OR "New Graduate" OR "Recent Graduate")', workType: "", experience: "1,2", jobType: "F,I" },
      { label: "Junior / associate SWE", keywords: '("Software Engineer" OR "Software Developer" OR "Software Development Engineer") AND ("Junior" OR "Associate")', workType: "", experience: "2,3", jobType: "F,I" },
    ],
  },
  {
    group: "Web / Full Stack",
    items: [
      { label: "Full stack/web", keywords: '("Full Stack Engineer" OR "Full Stack Developer" OR "Frontend Engineer" OR "Front End Developer" OR "Backend Engineer" OR "Back End Developer" OR "Web Developer")', workType: "" },
    ],
  },
  {
    group: "Application / Integration",
    items: [
      { label: "Application/integration", keywords: '("Application Developer" OR "Application Engineer" OR "Application Integration Engineer" OR "Integration Engineer" OR "Integration Developer")', workType: "" },
    ],
  },
  {
    group: "Enterprise Platforms",
    items: [
      { label: "Workday", keywords: '("Workday Engineer" OR "Workday Integration Engineer" OR "Workday Integration Developer" OR "Workday Developer")', workType: "" },
      { label: "Salesforce", keywords: '("Salesforce Developer" OR "Salesforce Engineer")', workType: "" },
      { label: "ServiceNow", keywords: '("ServiceNow Developer" OR "ServiceNow Engineer" OR "ServiceNow Application Developer")', workType: "" },
    ],
  },
  {
    group: "Platform / DevOps",
    items: [
      { label: "Platform / DevOps", keywords: '("DevOps Engineer" OR "Infrastructure Engineer" OR "Systems Engineer" OR "Platform Engineer" OR "Site Reliability Engineer")', workType: "" },
    ],
  },
  {
    group: "Language-Based",
    items: [
      { label: "Java / Python / Programmer", keywords: '("Java Developer" OR "Python Developer" OR "Programmer Analyst" OR "Application Programmer Analyst")', workType: "" },
    ],
  },
  {
    group: "QA Adjacent",
    items: [
      { label: "QA / test engineering", keywords: '("QA Engineer" OR "Software QA Engineer" OR "Software Test Engineer" OR "Automation Tester" OR "Test Engineer")', workType: "" },
    ],
  },
  {
    group: "Data / Analyst",
    items: [
      { label: "Data analyst", keywords: '"Data Analyst"', workType: "" },
      { label: "Business analyst", keywords: '"Business Analyst"', workType: "" },
      { label: "BI analyst", keywords: '("BI Analyst" OR "Business Intelligence Analyst")', workType: "" },
      { label: "Product analyst", keywords: '"Product Analyst"', workType: "" },
      { label: "Operations analyst", keywords: '"Operations Analyst"', workType: "" },
      { label: "ERP analyst", keywords: '("ERP Analyst" OR "Business Systems Analyst")', workType: "" },
      { label: "WMS analyst", keywords: '("WMS Analyst" OR "Warehouse Management Analyst")', workType: "" },
      { label: "Data analyst internships / co-ops", keywords: '("Data Analyst" OR "Analytics") AND ("Intern" OR "Internship" OR "Co-op" OR "Co op" OR "Coop" OR "Cooperative Education")', workType: "", experience: "1,2", jobType: "F,I" },
      { label: "New grad analyst", keywords: '("Data Analyst" OR "Business Analyst") AND ("New Grad" OR "New Graduate" OR "Recent Graduate")', workType: "", experience: "1,2", jobType: "F,I" },
    ],
  },
].map((group) => ({
  ...group,
  items: group.items.map((item) => ({
    ...item,
    url: linkedinJobSearchUrl(item),
  })),
}));

const LINKEDIN_TIME_WINDOWS = [
  { label: "1h", value: "r3600" },
  { label: "4h", value: "r14400" },
  { label: "6h", value: "r21600" },
  { label: "12h", value: "r43200" },
  { label: "18h", value: "r64800" },
  { label: "24h", value: "r86400" },
  { label: "48h", value: "r172800" },
];

const HIRINGCAFE_JOB_SEARCHES = LINKEDIN_JOB_SEARCHES.map((group) => ({
  group: group.group,
  items: group.items.map((item) => ({
    label: item.label,
    keywords: item.keywords,
    url: hiringCafeJobSearchUrl({ keywords: item.keywords }),
  })),
}));

const RESUME_MODES = [
  { value: "professional", label: "Professional" },
  { value: "internship", label: "Internship" },
  { value: "coop", label: "Co-op" },
  { value: "new_grad", label: "New Grad" },
];

function normalizeResumeMode(value) {
  return ["internship", "coop", "new_grad"].includes(value) ? value : "professional";
}

function isCompleteExperience(item) {
  return !!(item?.enabled !== false && item.company && item.location && item.title && item.dates);
}

function locationMentionsIndia(value = "") {
  return /\b(india|karnataka|bangalore|bengaluru|hyderabad|chennai|pune|mumbai|delhi|gurugram|gurgaon|noida)\b/i.test(String(value || ""));
}

function locationMentionsUnitedStates(value = "") {
  const location = String(value || "");
  return /\b(united states|usa|u\.s\.a\.|u\.s\.|us)\b/i.test(location)
    || /\b(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|IA|ID|IL|IN|KS|KY|LA|MA|MD|ME|MI|MN|MO|MS|MT|NC|ND|NE|NH|NJ|NM|NV|NY|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VA|VT|WA|WI|WV|WY)\b/.test(location);
}

function defaultExperienceKeys(history = [], resumeModeValue = "professional") {
  let entries = Array.isArray(history) ? history.filter(isCompleteExperience) : [];
  if (normalizeResumeMode(resumeModeValue) !== "professional") {
    entries = entries
      .filter((item) => !locationMentionsIndia(item.location) && locationMentionsUnitedStates(item.location))
      .slice(0, 2);
  }
  return entries.map((item) => item.key).filter(Boolean);
}

const DISCOVERY_SEARCHES = [
  {
    group: "Greenhouse",
    items: [
      { label: "Software engineer", query: 'site:boards.greenhouse.io "Software Engineer" "United States"' },
      { label: "Backend remote", query: 'site:boards.greenhouse.io "Backend Engineer" "Remote"' },
      { label: "New grad", query: 'site:boards.greenhouse.io "New Grad" "Software Engineer"' },
      { label: "Data analyst", query: 'site:boards.greenhouse.io "Data Analyst" "United States"' },
      { label: "Business systems", query: 'site:boards.greenhouse.io "Business Systems Analyst" "United States"' },
    ],
  },
  {
    group: "Ashby",
    items: [
      { label: "Software engineer", query: 'site:jobs.ashbyhq.com "Software Engineer" "United States"' },
      { label: "Backend remote", query: 'site:jobs.ashbyhq.com "Backend Engineer" "Remote"' },
      { label: "New grad", query: 'site:jobs.ashbyhq.com "New Grad" "Software Engineer"' },
      { label: "Data analyst", query: 'site:jobs.ashbyhq.com "Data Analyst" "United States"' },
      { label: "Business analyst", query: 'site:jobs.ashbyhq.com "Business Analyst" "United States"' },
    ],
  },
  {
    group: "Lever",
    items: [
      { label: "Software engineer", query: 'site:jobs.lever.co "Software Engineer" "United States"' },
      { label: "Backend remote", query: 'site:jobs.lever.co "Backend Engineer" "Remote"' },
      { label: "New grad", query: 'site:jobs.lever.co "New Grad" "Software Engineer"' },
      { label: "Data analyst", query: 'site:jobs.lever.co "Data Analyst" "United States"' },
      { label: "Operations analyst", query: 'site:jobs.lever.co "Operations Analyst" "United States"' },
    ],
  },
  {
    group: "Rippling",
    items: [
      { label: "Software engineer", query: 'site:ats.rippling.com "Software Engineer" "United States"' },
      { label: "Backend remote", query: 'site:ats.rippling.com "Backend Engineer" "Remote"' },
      { label: "Data analyst", query: 'site:ats.rippling.com "Data Analyst" "United States"' },
    ],
  },
  {
    group: "Higher Ed / University",
    items: [
      { label: "ERP analyst", query: 'site:higheredjobs.com "ERP Analyst" "United States"' },
      { label: "Programmer analyst", query: 'site:higheredjobs.com "Programmer Analyst" "United States"' },
      { label: "Institutional data", query: 'site:higheredjobs.com "Institutional Data Analyst" "United States"' },
      { label: "Research analyst", query: 'site:higheredjobs.com "Research Analyst" SQL "United States"' },
      { label: "Business systems", query: 'site:higheredjobs.com "Business Systems Analyst" "United States"' },
    ],
  },
].map((group) => ({
  ...group,
  items: group.items.map((item) => ({ ...item, url: googleRecentSearchUrl(item.query) })),
}));

const JOB_SEARCH_RESOURCES = [
  {
    label: "FrogHireAI Chrome extension",
    description: "Fast H-1B sponsorship visibility check before spending time on an application.",
    url: "https://chromewebstore.google.com/detail/froghireai-ai-resume-job/jabnaledogdghdbckajlnbipcdicinom",
  },
  {
    label: "FrogHireAI FAQ",
    description: "Reminder: use sponsorship signals as a filter, then confirm with recruiter or job posting.",
    url: "https://www.froghire.ai/help/faq",
  },
];

function hiringManagerTitles(roleTitle) {
  const role = String(roleTitle || "").toLowerCase();
  if (/data|analytics|business intelligence/.test(role)) return ["data engineering manager", "director of data engineering"];
  if (/machine learning|\bai\b|artificial intelligence/.test(role)) return ["AI engineering manager", "director of AI engineering"];
  if (/security|cyber/.test(role)) return ["security engineering manager", "director of security engineering"];
  if (/product manager|product owner/.test(role)) return ["director of product", "head of product"];
  if (/business analyst|systems analyst/.test(role)) return ["business systems manager", "director of business systems"];
  if (/gtm|revenue operations|revops|sales operations/.test(role)) return ["GTM leader", "head of revenue operations"];
  if (/frontend|front-end/.test(role)) return ["frontend engineering manager", "director of frontend engineering"];
  if (/backend|back-end|platform|infrastructure/.test(role)) return ["backend engineering manager", "director of platform engineering"];
  return ["engineering manager", "director of engineering"];
}

function searchesForDraft(draft) {
  const company = String(draft?.company_name || "").trim();
  const role = String(draft?.role_title || draft?.analysis?.target_role || "").trim();
  if (!company) return { people: [], posts: [] };
  const managerTitles = hiringManagerTitles(role);
  const peopleQueries = [
    { label: "Technical recruiters", query: `technical recruiter at ${company}` },
    { label: "Talent acquisition", query: `talent acquisition at ${company}` },
    ...managerTitles.map((title, index) => ({ label: index === 0 ? "Likely hiring managers" : "Department leaders", query: `${title} at ${company}` })),
    ...(role ? [{ label: "People in this role", query: `${role} at ${company}` }] : []),
  ];
  const postQueries = [
    ...(role ? [
      { label: "Hiring for this role", query: `${company} hiring ${role}` },
      { label: "Join my team", query: `${company} join my team ${role}` },
      { label: "We are hiring", query: `${company} we are hiring ${role}` },
    ] : []),
    { label: "Company hiring posts", query: `${company} hiring` },
    { label: "Company team posts", query: `${company} join our team` },
  ];
  return {
    people: peopleQueries.map((item) => ({ ...item, url: linkedinSearchUrl("people", item.query) })),
    posts: postQueries.map((item) => ({ ...item, url: linkedinSearchUrl("content", item.query) })),
  };
}

function Preview({ preview }) {
  if (!preview) return <div className="blank-state">Resume content will appear here when generation finishes.</div>;
  return (
    <div className="resume-preview">
      <h2>{preview.name}</h2>
      <div className="resume-contact">{[preview.contact?.location, preview.contact?.phone, preview.contact?.email].filter(Boolean).join(" · ")}</div>
      <h1>{preview.title}</h1>
      <section><h3>Summary</h3><p>{preview.summary}</p></section>
      <section>
        <h3>Technical Skills</h3>
        {(preview.technical_skills || []).map((skill) => <p key={skill.category}><strong>{skill.category}:</strong> {skill.items}</p>)}
      </section>
      <section>
        <h3>Professional Experience</h3>
        {(preview.experience || []).map((item, index) => (
          <article className="experience-row" key={`${item.company}-${index}`}>
            <div className="experience-heading"><strong>{item.company}</strong><span>{item.dates}</span></div>
            <div className="experience-heading"><em>{item.title}</em><span>{item.location}</span></div>
            <ul>{(item.bullets || []).map((bullet, bulletIndex) => <li key={bulletIndex}>{bullet}</li>)}</ul>
          </article>
        ))}
      </section>
    </div>
  );
}

function reviewGroupLabel(group) {
  if (group.section === "top_title") return "Resume title";
  if (group.section === "summary") return "Summary";
  if (group.section === "experience_title") return `${group.company || group.role_key} title`;
  if (group.section === "experience") return `${group.company || group.role_key} experience`;
  if (group.section?.startsWith("skills.")) return `Skills · ${String(group.section).split(".").pop().replaceAll("_", " ")}`;
  return "Resume change";
}

function ReviewChanges({ draft }) {
  const result = draft?.audit_result || {};
  const reviewGroups = auditReviewGroups(draft);
  const componentScores = result.component_scores && typeof result.component_scores === "object"
    ? Object.entries(result.component_scores)
    : [];
  const findings = Array.isArray(result.manual_findings) ? result.manual_findings : [];
  const reviewBasis = result.review_basis && typeof result.review_basis === "object"
    ? result.review_basis
    : {};
  const nonBlockingGaps = Array.isArray(result.non_blocking_gaps)
    ? result.non_blocking_gaps
    : [];
  return (
    <div className="quality-review-panel quality-changes-view" data-resume-version-view="changes">
      {result.review_summary ? <p className="quality-review-explanation">{result.review_summary}</p> : null}
      {reviewBasis.normalized_market_title ? <ReviewBasis basis={reviewBasis} /> : null}
      {Number.isFinite(result.overall_score) || componentScores.length ? (
        <div className="quality-scores">
          {Number.isFinite(result.overall_score) ? <span><strong>{result.overall_score}</strong> Draft quality</span> : null}
          {componentScores.map(([name, score]) => <span key={name}><strong>{score}</strong> {name === "ats_alignment" ? "Requirement alignment" : name.replaceAll("_", " ")}</span>)}
        </div>
      ) : null}
      {Number.isFinite(result.overall_score) || componentScores.length ? (
        <p className="quality-review-explanation">These scores assess this draft. They do not indicate whether an employer has reviewed or advanced your application.</p>
      ) : null}
      {findings.length ? (
        <div className="quality-findings">
          {findings.map((finding) => (
            <div className="quality-finding" key={finding.id || `${finding.path}-${finding.problem}`}>
              <strong>{finding.problem}</strong>
              <span>{finding.recommendation}</span>
            </div>
          ))}
        </div>
      ) : null}
      {reviewGroups.length ? (
        <div className="quality-changes">
          {reviewGroups.map((group) => (
            <div className="quality-change" key={group.change_id} data-review-group={group.change_id}>
              <div className="quality-change-heading"><strong>{reviewGroupLabel(group)}</strong></div>
              <div className="quality-change-diff">
                <span className="quality-change-current"><b>Remove</b>{auditValueText(group.current) || "Not present"}</span>
                <span className="quality-change-proposed"><b>Add</b>{auditValueText(group.proposed) || "Not present"}</span>
              </div>
              {group.reason ? <small>{group.reason}</small> : null}
              {Array.isArray(group.supported_by) && group.supported_by.length ? (
                <div className="quality-reviewer-support">
                  {group.supported_by.map((reviewer) => <span key={reviewer}>{reviewer.replaceAll("_", " ")}</span>)}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : <div className="blank-state compact">Luna did not make any material changes.</div>}
      {nonBlockingGaps.length ? <ReviewGaps gaps={nonBlockingGaps} /> : null}
    </div>
  );
}

function ResumeVersionSelector({ draft, value, onChange }) {
  const original = originalResumeVersion(draft);
  const reviewed = reviewedResumeVersion(draft);
  const changes = auditReviewGroups(draft);
  return (
    <div className="resume-version-tabs" role="tablist" aria-label="Resume versions">
      <button
        role="tab"
        aria-selected={value === "original"}
        className={value === "original" ? "active" : ""}
        disabled={!original}
        onClick={() => onChange("original")}
      >Original</button>
      <button
        role="tab"
        aria-selected={value === "luna_reviewed"}
        className={value === "luna_reviewed" ? "active" : ""}
        disabled={!versionHasResume(reviewed)}
        onClick={() => onChange("luna_reviewed")}
      >Luna Reviewed</button>
      <button
        role="tab"
        aria-selected={value === "changes"}
        className={value === "changes" ? "active" : ""}
        disabled={!changes.length}
        onClick={() => onChange("changes")}
      >Changes</button>
    </div>
  );
}

function QualityReviewBand({ draft, busy, onRetry, onOpenEditor }) {
  const state = auditStateFromDraft(draft, busy === "audit-retry");
  const result = draft?.audit_result || {};
  const findings = Array.isArray(result.manual_findings) ? result.manual_findings : [];
  const reviewBasis = result.review_basis && typeof result.review_basis === "object"
    ? result.review_basis
    : {};
  const nonBlockingGaps = Array.isArray(result.non_blocking_gaps)
    ? result.non_blocking_gaps
    : [];
  const actionBusy = busy.startsWith("audit-");
  return (
    <section className={`quality-review-band quality-${state.status}`} data-audit-status={state.status}>
      <div className="quality-review-summary">
        <div><span>Quality review</span><strong>{state.label}</strong></div>
        {result.assumptions_unverified ? <small>JD-based project details and measurements need your review.</small> : null}
        <div className="quality-review-controls">
          {["technical_failed", "stale"].includes(state.status) ? <button disabled={actionBusy} onClick={onRetry}>{busy === "audit-retry" ? "Reviewing..." : "Retry review"}</button> : null}
          {state.status === "manual_attention" ? (
            <>
              <button disabled={actionBusy} onClick={onRetry}>{busy === "audit-retry" ? "Reviewing..." : result.generation_method === "jd_only" ? "Review and apply" : "Retry review"}</button>
              <button onClick={onOpenEditor}>Open Full Editor</button>
            </>
          ) : null}
        </div>
      </div>
      {state.status === "technical_failed" && result.error ? <small className="quality-review-error">{result.error}</small> : null}
      {state.status !== "manual_attention" && nonBlockingGaps.length ? (
        <details className="quality-review-panel"><summary>Review notes — PDF export is available after review</summary><ReviewGaps gaps={nonBlockingGaps} /></details>
      ) : null}
      {state.status === "manual_attention" ? (
        <div className="quality-review-panel quality-blocked-panel">
          {result.review_summary ? <p className="quality-review-explanation">{result.review_summary}</p> : null}
          {reviewBasis.normalized_market_title ? (
            <ReviewBasis basis={reviewBasis} />
          ) : null}
          {findings.length ? <div className="quality-findings">{findings.map((finding) => <div className="quality-finding" key={finding.id || `${finding.path}-${finding.problem}`}><strong>{finding.problem}</strong><span>{finding.recommendation}</span></div>)}</div> : null}
          {nonBlockingGaps.length ? <ReviewGaps gaps={nonBlockingGaps} /> : null}
        </div>
      ) : null}
    </section>
  );
}

function ReviewBasis({ basis }) {
  const rows = [
    ["Recruiter", basis.technical_recruiter_priorities],
    ["Hiring manager", basis.hiring_manager_priorities],
    ["Principal engineer", basis.principal_engineer_priorities],
  ];
  return (
    <div className="quality-review-basis">
      <strong>Review target: {basis.normalized_market_title}</strong>
      {basis.advertised_job_title ? <span>Posted as {basis.advertised_job_title}</span> : null}
      {basis.title_rationale ? <p><b>Title review</b>{basis.title_rationale}</p> : null}
      {rows.map(([label, priorities]) => (
        Array.isArray(priorities) && priorities.length
          ? <p key={label}><b>{label}</b>{priorities.join(" · ")}</p>
          : null
      ))}
    </div>
  );
}

function ReviewGaps({ gaps }) {
  const measurementNotes = (Array.isArray(gaps) ? gaps : []).filter((gap) => gap?.kind === "numerical_target");
  const visibleGaps = (Array.isArray(gaps) ? gaps : []).filter((gap) => gap?.kind !== "numerical_target").filter((gap) => ![
    "domain_context", "application_condition", "credential_or_duration",
  ].includes(String(gap?.kind || "")));
  if (!visibleGaps.length && !measurementNotes.length) return null;
  return (
    <div className="quality-review-gaps">
      {measurementNotes.length ? <><strong>Measurement target (advisory)</strong>{measurementNotes.map((note, index) => <p key={note.id || index}><b>{note.gap}</b> {note.impact}</p>)}</> : null}
      {visibleGaps.length ? <strong>Requirements not supported by profile evidence</strong> : null}
      {visibleGaps.map((gap, index) => (
        <p key={gap.id || index}>
          <b>{gap.gap || "Unsupported requirement"}</b>
          {gap.impact ? ` ${gap.impact}` : ""}
        </p>
      ))}
    </div>
  );
}

function History({ history }) {
  if (!history?.count) return null;
  return (
    <section className="history-band">
      <div className="section-heading"><strong>{history.count} previous application{history.count === 1 ? "" : "s"}</strong></div>
      {(history.applications || []).map((item) => (
        <div className="history-row" key={item.id || `${item.applied_date}-${item.role_title}`}>
          <div><strong>{item.role_title || item.target_role || "Saved resume"}</strong><span>{item.status || "Applied"}</span></div>
          <small>{item.applied_date || "Date unavailable"}{item.resume_title ? ` · ${item.resume_title}` : ""}</small>
        </div>
      ))}
    </section>
  );
}

const APPLICATION_FIELDS = [
  ["firstName", "First name"], ["middleName", "Middle name"], ["lastName", "Last name"],
  ["addressLine1", "Address line 1"], ["addressLine2", "Address line 2"], ["city", "City"],
  ["state", "State / province"], ["postalCode", "Postal code"], ["country", "Country"],
  ["linkedinUrl", "LinkedIn URL"], ["githubUrl", "GitHub URL"], ["portfolioUrl", "Portfolio URL"],
  ["websiteUrl", "Website URL"], ["yearsOfExperience", "Years of experience"],
  ["currentTitle", "Current title"], ["currentCompany", "Current company"],
  ["highestDegree", "Highest degree"], ["graduationYear", "Graduation year"],
  ["salaryExpectation", "Salary expectation"], ["noticePeriod", "Notice period"],
  ["relocationWilling", "Willing to relocate"], ["workAuthorization", "Authorized to work"],
  ["sponsorshipRequired", "Requires sponsorship"], ["workAuthExpiration", "Authorization expiration"],
  ["j1Visa", "Previously held J-1 visa"],
];

function emptyApplicationProfile() {
  return Object.fromEntries([...APPLICATION_FIELDS.map(([key]) => [key, ""]), ["autoFillEnabled", false], ["customAnswers", {}]]);
}

function customAnswersText(answers) {
  return Object.entries(answers || {}).map(([question, answer]) => `${question} => ${answer}`).join("\n");
}

function parseCustomAnswers(value) {
  const answers = {};
  String(value || "").split("\n").forEach((line) => {
    const separator = line.indexOf("=>");
    if (separator < 1) return;
    const question = line.slice(0, separator).trim();
    const answer = line.slice(separator + 2).trim();
    if (question && answer) answers[question] = answer;
  });
  return answers;
}

function AutofillWorkspace({
  status, profile, application, fullName, identities, identityId, drafts, selectedDraftId,
  busy, message, saveState, answers, answerBusy, overwritePrompt, onDismissOverwritePrompt, onFillSingle, onFillWorkdayExperience, onFillWorkdayEducation, onFillWorkdayAuth, workdayPassword, onWorkdayPassword,
  onIdentity, onRefresh, onFill, onAttach, onSelectDraft, onAskQuestion, onCopyAnswer,
  onApplication, onFullName, onSave, onImport, onExport, onReset,
}) {
  const matchedFields = (status?.fields || []).filter((field) => field.matched && field.type !== "file");
  const percent = status?.totalFields ? Math.round((status.filledFields / status.totalFields) * 100) : 0;
  const platformLabel = status?.platform === "generic"
    ? "Company career site"
    : status?.platform
      ? `${status.platform} application`
      : "Application";
  const unmatched = (status?.fields || []).filter((field) => field.type !== "file" && !field.filled && !field.matched && !field.applicationQuestion);
  const review = (status?.fields || []).filter((field) => field.reviewRequired && !field.filled);
  const questions = status?.questions || [];
  const recentResumes = recentPdfDrafts(drafts);
  const selectedResume = recentResumes.find((item) => item.id === selectedDraftId);
  return (
    <section className="autofill-workspace">
      <div className="autofill-heading">
        <div><h2>Application Autofill</h2><p>{status?.supported ? platformLabel : "Open a job application page."}</p></div>
        <button onClick={onRefresh} disabled={busy !== ""}>Refresh</button>
      </div>

      {message ? <div className={message.type === "error" ? "error-band compact" : "success-band"}>{message.text}</div> : null}

      <div className="autofill-status">
        <div><strong>{status?.filledFields || 0}/{status?.totalFields || 0}</strong><span>fields filled</span></div>
        <div><strong>{status?.matchedFields || 0}</strong><span>recognized</span></div>
        <div><strong>{status?.fileFields || 0}</strong><span>file fields</span></div>
      </div>
      <div className="autofill-progress"><span style={{ width: `${percent}%` }} /></div>

      <label>Contact identity<select value={identityId} onChange={(event) => onIdentity(event.target.value)}>{(identities || []).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      <div className="autofill-actions">
        <button className="primary" disabled={!status?.supported || !status?.applicationPage || busy !== ""} onClick={() => onFill(null)}>{busy === "fill" ? "Filling..." : "Fill all"}</button>
        <label>Resume generated in the last 24 hours<select aria-label="Resume to attach and answer with" value={selectedDraftId} onChange={(event) => onSelectDraft(event.target.value)}><option value="">{recentResumes.length ? "Select generated resume" : "No current PDF available"}</option>{recentResumes.map((item) => <option key={item.id} value={item.id}>{item.company_name} - {item.role_title} - {generatedAgo(item.pdf_generated_at)}</option>)}</select></label>
        <button disabled={!selectedDraftId || !status?.fileFields || busy !== ""} onClick={onAttach}>{busy === "attach" ? "Attaching..." : "Attach resume"}</button>
        {["workday", "icims", "oracle", "successfactors", "avature"].includes(status?.platform) ? (
          <button disabled={busy !== ""} onClick={onFillWorkdayAuth}>
            {busy === "workday-auth" ? "Filling..." : "Fill Sign-In / Email Gate"}
          </button>
        ) : null}
        {status?.platform === "workday" ? (
          <>
            <button disabled={!selectedDraftId || busy !== ""} onClick={() => onFillWorkdayExperience(true, null)}>
              {busy === "workday-exp" ? "Filling..." : "Fill All Workday Experience (JSON)"}
            </button>
            <button disabled={!selectedDraftId || busy !== ""} onClick={onFillWorkdayEducation}>
              {busy === "workday-edu" ? "Filling..." : "Fill Workday Education (JSON)"}
            </button>
            {selectedResume?.preview?.experience?.length ? (
              <div className="button-row" style={{ flexWrap: "wrap" }}>
                {selectedResume.preview.experience.map((item, idx) => (
                  <button
                    key={`${item.company || idx}-${idx}`}
                    type="button"
                    className="secondary"
                    disabled={busy !== ""}
                    onClick={() => onFillWorkdayExperience(true, idx)}
                  >
                    {busy === `workday-exp:${idx}` ? "..." : `Fill ${item.company || `Role ${idx + 1}`}`}
                  </button>
                ))}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
      {overwritePrompt ? (
        <div className="decision-band">
          <strong>Existing field values detected</strong>
          <p>Do you want to replace existing values or fill only empty fields?</p>
          <div className="button-row">
            <button className="primary" onClick={() => onFill(true)}>Replace all</button>
            <button onClick={() => onFill(false)}>Fill empty only</button>
            <button className="secondary" onClick={onDismissOverwritePrompt}>Cancel</button>
          </div>
        </div>
      ) : null}
      {!recentResumes.length ? <small className="field-error">Generate a new PDF in the Resume tab before attaching it or asking AI.</small> : null}
      <small className="autofill-note">Existing answers are left unchanged. The extension never submits the application.</small>

      {questions.length ? <section className="application-questions"><div className="application-questions-heading"><strong>Application questions</strong><span>{questions.length}</span></div>{questions.map((question) => {
        const savedCandidate = answers?.[question.questionId];
        const saved = savedCandidate?.resume_revision === selectedResume?.resume_revision ? savedCandidate : null;
        const overLimit = saved?.answer && question.maxLength > 0 && saved.answer.length > question.maxLength;
        return <article className="application-question" data-question-id={question.questionId} key={question.questionId}><div className="application-question-top"><strong>{question.label}</strong>{question.required ? <span>Required</span> : null}</div>{question.maxLength ? <small>Limit: {question.maxLength} characters</small> : null}{question.aiEligible ? <button className="question-ai-button" disabled={!selectedDraftId || answerBusy !== ""} onClick={() => onAskQuestion(question)}>{answerBusy === question.questionId ? "Writing..." : saved ? "Regenerate" : "Ask AI"}</button> : <small className="question-manual-note">{question.aiBlockedReason || "Answer this question manually."}</small>}{saved ? <div className="application-answer"><div><span>{saved.answer.length}{question.maxLength ? `/${question.maxLength}` : ""} characters</span><button onClick={() => onCopyAnswer(saved.answer)}>Copy</button></div><p>{saved.answer}</p>{overLimit ? <small className="field-error">The generated answer is over this field's character limit. Regenerate or shorten it before using it.</small> : null}</div> : null}</article>;
      })}</section> : null}

      {matchedFields.length ? <details className="field-review"><summary>{matchedFields.length} matched field{matchedFields.length === 1 ? "" : "s"} (fill individually)</summary>{matchedFields.map((field, index) => <div key={`${field.name}-${index}`}><strong>{field.label}</strong><span>{field.filled ? "Filled" : "Empty"}</span><button type="button" disabled={busy !== ""} onClick={() => onFillSingle(field)}>{busy === `field:${field.name || field.label}` ? "..." : field.filled ? "Replace" : "Fill"}</button></div>)}</details> : null}
      {review.length ? <details className="field-review"><summary>{review.length} saved sensitive answer{review.length === 1 ? "" : "s"} available</summary>{review.map((field, index) => <div key={`${field.name}-${index}`}><strong>{field.label}</strong><span>{field.dataField}</span></div>)}</details> : null}
      {unmatched.length ? <details className="field-review"><summary>{unmatched.length} unmatched field{unmatched.length === 1 ? "" : "s"}</summary>{unmatched.map((field, index) => <div key={`${field.name}-${index}`}><strong>{field.label}</strong><span>{field.required ? "Required" : field.type}</span></div>)}</details> : null}

      <details className="autofill-profile-editor">
        <summary>Autofill profile <span>{saveState}</span></summary>
        <section className="autofill-name-section"><h3>Name</h3><label>Full name<input value={fullName} onChange={(event) => onFullName(event.target.value)} /></label><div className="profile-field-grid">{APPLICATION_FIELDS.filter(([key]) => ["firstName", "middleName", "lastName"].includes(key)).map(([key, label]) => <label key={key}>{label}<input value={application[key] || ""} onChange={(event) => onApplication(key, event.target.value)} /></label>)}</div></section>
        <div className="profile-field-grid">
          {APPLICATION_FIELDS.filter(([key]) => !["firstName", "middleName", "lastName"].includes(key)).map(([key, label]) => <label key={key}>{label}<input value={application[key] || ""} onChange={(event) => onApplication(key, event.target.value)} /></label>)}
        </div>
        <label className="autofill-toggle"><input type="checkbox" checked={application.autoFillEnabled !== false} onChange={(event) => onApplication("autoFillEnabled", event.target.checked)} />After approval, continue filling newly rendered steps in this application</label>
        <label>Custom answers<textarea value={customAnswersText(application.customAnswers)} onChange={(event) => onApplication("customAnswers", parseCustomAnswers(event.target.value))} placeholder="Question text => Saved answer" /></label>
        <label>Workday account password (stored locally in Chrome only)<input type="password" value={workdayPassword || ""} onChange={(event) => onWorkdayPassword(event.target.value)} placeholder="Optional common Workday password" /></label>
        <div className="button-row"><button className="primary" onClick={() => onSave("permanent")}>Save permanently</button><button onClick={() => onSave("session")}>Use this session</button></div>
        <div className="profile-data-actions"><button onClick={onExport}>Export JSON</button><label className="file-button">Import JSON<input type="file" accept="application/json,.json" onChange={onImport} /></label><button className="danger-text" onClick={onReset}>Clear application fields</button></div>
        <small>Email, phone, and location come from the selected contact identity: {profile?.identityLabel || "default"}. Address fields come from this autofill profile.</small>
      </details>
    </section>
  );
}

function JobSearchWorkspace({ onLinkedInJobSearch, onDiscoverySearch, onResourceOpen, linkedInTimeRange, onLinkedInTimeRange }) {
  const linkedInSearches = useMemo(() => LINKEDIN_JOB_SEARCHES.map((group) => ({
    ...group,
    items: group.items.map((item) => ({
      ...item,
      url: linkedinJobSearchUrl({ ...item, timeRange: linkedInTimeRange }),
    })),
  })), [linkedInTimeRange]);
  const selectedWindow = LINKEDIN_TIME_WINDOWS.find((item) => item.value === linkedInTimeRange) || LINKEDIN_TIME_WINDOWS[LINKEDIN_TIME_WINDOWS.length - 1];

  return (
    <section className="job-search-workspace">
      <div className="autofill-heading">
        <div>
          <h2>Job Search</h2>
          <p>Open fresh job searches without selecting a resume draft.</p>
        </div>
      </div>

      <div className="search-tools">
        <div className="search-intro">
          <strong>LinkedIn fresh jobs</strong>
          <p>Classic LinkedIn search with your selected time window and newest-first sort.</p>
        </div>
        <div className="time-window-control" role="group" aria-label="LinkedIn posted time">
          {LINKEDIN_TIME_WINDOWS.map((item) => (
            <button
              className={linkedInTimeRange === item.value ? "active" : ""}
              key={item.value}
              onClick={() => onLinkedInTimeRange(item.value)}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </div>
        {linkedInSearches.map((group) => (
          <section className="search-group" key={group.group}>
            <h4>{group.group} - {selectedWindow.label}</h4>
            {group.items.map((item) => (
              <button className="search-row" key={`${group.group}-${item.keywords}`} onClick={() => onLinkedInJobSearch(item.url)}>
                <span><strong>{item.label}</strong><small>{item.keywords}</small></span>
                <b>{selectedWindow.label}</b>
              </button>
            ))}
          </section>
        ))}

        <div className="search-intro discovery-intro">
          <strong>HiringCafe fresh jobs</strong>
          <p>HiringCafe's native Boolean job-title filter, grouped like LinkedIn and limited to Past 24 hours.</p>
        </div>
        {HIRINGCAFE_JOB_SEARCHES.map((group) => (
          <section className="search-group hiringcafe-search-group" key={`hiringcafe-${group.group}`}>
            <h4>{group.group} - HiringCafe</h4>
            {group.items.map((item) => (
              <a className="search-row" key={`hiringcafe-${group.group}-${item.keywords}`} href={item.url} target="_blank" rel="noopener noreferrer">
                <span><strong>{item.label}</strong><small>{item.keywords}</small></span>
                <b>24h</b>
              </a>
            ))}
          </section>
        ))}

        <div className="search-intro discovery-intro">
          <strong>Discover ATS jobs</strong>
          <p>Google searches open ATS boards indexed in the last 24 hours.</p>
        </div>
        {DISCOVERY_SEARCHES.map((group) => (
          <section className="search-group" key={group.group}>
            <h4>{group.group}</h4>
            {group.items.map((item) => (
              <button className="search-row" key={`${group.group}-${item.query}`} onClick={() => onDiscoverySearch(item.url)}>
                <span><strong>{item.label}</strong><small>{item.query}</small></span>
                <b>24h</b>
              </button>
            ))}
          </section>
        ))}

        <div className="search-intro discovery-intro">
          <strong>Sponsorship visibility</strong>
          <p>Use this as a quick H-1B sponsorship filter, then confirm role-level sponsorship before applying.</p>
        </div>
        <section className="search-group">
          <h4>FrogHireAI</h4>
          {JOB_SEARCH_RESOURCES.map((item) => (
            <button className="search-row" key={item.url} onClick={() => onResourceOpen(item.url)}>
              <span><strong>{item.label}</strong><small>{item.description}</small></span>
              <b>Open</b>
            </button>
          ))}
        </section>
      </div>
    </section>
  );
}

function App() {
  const [server, setServer] = useState(null);
  const [resumeStorageKey, setResumeStorageKey] = useState("");
  const [savedResumeNotice, setSavedResumeNotice] = useState("");
  const [jdViewMode, setJdViewMode] = useState("cleaned");
  const [serverUrl, setServerUrl] = useState("http://127.0.0.1:5001");
  const [context, setContext] = useState(null);
  const [contextForm, setContextForm] = useState(emptyContext());
  const [resolution, setResolution] = useState({ history: null, issues: [], draft: null });
  const [drafts, setDrafts] = useState([]);
  const [hiddenDraftIds, setHiddenDraftIds] = useState([]);
  const [draft, setDraft] = useState(null);
  useEffect(() => setSavedResumeNotice(""), [draft?.id, draft?.resume_revision]);
  const [viewingCurrent, setViewingCurrent] = useState(true);
  const draftRef = useRef(null);
  const viewingCurrentRef = useRef(true);
  const contextResolveRef = useRef(0);
  const draftLoadRef = useRef(0);
  const selectedDraftIdRef = useRef("");
  const currentContextRef = useRef(null);
  const generatingContextRef = useRef("");
  const panelInstanceIdRef = useRef(`${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const [identityId, setIdentityId] = useState("");
  const [resumeMode, setResumeMode] = useState("professional");
  const [enabledKeys, setEnabledKeys] = useState([]);
  const [tab, setTab] = useState("preview");
  const [linkedInTimeRange, setLinkedInTimeRange] = useState("r86400");
  const [error, setErrorMessage] = useState("");
  const [errorDraftId, setErrorDraftId] = useState("");
  const [busy, setBusy] = useState("");
  const [jobFit, setJobFit] = useState(null);
  const [quickDraftId, setQuickDraftId] = useState("");
  const [quickHydratedDraftId, setQuickHydratedDraftId] = useState("");
  const [quickEdits, setQuickEdits] = useState({ title: "", summary: "", skills_text: "", experience: [] });
  const [quickDirty, setQuickDirty] = useState(false);
  const [saveState, setSaveState] = useState("");
  const [resumeCopyState, setResumeCopyState] = useState("");
  const [resumeVersionView, setResumeVersionView] = useState("luna_reviewed");
  const quickDirtyRef = useRef(false);
  const quickEditVersionRef = useRef(0);
  const quickEditsRef = useRef(quickEdits);
  const quickSavePromiseRef = useRef(null);
  const [assistantDraftId, setAssistantDraftId] = useState("");
  const [assistantState, setAssistantState] = useState(emptyAssistantState());
  const [assistantBusy, setAssistantBusy] = useState("");
  const assistantDraftRef = useRef("");
  const [showApply, setShowApply] = useState(false);
  const [applyForm, setApplyForm] = useState({ applied_date: new Date().toISOString().slice(0, 10), status: "Applied", source: "LinkedIn", notes: "" });
  const [workspace, setWorkspace] = useState("resume");
  const [autofillStatus, setAutofillStatus] = useState(null);
  const [autofillProfile, setAutofillProfile] = useState(null);
  const [applicationEdits, setApplicationEdits] = useState(emptyApplicationProfile());
  const [autofillFullName, setAutofillFullName] = useState("");
  const [autofillDraftId, setAutofillDraftId] = useState("");
  const [autofillBusy, setAutofillBusy] = useState("");
  const [autofillMessage, setAutofillMessage] = useState(null);
  const [autofillSaveState, setAutofillSaveState] = useState("");
  const [autofillAnswers, setAutofillAnswers] = useState({});
  const [autofillAnswerBusy, setAutofillAnswerBusy] = useState("");
  const [panelSide, setPanelSide] = useState("right");
  const [workdayPassword, setWorkdayPassword] = useState("");

  useEffect(() => {
    chrome.storage.local.get(["panelSide", "workdayAccountPassword"]).then((stored) => {
      if (stored?.panelSide === "left" || stored?.panelSide === "right") setPanelSide(stored.panelSide);
      if (stored?.workdayAccountPassword) setWorkdayPassword(stored.workdayAccountPassword);
    }).catch(() => {});
  }, []);

  function updateWorkdayPassword(value) {
    setWorkdayPassword(value);
    chrome.storage.local.set({ workdayAccountPassword: value }).catch(() => {});
  }

  function togglePanelSide() {
    const next = panelSide === "left" ? "right" : "left";
    setPanelSide(next);
    chrome.storage.local.set({ panelSide: next }).catch(() => {});
    try {
      window.parent?.postMessage({ type: "RESUME_PANEL_SIDE", panelSide: next }, "*");
    } catch (_) {}
  }

  function setError(message, draftId = "") {
    setErrorMessage(String(message || ""));
    setErrorDraftId(message ? String(draftId || "") : "");
  }

  async function loadServer() {
    const stored = await send({ type: "GET_SERVER_URL" });
    if (stored?.url) setServerUrl(stored.url);
    try {
      const data = await api("/api/extension/status");
      setServer(data);
      setError("");
      const completeKeys = defaultExperienceKeys(data.experience_history || [], resumeMode);
      setEnabledKeys((current) => current.length ? current.filter((key) => completeKeys.includes(key)) : completeKeys);
      const preferredIdentity = data.default_identity_id || data.identities?.[0]?.id || "";
      setIdentityId((current) => data.identities?.some((item) => item.id === current) ? current : preferredIdentity);
      return data;
    } catch (loadError) {
      setServer(null);
      setError(loadError.message);
      return null;
    }
  }

  async function loadDrafts() {
    try {
      const data = await api("/api/extension/drafts?limit=50");
      const loadedDrafts = data.drafts || [];
      const availableResumes = recentPdfDrafts(loadedDrafts);
      setDrafts(loadedDrafts);
      setAutofillDraftId((current) => availableResumes.some((item) => item.id === current) ? current : availableResumes[0]?.id || "");
      setServer((current) => current ? { ...current, queue_paused: !!data.queue_paused } : current);
      return loadedDrafts;
    } catch (_) {
      return [];
    }
  }

  function broadcastDraftsChanged(reason = "drafts") {
    chrome.storage.local.set({
      [DRAFT_SYNC_KEY]: {
        at: Date.now(),
        reason,
        draft_id: selectedDraftIdRef.current || "",
        source: panelInstanceIdRef.current,
      },
    }).catch(() => {});
  }

  function broadcastSelectedDraft(draftId) {
    chrome.storage.local.set({
      [SELECTED_DRAFT_SYNC_KEY]: {
        at: Date.now(),
        draft_id: draftId || "",
        source: panelInstanceIdRef.current,
      },
    }).catch(() => {});
  }

  async function refreshSyncedDrafts() {
    const loadedDrafts = await loadDrafts();
    const activeDraftId = selectedDraftIdRef.current;
    if (activeDraftId && loadedDrafts.some((item) => item.id === activeDraftId)) {
      await loadDraft(activeDraftId);
    }
  }

  useEffect(() => {
    setAutofillAnswers({});
    if (!autofillDraftId) return undefined;
    let cancelled = false;
    chrome.storage.local.get(autofillAnswerStorageKey(autofillDraftId)).then((stored) => {
      const saved = stored[autofillAnswerStorageKey(autofillDraftId)];
      if (!cancelled && saved && typeof saved === "object") setAutofillAnswers(saved);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [autofillDraftId]);

  async function loadAutofillProfile(selectedIdentity = identityId) {
    try {
      const data = await send({ type: "AUTOFILL_GET_PROFILE", identityId: selectedIdentity || "" });
      if (!data?.success) throw new Error(data?.error || "The autofill profile is unavailable.");
      setAutofillProfile(data.profile || null);
      setApplicationEdits({ ...emptyApplicationProfile(), ...(data.application || {}) });
      setAutofillFullName(data.profile?.fullName || "");
      return data;
    } catch (loadError) {
      setAutofillMessage({ type: "error", text: loadError.message });
      return null;
    }
  }

  async function refreshAutofillStatus(selectedIdentity = identityId, selectWorkspace = false, inspectGeneric = false) {
    try {
      const result = await send({ type: "AUTOFILL_GET_ACTIVE_STATUS", identityId: selectedIdentity || "", inspectGeneric });
      if (!result?.success) throw new Error(result?.error || "Could not inspect this page.");
      setAutofillStatus(result);
      if (selectWorkspace && result.supported && result.applicationPage) setWorkspace("autofill");
      return result;
    } catch (statusError) {
      setAutofillMessage({ type: "error", text: statusError.message });
      return null;
    }
  }

  async function refreshResumeContext() {
    setBusy("refresh-context");
    setError("");
    try {
      const result = await send({ type: "GET_ACTIVE_CONTEXT", forceRefresh: true });
      if (!result?.context) throw new Error("No supported job could be read from the active tab.");
      setViewingCurrent(true);
      viewingCurrentRef.current = true;
      await resolveContext(result.context);
    } catch (refreshError) {
      setError(refreshError.message);
    } finally {
      setBusy("");
    }
  }

  const [autofillOverwritePrompt, setAutofillOverwritePrompt] = useState(false);

  async function fillActiveApplication(overwriteExisting = null) {
    const hasExisting = (autofillStatus?.fields || []).some((field) => field.matched && field.filled && field.type !== "file");
    if (overwriteExisting === null && hasExisting) {
      setAutofillOverwritePrompt(true);
      return;
    }
    setAutofillOverwritePrompt(false);
    setAutofillBusy("fill");
    setAutofillMessage(null);
    try {
      const result = await send({ type: "AUTOFILL_FILL_ACTIVE", identityId, overwriteExisting: Boolean(overwriteExisting) });
      if (!result?.success && !result?.filledCount) throw new Error(result?.error || "No recognized fields could be filled.");
      setAutofillStatus(result.status || autofillStatus);
      setAutofillMessage({ type: "success", text: `Filled ${result.filledCount} field${result.filledCount === 1 ? "" : "s"}. Review the form before submitting.` });
    } catch (fillError) {
      setAutofillMessage({ type: "error", text: fillError.message });
    } finally {
      setAutofillBusy("");
    }
  }

  async function fillSingleField(field) {
    setAutofillBusy(`field:${field.name || field.label}`);
    setAutofillMessage(null);
    try {
      const result = await send({ type: "AUTOFILL_FILL_SINGLE", identityId, fieldName: field.name || "", fieldLabel: field.label || "", overwriteExisting: true });
      if (!result?.success) throw new Error(result?.error || `Could not fill "${field.label}".`);
      setAutofillStatus(result.status || autofillStatus);
      setAutofillMessage({ type: "success", text: `Filled "${field.label}".` });
    } catch (fillError) {
      setAutofillMessage({ type: "error", text: fillError.message });
    } finally {
      setAutofillBusy("");
    }
  }

  async function attachResumeToApplication() {
    setAutofillBusy("attach");
    setAutofillMessage(null);
    try {
      const result = await send({ type: "AUTOFILL_ATTACH_RESUME", draftId: autofillDraftId });
      if (!result?.success) throw new Error(result?.error || "The resume could not be attached.");
      setAutofillMessage({
        type: "success",
        text: result?.targetKind === "autofill"
          ? `${result.filename} uploaded into the Autofill/Parse resume field.`
          : `${result.filename} was attached. Confirm the file name on the application.`,
      });
      await refreshAutofillStatus();
    } catch (attachError) {
      setAutofillMessage({ type: "error", text: attachError.message });
    } finally {
      setAutofillBusy("");
    }
  }

  async function fillWorkdayExperienceFromJson(overwriteExisting = false, onlyIndex = null) {
    if (!autofillDraftId) return;
    setAutofillBusy(Number.isInteger(onlyIndex) ? `workday-exp:${onlyIndex}` : "workday-exp");
    setAutofillMessage(null);
    try {
      const result = await send({
        type: "AUTOFILL_WORKDAY_EXPERIENCE",
        draftId: autofillDraftId,
        identityId,
        overwriteExisting,
        onlyIndex,
      });
      if (!result?.success) throw new Error(result?.error || "Could not fill Workday experience on this step.");
      setAutofillStatus(result.status || autofillStatus);
      setAutofillMessage({ type: "success", text: `Filled ${result.filledCount} Workday experience fields from stored Resume JSON.` });
    } catch (err) {
      setAutofillMessage({ type: "error", text: err.message });
    } finally {
      setAutofillBusy("");
    }
  }

  async function fillWorkdayEducationFromJson() {
    if (!autofillDraftId) return;
    setAutofillBusy("workday-edu");
    setAutofillMessage(null);
    try {
      const result = await send({
        type: "AUTOFILL_WORKDAY_EDUCATION",
        draftId: autofillDraftId,
        identityId,
        overwriteExisting: true,
      });
      if (!result?.success) throw new Error(result?.error || "Could not fill Workday education on this step.");
      setAutofillStatus(result.status || autofillStatus);
      setAutofillMessage({ type: "success", text: `Filled ${result.filledCount} Workday education fields from stored Resume JSON.` });
    } catch (err) {
      setAutofillMessage({ type: "error", text: err.message });
    } finally {
      setAutofillBusy("");
    }
  }

  async function fillWorkdayAuth() {
    setAutofillBusy("workday-auth");
    setAutofillMessage(null);
    try {
      const result = await send({ type: "AUTOFILL_WORKDAY_AUTH", identityId, password: workdayPassword });
      if (!result?.success) throw new Error(result?.error || "Could not fill Workday sign-in / account fields.");
      setAutofillMessage({ type: "success", text: `Filled ${result.filledCount} Workday sign-in / create-account fields.` });
    } catch (err) {
      setAutofillMessage({ type: "error", text: err.message });
    } finally {
      setAutofillBusy("");
    }
  }

  async function answerApplicationQuestion(question) {
    if (!autofillDraftId || !question?.questionId || !question.aiEligible) return;
    setAutofillAnswerBusy(question.questionId);
    setAutofillMessage(null);
    try {
      const selectedResume = recentPdfDrafts(drafts).find((item) => item.id === autofillDraftId);
      if (!selectedResume) throw new Error("Generate a new PDF before asking AI. Autofill answers use PDFs from the last 24 hours.");
      const data = await api(`/api/extension/drafts/${encodeURIComponent(autofillDraftId)}/application-answer`, {
        method: "POST",
        body: { question: question.label, max_characters: question.maxLength || 0 },
      });
      const answer = String(data.answer?.answer || "").trim();
      if (!answer) throw new Error("The AI returned an empty answer.");
      setAutofillAnswers((current) => {
        const next = { ...current, [question.questionId]: { answer, resume_revision: selectedResume?.resume_revision, created_at: new Date().toISOString() } };
        chrome.storage.local.set({ [autofillAnswerStorageKey(autofillDraftId)]: next }).catch(() => {});
        return next;
      });
    } catch (answerError) {
      setAutofillMessage({ type: "error", text: answerError.message });
    } finally {
      setAutofillAnswerBusy("");
    }
  }

  function updateApplicationField(key, value) {
    setApplicationEdits((current) => ({ ...current, [key]: value }));
    setAutofillSaveState("Unsaved");
  }

  async function saveAutofillProfile(saveTarget) {
    setAutofillSaveState("Saving");
    try {
      const data = await api("/api/extension/autofill-profile", { method: "POST", body: { application: applicationEdits, fullName: autofillFullName, identity_id: identityId, save_target: saveTarget } });
      setAutofillProfile(data.profile || null);
      setApplicationEdits({ ...emptyApplicationProfile(), ...(data.application || {}) });
      setAutofillFullName(data.profile?.fullName || autofillFullName);
      setAutofillSaveState(saveTarget === "permanent" ? "Saved permanently" : "Saved for session");
      await refreshAutofillStatus();
    } catch (saveError) {
      setAutofillSaveState(saveError.message);
    }
  }

  function exportAutofillProfile() {
    const payload = { fullName: autofillFullName, ...applicationEdits };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "job-autofill-profile.json";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function importAutofillProfile(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const imported = JSON.parse(await file.text());
      const source = imported.application && typeof imported.application === "object" ? imported.application : imported;
      const next = { ...emptyApplicationProfile() };
      APPLICATION_FIELDS.forEach(([key]) => { if (source[key] !== undefined) next[key] = String(source[key] ?? ""); });
      next.autoFillEnabled = source.autoFillEnabled !== false;
      next.customAnswers = source.customAnswers && typeof source.customAnswers === "object" ? source.customAnswers : {};
      setApplicationEdits(next);
      setAutofillFullName(String(imported.fullName || imported.name || autofillFullName));
      setAutofillSaveState("Imported, not saved");
    } catch (importError) {
      setAutofillMessage({ type: "error", text: `Import failed: ${importError.message}` });
    }
  }

  function resetAutofillProfile() {
    if (!window.confirm("Clear the application-only fields? Your resume profile and contact identities will stay unchanged.")) return;
    setApplicationEdits(emptyApplicationProfile());
    setAutofillSaveState("Cleared, not saved");
  }

  function commitDraft(nextDraft) {
    selectedDraftIdRef.current = nextDraft?.id || "";
    draftRef.current = nextDraft;
    if (nextDraft?.resume_mode) {
      const nextMode = normalizeResumeMode(nextDraft.resume_mode);
      setResumeMode(nextMode);
      const defaultKeys = defaultExperienceKeys(nextDraft.experience_history_snapshot || [], nextMode);
      const selectedKeys = defaultKeys.filter((key) => (nextDraft.enabled_experience_keys || []).includes(key));
      setEnabledKeys(selectedKeys.length ? selectedKeys : defaultKeys);
    }
    setDraft(nextDraft);
  }

  function rehydrateQuickEdits(nextDraft) {
    const nextValues = quickEditValuesFromDraft(nextDraft);
    setQuickDraftId(nextDraft?.id || "");
    setQuickHydratedDraftId(nextDraft?.id || "");
    setQuickEdits(nextValues);
    quickEditsRef.current = nextValues;
    quickDirtyRef.current = false;
    setQuickDirty(false);
    setSaveState("");
  }

  async function loadDraft(draftId, select = false) {
    if (!draftId) return null;
    if (select) selectedDraftIdRef.current = draftId;
    else if (selectedDraftIdRef.current !== draftId) return null;
    const requestId = ++draftLoadRef.current;
    try {
      const data = await api(`/api/extension/drafts/${encodeURIComponent(draftId)}`);
      if (requestId !== draftLoadRef.current || selectedDraftIdRef.current !== draftId) return null;
      commitDraft(data.draft);
      setIdentityId(data.draft.identity_id || "");
      return data.draft;
    } catch (loadError) {
      if (requestId !== draftLoadRef.current || selectedDraftIdRef.current !== draftId) return null;
      setError(loadError.message);
      return null;
    }
  }

  async function resolveContext(nextContext) {
    if (!nextContext) return;
    setJobFit(null);
    currentContextRef.current = nextContext;
    const nextIdentity = sourceIdentity(nextContext);
    if (generatingContextRef.current && generatingContextRef.current === nextIdentity) {
      setContext(nextContext);
      setContextForm({ ...emptyContext(), ...nextContext });
      return;
    }
    const requestId = ++contextResolveRef.current;
    setContext(nextContext);
    setContextForm({ ...emptyContext(), ...nextContext });
    setApplyForm((current) => ({ ...current, source: sourceLabel(nextContext) }));
    viewingCurrentRef.current = true;
    setViewingCurrent(true);
    api("/api/job-fit/check", {
      method: "POST",
      body: { context: nextContext, resume_mode: resumeMode, cache_only: true },
    }).then((fitData) => {
      if (requestId !== contextResolveRef.current) return;
      if (sourceIdentity(currentContextRef.current) !== nextIdentity) return;
      setJobFit(fitData.job_fit || null);
    }).catch(() => {});
    try {
      const data = await api("/api/extension/contexts/resolve", { method: "POST", body: nextContext });
      if (requestId !== contextResolveRef.current) return;
      setResolution({ history: data.history, issues: data.issues || [], preflight: data.preflight || null, draft: data.draft || null });
      if (data.draft) {
        await loadDraft(data.draft.id, true);
        broadcastSelectedDraft(data.draft.id);
      }
      else {
        if (draftRef.current && sourceIdentity(draftRef.current) === nextIdentity) return;
        draftLoadRef.current += 1;
        commitDraft(null);
      }
      setError("");
    } catch (resolveError) {
      if (requestId !== contextResolveRef.current) return;
      setError(resolveError.message);
    }
  }

  useEffect(() => {
    chrome.storage.local.get("hiddenResumeDraftIds").then((stored) => {
      if (Array.isArray(stored.hiddenResumeDraftIds)) setHiddenDraftIds(stored.hiddenResumeDraftIds);
    }).catch(() => {});
    loadServer().then((ready) => {
      if (!ready) return;
      loadDrafts();
      const initialIdentity = ready.default_identity_id || ready.identities?.[0]?.id || "";
      refreshAutofillStatus(initialIdentity, false);
      send({ type: "GET_ACTIVE_CONTEXT" }).then((result) => {
        if (result?.context) resolveContext(result.context);
      });
    });
    const listener = (message) => {
      if (message?.type === "JOB_CONTEXT_CHANGED" && viewingCurrentRef.current) {
        chrome.tabs.query({ active: true, currentWindow: true }).then((activeTabs) => {
          if (message.tabId !== activeTabs[0]?.id || !viewingCurrentRef.current) return;
          if (message.context) resolveContext(message.context);
          else {
            currentContextRef.current = null;
            setContext(null);
            setContextForm(emptyContext());
            setJobFit(null);
            setResolution({ history: null, issues: [], preflight: null, draft: null });
            commitDraft(null);
          }
        }).catch(() => {});
      }
      if (message?.type === "AUTOFILL_ACTIVE_STATUS_CHANGED" && message.status) {
        if (document.activeElement?.tagName === "SELECT") return;
        setAutofillStatus((prev) => {
          const prevKey = prev ? `${prev.platform}|${prev.filledFields}|${prev.totalFields}|${prev.matchedFields}|${prev.fileFields}` : "";
          const next = message.status;
          const nextKey = `${next.platform}|${next.filledFields}|${next.totalFields}|${next.matchedFields}|${next.fileFields}`;
          return prevKey === nextKey && (prev?.fields?.length || 0) === (next.fields?.length || 0) ? prev : next;
        });
      }
    };
    const storageListener = (changes, areaName) => {
      if (areaName !== "local") return;
      if (Array.isArray(changes.hiddenResumeDraftIds?.newValue)) {
        setHiddenDraftIds(changes.hiddenResumeDraftIds.newValue);
      }
      const draftSync = changes[DRAFT_SYNC_KEY]?.newValue;
      if (draftSync && draftSync.source !== panelInstanceIdRef.current) {
        refreshSyncedDrafts().catch(() => {});
      }
      const selectedSync = changes[SELECTED_DRAFT_SYNC_KEY]?.newValue;
      const selectedDraftId = selectedSync?.draft_id || "";
      if (selectedDraftId && selectedSync.source !== panelInstanceIdRef.current && selectedDraftId !== selectedDraftIdRef.current) {
        contextResolveRef.current += 1;
        viewingCurrentRef.current = false;
        setViewingCurrent(false);
        setResolution({ history: null, issues: [], preflight: null, draft: null });
        setError("");
        loadDraft(selectedDraftId, true).catch(() => {});
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    chrome.storage.onChanged.addListener(storageListener);
    return () => {
      chrome.runtime.onMessage.removeListener(listener);
      chrome.storage.onChanged.removeListener(storageListener);
    };
  }, []);

  useEffect(() => {
    if (!identityId || !server) return;
    loadAutofillProfile(identityId);
    refreshAutofillStatus(identityId);
  }, [identityId]);

  useEffect(() => {
    if (!draft) {
      if (quickDraftId) {
        setQuickDraftId("");
        setQuickHydratedDraftId("");
        setQuickEdits({ title: "", summary: "", skills_text: "", experience: [] });
        quickEditsRef.current = { title: "", summary: "", skills_text: "", experience: [] };
        quickDirtyRef.current = false;
        setQuickDirty(false);
        setSaveState("");
      }
      return;
    }
    const serverValues = quickEditValuesFromDraft(draft);
    const contentAvailable = Boolean(serverValues.title || serverValues.summary || serverValues.skills_text || serverValues.experience.length);
    if (quickDraftId !== draft.id) {
      const nextValues = contentAvailable ? serverValues : { title: "", summary: "", skills_text: "", experience: [] };
      setQuickDraftId(draft.id);
      setQuickEdits(nextValues);
      quickEditsRef.current = nextValues;
      quickDirtyRef.current = false;
      setQuickDirty(false);
      setQuickHydratedDraftId(contentAvailable ? draft.id : "");
      setSaveState("");
      return;
    }
    if (contentAvailable && quickHydratedDraftId !== draft.id) {
      setQuickEdits(serverValues);
      quickEditsRef.current = serverValues;
      quickDirtyRef.current = false;
      setQuickDirty(false);
      setQuickHydratedDraftId(draft.id);
      setSaveState("");
    }
  }, [draft?.id, draft?.status, draft?.title_summary, draft?.preview, draft?.skills, quickDraftId, quickHydratedDraftId]);

  useEffect(() => {
    setResumeVersionView(defaultResumeVersionView(draft));
  }, [
    draft?.id,
    draft?.audit_status,
    draft?.active_resume_version,
    !!draft?.resume_versions?.original,
    !!draft?.resume_versions?.luna_reviewed,
    !!draft?.resume_versions?.manual,
  ]);

  useEffect(() => {
    assistantDraftRef.current = draft?.id || "";
    if (!draft?.id) {
      setAssistantDraftId("");
      setAssistantState(emptyAssistantState());
      setAssistantBusy("");
      return;
    }
    if (assistantDraftId === draft.id) return;
    setAssistantDraftId(draft.id);
    setAssistantState(emptyAssistantState());
    setAssistantBusy("");
    let cancelled = false;
    chrome.storage.local.get(assistantStorageKey(draft.id)).then((stored) => {
      const saved = stored[assistantStorageKey(draft.id)];
      if (!cancelled && saved && typeof saved === "object") setAssistantState({ ...emptyAssistantState(), ...saved, question: "" });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [draft?.id, assistantDraftId]);

  const hasActiveWork = useMemo(() => drafts.some((item) => ACTIVE_STATUSES.has(item.status)) || ACTIVE_STATUSES.has(draft?.status), [drafts, draft]);
  const [atsFilter, setAtsFilter] = useState("all");
  const [timeFilterHours, setTimeFilterHours] = useState(0);
  const visibleDrafts = useMemo(() => drafts.filter((item) => !hiddenDraftIds.includes(item.id)), [drafts, hiddenDraftIds]);
  const draftTimestampMs = (item) => {
    const raw = String(item?.pdf_generated_at || item?.created_at || item?.source_metadata?.extracted_at || "").trim();
    if (!raw) return 0;
    const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw.replace(" ", "T")}Z`;
    const ms = Date.parse(normalized);
    return Number.isFinite(ms) ? ms : 0;
  };
  const draftAgeLabel = (item) => {
    const ms = draftTimestampMs(item);
    if (!ms) return "";
    const mins = Math.max(0, Math.round((Date.now() - ms) / 60000));
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h`;
    return `${Math.floor(hrs / 24)}d`;
  };
  const timeFilteredDrafts = useMemo(() => {
    if (!timeFilterHours) return visibleDrafts;
    const cutoff = Date.now() - timeFilterHours * 3600000;
    return visibleDrafts.filter((item) => draftTimestampMs(item) >= cutoff);
  }, [visibleDrafts, timeFilterHours]);
  const timeCounts = useMemo(() => {
    const now = Date.now();
    const counts = {};
    for (const h of [2, 3, 6, 12, 24]) {
      const cutoff = now - h * 3600000;
      counts[h] = visibleDrafts.filter((item) => draftTimestampMs(item) >= cutoff).length;
    }
    return counts;
  }, [visibleDrafts]);
  const atsLabel = (ats) => (ats === "career_site" ? "Career Site" : ats === "untagged" ? "Other" : ats);
  const atsCounts = useMemo(() => {
    const counts = {};
    for (const item of timeFilteredDrafts) {
      const ats = String(item.source_metadata?.ats_platform || "untagged").trim().toLowerCase() || "untagged";
      counts[ats] = (counts[ats] || 0) + 1;
    }
    return counts;
  }, [timeFilteredDrafts]);
  const filteredDrafts = useMemo(
    () => (atsFilter === "all" ? timeFilteredDrafts : timeFilteredDrafts.filter((item) => (String(item.source_metadata?.ats_platform || "untagged").trim().toLowerCase() || "untagged") === atsFilter)),
    [timeFilteredDrafts, atsFilter],
  );
  useEffect(() => {
    if (atsFilter !== "all" && !atsCounts[atsFilter]) setAtsFilter("all");
  }, [atsFilter, atsCounts]);
  useEffect(() => {
    if (!hasActiveWork) return undefined;
    const timer = setInterval(async () => {
      await loadDrafts();
      if (draft?.id) await loadDraft(draft.id);
    }, 1600);
    return () => clearInterval(timer);
  }, [hasActiveWork, draft?.id]);

  async function persistQuickEdits() {
    if (quickSavePromiseRef.current) {
      await quickSavePromiseRef.current;
      if (!quickDirtyRef.current) return draftRef.current;
    }
    const activeDraft = draftRef.current;
    if (!activeDraft || !quickDirtyRef.current || !["ready", "pdf_ready"].includes(activeDraft.status) || activeDraft.locked) return activeDraft;
    const version = quickEditVersionRef.current;
    const edits = quickEditsRef.current;
    quickDirtyRef.current = false;
    setQuickDirty(false);
    setSaveState("Saving");
    const request = api(`/api/extension/drafts/${activeDraft.id}`, { method: "PATCH", body: { quick_edits: edits } })
      .then((data) => {
        commitDraft(data.draft);
        if (quickEditVersionRef.current === version) setSaveState("Saved");
        else {
          quickDirtyRef.current = true;
          setQuickDirty(true);
        }
        loadDrafts();
        broadcastDraftsChanged("quick-edits");
        return data.draft;
      })
      .catch((saveError) => {
        quickDirtyRef.current = true;
        // Keep the unsaved values, but do not retry an unchanged rejected payload forever.
        // A subsequent edit or an explicit PDF action will attempt the save again.
        setQuickDirty(quickEditVersionRef.current !== version);
        setSaveState(saveError.message);
        throw saveError;
      })
      .finally(() => { quickSavePromiseRef.current = null; });
    quickSavePromiseRef.current = request;
    return request;
  }

  useEffect(() => {
    if (!quickDirty || !draft || quickDraftId !== draft.id || quickHydratedDraftId !== draft.id || !["ready", "pdf_ready"].includes(draft.status) || draft.locked) return undefined;
    const timer = setTimeout(() => { persistQuickEdits().catch(() => {}); }, 700);
    return () => clearTimeout(timer);
  }, [quickDirty, quickEdits, quickDraftId, quickHydratedDraftId, draft?.id, draft?.status]);

  const profileHistory = draft?.experience_history_snapshot || server?.experience_history || [];
  const visibleExperienceKeys = defaultExperienceKeys(profileHistory, resumeMode);
  const visibleExperiences = profileHistory.filter((item) => visibleExperienceKeys.includes(item.key));
  const preflight = viewingCurrent ? resolution.preflight : null;
  const preflightBlocked = Boolean(preflight?.blocked);
  const contextComplete = contextForm.company_name.trim() && contextForm.role_title.trim() && contextForm.job_description.trim().length >= 120;
  const draftSearches = useMemo(() => searchesForDraft(draft), [draft?.company_name, draft?.role_title, draft?.analysis]);
  const selectedResumeVersion = resumeVersionView === "original"
    ? originalResumeVersion(draft)
    : reviewedResumeVersion(draft);
  const selectedResumePreview = selectedResumeVersion?.resume_snapshot || draft?.preview || null;

  function selectResumeVersion(nextVersion) {
    setResumeVersionView(nextVersion);
    if (nextVersion === "luna_reviewed" && draftRef.current?.id && !quickDirtyRef.current) {
      loadDraft(draftRef.current.id);
    }
  }

  function updateExperienceEdit(key, field, value) {
    updateQuickEdits((current) => ({
      ...current,
      experience: (current.experience || []).map((item) => item.key === key ? { ...item, [field]: value } : item),
    }));
  }

  function updateQuickEdits(nextValue) {
    setQuickEdits((current) => {
      const next = typeof nextValue === "function" ? nextValue(current) : nextValue;
      quickEditsRef.current = next;
      quickEditVersionRef.current += 1;
      quickDirtyRef.current = true;
      return next;
    });
    setQuickDirty(true);
  }

  function updateContextField(field, value) {
    setContextForm((current) => ({ ...current, [field]: value }));
    setJobFit(null);
  }

  async function checkJobFit(forceRefresh = false) {
    setBusy("job-fit");
    setError("");
    try {
      const data = await api("/api/job-fit/check", {
        method: "POST",
        body: { context: contextForm, resume_mode: resumeMode, force_refresh: forceRefresh },
      });
      setJobFit(data.job_fit);
    } catch (actionError) {
      setJobFit(null);
      setError(actionError.message);
    } finally {
      setBusy("");
    }
  }

  async function generateResume(forceUnsuitable = false, modeOverride = null, confirmProfileSwitch = false) {
    let forceOverride = forceUnsuitable === true;
    let activeResumeMode = modeOverride || resumeMode;
    let profileConfirmed = confirmProfileSwitch === true;
    if (!forceOverride && jobFit && jobFit.suitable === false) {
      const reason = (Array.isArray(jobFit.reasons) && jobFit.reasons.length ? jobFit.reasons.join(" ") : jobFit.message) || "Outside supported roles.";
      if (!window.confirm(`This role does not fit for us (${reason}). Are you sure you want to apply?`)) return;
      forceOverride = true;
    }
    if (!profileConfirmed && jobFit && jobFit.suitable && (jobFit.recommended_resume_mode === "internship" || jobFit.recommended_resume_mode === "coop") && activeResumeMode !== jobFit.recommended_resume_mode) {
      const modeLabel = jobFit.recommended_resume_mode_label || jobFit.recommended_resume_mode;
      if (!window.confirm(`This looks like a ${modeLabel} role that fits the ${modeLabel} profile. Do you want to switch to ${modeLabel} and continue?`)) return;
      activeResumeMode = jobFit.recommended_resume_mode;
      profileConfirmed = true;
      setResumeMode(activeResumeMode);
    }
    const generationIdentity = sourceIdentity(contextForm);
    generatingContextRef.current = generationIdentity;
    contextResolveRef.current += 1;
    setBusy("generate");
    setError("");
    try {
      let contextToSend = contextForm;
      if (contextForm.source === "hiringcafe" && !contextForm.source_metadata?.ats_platform) {
        const atsInfo = await send({ type: "RESOLVE_HIRINGCAFE_ATS" }).catch((e) => ({ error: e?.message || "send_failed" }));
        console.log("[HiringCafe ATS panel]", atsInfo);
        contextToSend = {
          ...contextForm,
          source_metadata: {
            ...(contextForm.source_metadata || {}),
            apply_url: atsInfo?.applyUrl || contextForm.source_metadata?.apply_url || "",
            ats_platform: atsInfo?.atsPlatform || contextForm.source_metadata?.ats_platform || "",
            ats_debug: atsInfo?.debug || atsInfo?.error || (atsInfo ? "empty_response" : "no_sw_response"),
          },
        };
      }
      const data = await api("/api/extension/drafts", { method: "POST", body: { context: contextToSend, identity_id: identityId, resume_mode: activeResumeMode, enabled_experience_keys: enabledKeys, force_unsuitable: forceOverride, confirm_profile_switch: profileConfirmed } });
      if (viewingCurrentRef.current && sourceIdentity(currentContextRef.current || contextForm) === generationIdentity) {
        draftLoadRef.current += 1;
        commitDraft(data.draft);
        setResolution((current) => ({ ...current, history: data.history, preflight: data.preflight || null, draft: data.draft }));
      }
      setServer((current) => current ? { ...current, queue_paused: data.queue_paused } : current);
      await loadDrafts();
      broadcastDraftsChanged("generated");
      if (data.draft?.id) broadcastSelectedDraft(data.draft.id);
    } catch (actionError) {
      if (actionError.data?.job_fit_blocked) {
        const fit = actionError.data.job_fit || null;
        setJobFit(fit);
        const reason = (Array.isArray(fit?.reasons) && fit.reasons.length ? fit.reasons.join(" ") : fit?.message) || "Outside supported roles.";
        if (window.confirm(`This role does not fit for us (${reason}). Are you sure you want to apply?`)) {
          return generateResume(true, activeResumeMode, profileConfirmed);
        }
        return;
      }
      if (actionError.data?.profile_switch_required) {
        const fit = actionError.data.job_fit || null;
        const nextMode = actionError.data.recommended_resume_mode;
        const modeLabel = actionError.data.recommended_resume_mode_label || nextMode;
        setJobFit(fit);
        if (window.confirm(`This looks like a ${modeLabel} role that fits the ${modeLabel} profile. Do you want to switch to ${modeLabel} and continue?`)) {
          setResumeMode(nextMode);
          return generateResume(forceOverride, nextMode, true);
        }
        return;
      }
      if (actionError.data?.preflight) {
        setResolution((current) => ({ ...current, preflight: actionError.data.preflight }));
      }
      setError(actionError.message);
    } finally {
      if (generatingContextRef.current === generationIdentity) generatingContextRef.current = "";
      setBusy("");
    }
  }

  async function saveServerResume(download = false) {
    const storageToken = resumeStorageKey.trim();
    if (!storageToken) { setError("Enter your resume storage access key first."); return; }
    const actionDraftId = draft.id;
    setBusy("save-resume");
    setError("");
    try {
      const result = await api(`/api/extension/drafts/${draft.id}/save-resume`, {
        method: "POST", storageToken, body: { revision: draft.resume_revision, download },
      });
      if (download && result.download_url) {
        const target = new URL(result.download_url);
        if (target.protocol !== "https:" || !target.hostname.endsWith(".r2.cloudflarestorage.com")) throw new Error("Invalid download destination");
        window.open(target.href, "_blank", "noopener,noreferrer");
      } else if (download) {
        const bytes = Uint8Array.from(atob(result.pdf), (c) => c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
        const link = document.createElement("a");
        link.href = url; link.download = "saved-resume.pdf"; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      } else {
        setSavedResumeNotice(`Saved revision ${draft.resume_revision} for ${draft.company_name || "this role"}.`);
      }
    } catch (error) {
      setError(error.message, actionDraftId);
    } finally {
      setBusy("");
    }
  }

  async function runDraftAction(action, body = {}) {
    if (!draft) return;
    const actionDraftId = draft.id;
    setBusy(action);
    setError("");
    try {
      const data = await api(`/api/extension/drafts/${actionDraftId}/${action}`, { method: "POST", body });
      if (selectedDraftIdRef.current === actionDraftId) commitDraft(data.draft);
      if (typeof data.queue_paused === "boolean") setServer((current) => current ? { ...current, queue_paused: data.queue_paused } : current);
      await loadDrafts();
      broadcastDraftsChanged(action);
    } catch (actionError) {
      setError(actionError.message, actionDraftId);
    } finally {
      setBusy("");
    }
  }

  async function retryAudit() {
    const initialDraft = draftRef.current;
    if (!initialDraft?.id) return;
    const draftId = initialDraft.id;
    let requestStarted = false;
    setBusy("audit-retry");
    setError("");
    try {
      await persistQuickEdits();
      const activeDraft = draftRef.current;
      if (!activeDraft || activeDraft.id !== draftId) throw new Error("The selected resume changed. Try the review action again.");
      requestStarted = true;
      const data = await api(`/api/extension/drafts/${encodeURIComponent(draftId)}/audit`, { method: "POST", body: {} });
      commitDraft(data.draft);
      rehydrateQuickEdits(data.draft);
      await loadDrafts();
      broadcastDraftsChanged("audit");
    } catch (actionError) {
      if (requestStarted) await loadDraft(draftId);
      setError(actionError.message, draftId);
    } finally {
      setBusy("");
    }
  }

  async function regenerateDraft() {
    const activeDraft = draftRef.current;
    if (!activeDraft?.resume_content || !canRegenerateDraft(activeDraft, busy)) return;
    const draftId = activeDraft.id;
    if (!window.confirm("Discard this resume and regenerate it from the current job details?")) return;
    let requestStarted = false;
    setBusy("regenerate");
    setError("");
    try {
      if (quickSavePromiseRef.current) await quickSavePromiseRef.current;
      quickDirtyRef.current = false;
      setQuickDirty(false);
      requestStarted = true;
      const data = await api(`/api/extension/drafts/${encodeURIComponent(draftId)}/regenerate`, {
        method: "POST",
        body: { context: contextForm, resume_mode: resumeMode },
      });
      commitDraft(data.draft);
      setQuickHydratedDraftId("");
      setQuickEdits({ title: "", summary: "", skills_text: "", experience: [] });
      quickEditsRef.current = { title: "", summary: "", skills_text: "", experience: [] };
      setSaveState("");
      setResumeVersionView("luna_reviewed");
      setTab("preview");
      await loadDrafts();
      broadcastDraftsChanged("regenerated");
    } catch (actionError) {
      if (requestStarted) await loadDraft(draftId);
      setError(actionError.message, draftId);
    } finally {
      setBusy("");
    }
  }

  async function generateDraftPdf() {
    if (!draftRef.current) return;
    const draftId = draftRef.current.id;
    setTab("pdf");
    setBusy("pdf");
    setError("");
    try {
      await persistQuickEdits();
      const activeDraft = draftRef.current;
      if (!activeDraft || activeDraft.status !== "ready") throw new Error("Wait for the latest resume edits to finish saving.");
      if (auditReviewUnresolved(activeDraft)) throw new Error("Resolve the resume quality review before creating a PDF.");
      const data = await api(`/api/extension/drafts/${activeDraft.id}/pdf`, { method: "POST", body: {} });
      if (selectedDraftIdRef.current === draftId) commitDraft(data.draft);
      await loadDrafts();
      broadcastDraftsChanged("pdf");
    } catch (actionError) {
      setError(actionError.message, draftId);
    } finally {
      setBusy("");
    }
  }

  async function toggleExperience(key) {
    if (!visibleExperienceKeys.includes(key)) return;
    const next = enabledKeys.includes(key) ? enabledKeys.filter((item) => item !== key) : [...enabledKeys, key];
    if (!next.length) return;
    const sanitizedNext = visibleExperienceKeys.filter((item) => next.includes(item));
    setEnabledKeys(sanitizedNext);
    if (!draft || draft.locked || ACTIVE_STATUSES.has(draft.status)) return;
    try {
      const data = await api(`/api/extension/drafts/${draft.id}`, { method: "PATCH", body: { enabled_experience_keys: sanitizedNext } });
      commitDraft(data.draft);
      loadDrafts();
      broadcastDraftsChanged("experience");
    } catch (toggleError) {
      setEnabledKeys(draft.enabled_experience_keys || []);
      setError(toggleError.message);
    }
  }

  async function changeIdentity(nextIdentity) {
    setIdentityId(nextIdentity);
    if (!draft || draft.locked || ACTIVE_STATUSES.has(draft.status)) return;
    try {
      const data = await api(`/api/extension/drafts/${draft.id}`, { method: "PATCH", body: { identity_id: nextIdentity } });
      commitDraft(data.draft);
      loadDrafts();
      broadcastDraftsChanged("identity");
    } catch (identityError) {
      setError(identityError.message);
    }
  }

  async function changeResumeMode(nextModeValue) {
    const nextMode = normalizeResumeMode(nextModeValue);
    setJobFit(null);
    setResumeMode(nextMode);
    const nextEnabledKeys = defaultExperienceKeys(profileHistory, nextMode);
    setEnabledKeys(nextEnabledKeys);
    if (!draft || draft.locked || ACTIVE_STATUSES.has(draft.status)) return;
    try {
      const data = await api(`/api/extension/drafts/${draft.id}`, { method: "PATCH", body: { resume_mode: nextMode, enabled_experience_keys: nextEnabledKeys } });
      commitDraft(data.draft);
      loadDrafts();
      broadcastDraftsChanged("resume-mode");
    } catch (modeError) {
      setResumeMode(normalizeResumeMode(draft.resume_mode));
      setError(modeError.message);
    }
  }

  async function markApplied(event) {
    event.preventDefault();
    await runDraftAction("mark-applied", applyForm);
    setShowApply(false);
  }

  async function persistAssistant(draftId, nextState) {
    await chrome.storage.local.set({ [assistantStorageKey(draftId)]: { ...nextState, question: "" } });
    if (assistantDraftRef.current === draftId) setAssistantState(nextState);
  }

  async function generateReachout() {
    if (!draft?.id) return;
    const draftId = draft.id;
    const currentAssistant = assistantState;
    setAssistantBusy("reachout");
    setError("");
    try {
      const data = await api(`/api/extension/drafts/${draftId}/reachout`, {
        method: "POST",
        body: { recipient_name: currentAssistant.recipient_name },
      });
      await persistAssistant(draftId, { ...currentAssistant, reachout: data.reachout?.message || "" });
    } catch (actionError) {
      setError(actionError.message);
    } finally {
      setAssistantBusy("");
    }
  }

  async function generateFollowup() {
    const question = assistantState.question.trim();
    if (!draft?.id || !question) return;
    const draftId = draft.id;
    const currentAssistant = assistantState;
    setAssistantBusy("followup");
    setError("");
    try {
      const data = await api(`/api/extension/drafts/${draftId}/followup`, {
        method: "POST",
        body: { question },
      });
      const answer = data.followup?.answer || "";
      await persistAssistant(draftId, {
        ...currentAssistant,
        question: "",
        followups: [...(currentAssistant.followups || []), { question, answer, created_at: new Date().toISOString() }],
      });
    } catch (actionError) {
      setError(actionError.message);
    } finally {
      setAssistantBusy("");
    }
  }

  async function copyText(value) {
    if (!value) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard API unavailable");
      await navigator.clipboard.writeText(value);
      return true;
    } catch (_) {
      const textarea = document.createElement("textarea");
      textarea.value = value;
      textarea.setAttribute("readonly", "");
      Object.assign(textarea.style, { position: "fixed", left: "-9999px", top: "0", opacity: "0" });
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const copied = document.execCommand("copy");
      textarea.remove();
      if (!copied) throw new Error("Clipboard access was blocked by the browser.");
      return true;
    }
  }

  async function copyAutofillAnswer(value) {
    try {
      await copyText(value);
      setAutofillMessage({ type: "success", text: "Answer copied to clipboard." });
    } catch (copyError) {
      setAutofillMessage({ type: "error", text: copyError.message });
    }
  }

  async function copyResumeContent() {
    setResumeCopyState("copying");
    setError("");
    try {
      const savedDraft = await persistQuickEdits();
      const content = String(savedDraft?.resume_content || draftRef.current?.resume_content || "").trim();
      if (!content) throw new Error("Generated resume content is unavailable.");
      await copyText(content);
      setResumeCopyState("copied");
      window.setTimeout(() => setResumeCopyState(""), 1600);
    } catch (copyError) {
      setResumeCopyState("");
      setError(copyError.message);
    }
  }

  async function selectDraft(item) {
    contextResolveRef.current += 1;
    setJobFit(null);
    setError("");
    viewingCurrentRef.current = false;
    setViewingCurrent(false);
    setTab(item.status === "pdf_ready" ? "pdf" : "preview");
    setResolution({ history: null, issues: [], draft: item });
    const loaded = await loadDraft(item.id, true);
    if (loaded) {
      broadcastSelectedDraft(item.id);
      setContextForm({
        source: loaded.source || "linkedin",
        external_job_id: loaded.external_job_id || "",
        url: loaded.canonical_url || "",
        company_name: loaded.company_name || "",
        role_title: loaded.role_title || "",
        location: loaded.location || "",
        job_description: loaded.job_description || "",
        source_metadata: loaded.source_metadata || {},
      });
      setApplyForm((current) => ({ ...current, source: sourceLabel(loaded) }));
    }
  }

  async function openSourceJob(item) {
    const result = await send({ type: "OPEN_SOURCE_JOB", url: item.canonical_url, source: item.source });
    if (!result?.success) setError(result?.error || "This draft does not have a supported job link.");
  }

  async function openLinkedInSearch(url) {
    const result = await send({ type: "OPEN_LINKEDIN_SEARCH", url });
    if (!result?.success) setError(result?.error || "Could not open the LinkedIn search.");
  }

  async function openDiscoverySearch(url) {
    const result = await send({ type: "OPEN_DISCOVERY_SEARCH", url });
    if (!result?.success) setError(result?.error || "Could not open the discovery search.");
  }

  async function openLinkedInJobSearch(url) {
    const result = await send({ type: "OPEN_LINKEDIN_JOB_SEARCH", url });
    if (!result?.success) setError(result?.error || "Could not open the LinkedIn job search.");
  }

  async function openJobSearchResource(url) {
    const result = await send({ type: "OPEN_JOB_SEARCH_RESOURCE", url });
    if (!result?.success) setError(result?.error || "Could not open the job-search resource.");
  }

  function hideRecentDraft(draftId) {
    setHiddenDraftIds((current) => {
      const next = [...new Set([...current, draftId])];
      chrome.storage.local.set({ hiddenResumeDraftIds: next }).catch(() => {});
      broadcastDraftsChanged("hidden");
      return next;
    });
  }

  if (!server) {
    return (
      <main className="panel-shell centered">
        <div className="brand-row"><span className="brand-mark" />Resume Generator</div>
        <h1>Start the local resume app</h1>
        <p>The extension could not reach <code>{serverUrl}</code>.</p>
        <pre>./run_local.sh</pre>
        {error ? <div className="error-band">{error}</div> : null}
        <div className="button-row"><button className="primary" onClick={loadServer}>Retry</button><button onClick={() => chrome.runtime.openOptionsPage()}>Connection</button></div>
      </main>
    );
  }

  if (server.onboarding_required) {
    return (
      <main className="panel-shell centered">
        <div className="brand-row"><span className="brand-mark" />Resume Generator</div>
        <h1>Complete your profile</h1>
        <p>Add your contact details and at least one complete experience before generating resumes.</p>
        <button className="primary" onClick={() => send({ type: "OPEN_APP" })}>Open Profile Setup</button>
      </main>
    );
  }

  const visibleError = error && (!errorDraftId || errorDraftId === draft?.id)
    ? error
    : "";

  return (
    <main className="panel-shell">
      <header className="panel-header" style={{ paddingRight: "80px" }}>
        <div className="brand-row"><span className="brand-mark" />Resume Generator</div>
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <button
            type="button"
            className="secondary"
            title={`Switch drawer to ${panelSide === "left" ? "right" : "left"} side`}
            onClick={togglePanelSide}
            style={{ padding: "2px 7px", fontSize: "11px" }}
          >
            Dock: {panelSide === "left" ? "Left" : "Right"}
          </button>
          <div className={`server-state ${server.queue_paused ? "paused" : ""}`}>{server.queue_paused ? "Queue paused" : "Local"}</div>
        </div>
      </header>

      <nav className="workspace-tabs" aria-label="Extension workspace">
        <button className={workspace === "resume" ? "active" : ""} onClick={() => setWorkspace("resume")}>Resume</button>
        <button className={workspace === "job-search" ? "active" : ""} onClick={() => setWorkspace("job-search")}>Job Search</button>
        <button className={workspace === "autofill" ? "active" : ""} onClick={() => { setWorkspace("autofill"); refreshAutofillStatus(identityId, false, true); }}>Autofill{autofillStatus?.supported && autofillStatus.totalFields ? ` ${autofillStatus.filledFields}/${autofillStatus.totalFields}` : ""}</button>
        {workspace === "resume" ? <button className="workspace-refresh" disabled={busy === "refresh-context"} onClick={refreshResumeContext}>{busy === "refresh-context" ? "Reading..." : "Refresh"}</button> : null}
      </nav>

      {workspace === "autofill" ? (
        <AutofillWorkspace
          status={autofillStatus}
          profile={autofillProfile}
          application={applicationEdits}
          fullName={autofillFullName}
          identities={server.identities}
          identityId={identityId}
          drafts={drafts}
          selectedDraftId={autofillDraftId}
          busy={autofillBusy}
          message={autofillMessage}
          saveState={autofillSaveState}
          answers={autofillAnswers}
          answerBusy={autofillAnswerBusy}
          overwritePrompt={autofillOverwritePrompt}
          onDismissOverwritePrompt={() => setAutofillOverwritePrompt(false)}
          onFillSingle={fillSingleField}
          onFillWorkdayExperience={fillWorkdayExperienceFromJson}
          onFillWorkdayEducation={fillWorkdayEducationFromJson}
          onFillWorkdayAuth={fillWorkdayAuth}
          workdayPassword={workdayPassword}
          onWorkdayPassword={updateWorkdayPassword}
          onIdentity={setIdentityId}
          onRefresh={() => refreshAutofillStatus(identityId, false, true)}
          onFill={(overwrite) => fillActiveApplication(overwrite)}
          onAttach={attachResumeToApplication}
          onSelectDraft={setAutofillDraftId}
          onAskQuestion={answerApplicationQuestion}
          onCopyAnswer={copyAutofillAnswer}
          onApplication={updateApplicationField}
          onFullName={(value) => { setAutofillFullName(value); setAutofillSaveState("Unsaved"); }}
          onSave={saveAutofillProfile}
          onImport={importAutofillProfile}
          onExport={exportAutofillProfile}
          onReset={resetAutofillProfile}
        />
      ) : workspace === "job-search" ? (
        <JobSearchWorkspace
          onLinkedInJobSearch={openLinkedInJobSearch}
          onDiscoverySearch={openDiscoverySearch}
          onResourceOpen={openJobSearchResource}
          linkedInTimeRange={linkedInTimeRange}
          onLinkedInTimeRange={setLinkedInTimeRange}
        />
      ) : (
        <>

      {visibleDrafts.length ? (
        <>
          <div className="draft-ats-filters" role="group" aria-label="Filter drafts by time generated">
            <button type="button" className={timeFilterHours === 0 ? "active" : ""} onClick={() => setTimeFilterHours(0)}>All time ({visibleDrafts.length})</button>
            {[2, 3, 6, 12, 24].map((h) => (
              <button type="button" key={h} className={timeFilterHours === h ? "active" : ""} onClick={() => setTimeFilterHours(h)}>
                {h}h ({timeCounts[h] || 0})
              </button>
            ))}
          </div>
          <div className="draft-ats-filters" role="group" aria-label="Filter drafts by ATS platform">
            <button type="button" className={atsFilter === "all" ? "active" : ""} onClick={() => setAtsFilter("all")}>All ({timeFilteredDrafts.length})</button>
            {Object.entries(atsCounts).map(([ats, count]) => (
              <button type="button" key={ats} className={atsFilter === ats ? "active" : ""} onClick={() => setAtsFilter(ats)}>
                {atsLabel(ats)} ({count})
              </button>
            ))}
          </div>
          <nav className="draft-tray" aria-label="Recent resume drafts">
            {filteredDrafts.map((item) => {
              const rawAts = String(item.source_metadata?.ats_platform || "").trim().toLowerCase();
              const ats = rawAts ? atsLabel(rawAts) : "";
              const age = draftAgeLabel(item);
              return (
                <div className={`draft-tray-item ${draft?.id === item.id && !viewingCurrent ? "active" : ""}`} key={item.id}>
                  <button className="draft-select" onClick={() => selectDraft(item)}>
                    <span>{item.company_name}</span>
                    <small>{ats ? `${ats} · ` : ""}{STATUS_LABELS[item.status] || item.status}{age ? ` · ${age}` : ""}</small>
                  </button>
                  <div className="draft-tray-actions">
                    {item.canonical_url ? (
                      <button className="draft-job-link" title={`Open ${item.role_title || "job"} on ${sourceLabel(item)} in a new tab`} onClick={() => openSourceJob(item)}>{sourceLabel(item)}</button>
                    ) : <span />}
                    <button className="draft-hide" title={`Remove ${item.company_name} from recent drafts`} aria-label={`Remove ${item.company_name} from recent drafts`} onClick={() => hideRecentDraft(item.id)}>X</button>
                  </div>
                </div>
              );
            })}
          </nav>
        </>
      ) : null}

      {!viewingCurrent && context ? <button className="current-job-link" onClick={() => resolveContext(context)}>Back to current {sourceLabel(context)} job</button> : null}
      {visibleError ? <div className="error-band">{visibleError}</div> : null}

      {viewingCurrent && !context ? (
        <div className="blank-state"><h2>{visibleDrafts.length ? "Select a recent draft" : "No supported job selected"}</h2><p>{visibleDrafts.length ? "Choose a draft above to review progress or answer follow-up questions. This page is not being read." : "Open a job detail page to capture its full description. Supported job boards and career sites with job metadata are read automatically."}</p><button onClick={() => send({ type: "GET_ACTIVE_CONTEXT" }).then((result) => result?.context && resolveContext(result.context))}>Check job page again</button></div>
      ) : null}

      {(context || draft) ? (
        <>
          <section className="job-band">
            <label>Company<input value={contextForm.company_name} disabled={!viewingCurrent || !!draft?.locked} onChange={(event) => updateContextField("company_name", event.target.value)} /></label>
            <label>Role<input value={contextForm.role_title} disabled={!viewingCurrent || !!draft?.locked} onChange={(event) => updateContextField("role_title", event.target.value)} /></label>
            <div className="job-meta">{contextForm.location || "Location not provided"}</div>
            <JobDates metadata={(viewingCurrent ? contextForm.source_metadata : draft?.source_metadata) || {}} />
            {viewingCurrent ? (() => {
              const jdPreview = compactJdPreview(contextForm.job_description);
              return (
                <details>
                  <summary>
                    Review extracted job description
                    {jdPreview.removed.length ? ` (${contextForm.job_description.trim().length} → ${jdPreview.compacted.length} chars, -${jdPreview.removed.length} boilerplate lines)` : ""}
                  </summary>
                  {jdPreview.removed.length ? (
                    <div className="action-bar" style={{ marginTop: 6, marginBottom: 6 }}>
                      <button type="button" className={jdViewMode === "cleaned" ? "primary" : ""} onClick={() => setJdViewMode("cleaned")}>Cleaned JD (sent to AI)</button>
                      <button type="button" className={jdViewMode === "full" ? "primary" : ""} onClick={() => setJdViewMode("full")}>Full Extracted JD (edit)</button>
                      <button type="button" className={jdViewMode === "removed" ? "primary" : ""} onClick={() => setJdViewMode("removed")}>Stripped ({jdPreview.removed.length})</button>
                    </div>
                  ) : null}
                  {jdViewMode === "removed" && jdPreview.removed.length ? (
                    <textarea readOnly value={jdPreview.removed.join("\n\n")} />
                  ) : jdViewMode === "cleaned" && jdPreview.removed.length ? (
                    <textarea readOnly value={jdPreview.compacted} />
                  ) : (
                    <textarea value={contextForm.job_description} onChange={(event) => updateContextField("job_description", event.target.value)} />
                  )}
                </details>
              );
            })() : null}
          </section>

          <History history={resolution.history} />


          {!draft ? (
            <section className="setup-band">
              <div className="field-row">
                <label>Contact identity<select value={identityId} onChange={(event) => setIdentityId(event.target.value)}>{(server.identities || []).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
                <label>Resume mode<select value={resumeMode} onChange={(event) => changeResumeMode(event.target.value)}>{RESUME_MODES.map((mode) => <option key={mode.value} value={mode.value}>{mode.label}</option>)}</select></label>
              </div>
              <div className="experience-pills">{visibleExperiences.map((item) => <button key={item.key} className={enabledKeys.includes(item.key) ? "active" : ""} onClick={() => toggleExperience(item.key)}>{item.company}</button>)}</div>
              {preflightBlocked ? (
                <div className="preflight-block">
                  <strong>Blocked before AI</strong>
                  <p>{preflight.message}</p>
                  {(preflight.matches || []).slice(0, 3).map((item, index) => <small key={`${item.code}-${index}`}>{item.label}: {item.match}</small>)}
                </div>
              ) : null}
              <CptStatus cpt={preflight?.cpt} />
              <JobFitStatus jobFit={jobFit} />
              <button className="wide fit-check-button" disabled={!contextComplete || Boolean(busy) || !server.ai_ready} onClick={() => checkJobFit(Boolean(jobFit))}>{busy === "job-fit" ? "Checking fit..." : jobFit ? "Check Fit Again" : "Check Job Fit"}</button>
              <button className="primary wide" disabled={!contextComplete || preflightBlocked || Boolean(busy) || !server.ai_ready} onClick={generateResume}>{busy === "generate" ? "Starting..." : "Generate Resume"}</button>
              {!server.ai_ready ? <small className="field-error">{server.ai_message}</small> : null}
            </section>
          ) : null}

          {draft ? (
            <section className="draft-workspace">
              <div className="draft-status-row"><strong>{STATUS_LABELS[draft.status] || draft.status}</strong><span>{draft.stage?.replaceAll("_", " ")}</span></div>
              <JobFitStatus jobFit={draft.source_metadata?.job_fit || draft.analysis?.job_fit} />
              {draft.source_changed && viewingCurrent ? <div className="warning-band">{sourceLabel(draft)} changed this job description. Your current resume was preserved.<button disabled={!canRegenerateDraft(draft, busy)} onClick={() => window.confirm("Replace this draft using the latest job description?") && runDraftAction("regenerate", { context: contextForm, resume_mode: resumeMode })}>Regenerate</button></div> : null}
              {draft.status === "duplicate_review" ? (
                <div className="decision-band"><strong>Previous applications found</strong><p>Generation has not called the AI yet. Choose whether to continue.</p><div className="button-row"><button className="primary" onClick={() => runDraftAction("duplicate-decision", { decision: "continue" })}>Continue</button><button onClick={() => runDraftAction("duplicate-decision", { decision: "skip" })}>Skip</button></div></div>
              ) : null}
              {draft.status === "failed" ? <div className="error-band"><strong>{draft.error_stage}</strong><p>{draft.error_message}</p><button onClick={() => runDraftAction("retry")}>Retry from checkpoint</button></div> : null}
              {ACTIVE_STATUSES.has(draft.status) ? <><div className="progress-line"><span /></div><small role="status">{GENERATION_STAGE_LABELS[draft.stage] || STATUS_LABELS[draft.status]}</small></> : null}

              <div className="draft-settings">
                <select value={identityId} disabled={draft.locked || ACTIVE_STATUSES.has(draft.status)} onChange={(event) => changeIdentity(event.target.value)}>{(server.identities || []).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
                <select value={resumeMode} disabled={draft.locked || ACTIVE_STATUSES.has(draft.status)} onChange={(event) => changeResumeMode(event.target.value)}>{RESUME_MODES.map((mode) => <option key={mode.value} value={mode.value}>{mode.label}</option>)}</select>
                <div className="experience-pills">{visibleExperiences.map((item) => <button key={item.key} disabled={draft.locked || ACTIVE_STATUSES.has(draft.status)} className={enabledKeys.includes(item.key) ? "active" : ""} onClick={() => toggleExperience(item.key)}>{item.company}</button>)}</div>
              </div>

              {draft.resume_content ? (
                <>
                  <div className="view-tabs"><button className={tab === "preview" ? "active" : ""} onClick={() => setTab("preview")}>Resume</button><button className={tab === "pdf" ? "active" : ""} onClick={() => setTab("pdf")}>PDF</button><button className={tab === "messages" ? "active" : ""} onClick={() => setTab("messages")}>Messages</button><button className={tab === "search" ? "active" : ""} onClick={() => setTab("search")}>Search</button></div>
                  <QualityReviewBand
                    draft={draft}
                    busy={busy}
                    onRetry={retryAudit}
                    onOpenEditor={() => send({ type: "OPEN_EDITOR", draftId: draft.id, review: true })}
                  />
                  {tab === "preview" ? (
                    <>
                      <ResumeVersionSelector draft={draft} value={resumeVersionView} onChange={selectResumeVersion} />
                      {resumeVersionView === "original" ? <div className="resume-version-note">Original generated resume · read only</div> : null}
                      {resumeVersionView === "luna_reviewed" && auditReviewGroups(draft).length ? <div className="resume-version-note">Luna applied {auditReviewGroups(draft).length} reviewed change{auditReviewGroups(draft).length === 1 ? "" : "s"} to this version.</div> : null}
                      {resumeVersionView === "changes" ? <ReviewChanges draft={draft} /> : null}
                      {resumeVersionView === "luna_reviewed" && ["ready", "pdf_ready"].includes(draft.status) && !draft.locked ? (
                        <details className="quick-editor"><summary>Edit resume content <span>{saveState}</span></summary><label>Resume title<input value={quickEdits.title} onChange={(event) => updateQuickEdits({ ...quickEditsRef.current, title: event.target.value })} /></label><label>Summary<textarea value={quickEdits.summary} onChange={(event) => updateQuickEdits({ ...quickEditsRef.current, summary: event.target.value })} /></label><label>Technical skills<textarea className="skills-editor" value={quickEdits.skills_text} onChange={(event) => updateQuickEdits({ ...quickEditsRef.current, skills_text: event.target.value })} /></label><div className="experience-editor"><h4>Work experience</h4>{(quickEdits.experience || []).map((item) => <details className="experience-editor-row" key={item.key}><summary>{item.company || "Work experience"}<span>{item.title}</span></summary><div className="experience-metadata-grid"><label>Company<input value={item.company} onChange={(event) => updateExperienceEdit(item.key, "company", event.target.value)} /></label><label>Location<input value={item.location} onChange={(event) => updateExperienceEdit(item.key, "location", event.target.value)} /></label></div><label>Dates<input value={item.dates} onChange={(event) => updateExperienceEdit(item.key, "dates", event.target.value)} /></label><label>Role title<input value={item.title} onChange={(event) => updateExperienceEdit(item.key, "title", event.target.value)} /></label><label>Bullets, one per line<textarea className="experience-bullets-editor" value={item.bullets_text} onChange={(event) => updateExperienceEdit(item.key, "bullets_text", event.target.value)} /></label></details>)}</div></details>
                      ) : null}
                      {resumeVersionView !== "changes" ? <Preview preview={selectedResumePreview} /> : null}
                    </>
                  ) : tab === "pdf" ? (
                    <div className="pdf-view">{draft.status === "pdf_ready" && !draft.pdf_stale ? <iframe title="Generated resume PDF" src={`${serverUrl}/api/download?path=${encodeURIComponent(draft.pdf_path)}&preview=true`} /> : <div className="blank-state">{draft.status === "pdf_generating" ? "Generating PDF..." : "Generate the latest PDF to preview it here."}</div>}</div>
                  ) : tab === "messages" ? (
                    <div className="message-tools">
                      <section className="message-tool">
                        <div className="message-tool-heading"><div><strong>LinkedIn reachout</strong><small>Uses this draft's final edited resume and job description.</small></div>{assistantState.reachout ? <button onClick={() => copyText(assistantState.reachout)}>Copy</button> : null}</div>
                        <label>Recipient name, optional<input value={assistantState.recipient_name} onChange={(event) => setAssistantState({ ...assistantState, recipient_name: event.target.value })} placeholder="Alex" /></label>
                        <button className="primary" disabled={assistantBusy !== "" || !draft.resume_content} onClick={generateReachout}>{assistantBusy === "reachout" ? "Writing..." : assistantState.reachout ? "Rewrite Reachout" : "Generate Reachout"}</button>
                        {assistantState.reachout ? <div className="generated-message">{assistantState.reachout}</div> : null}
                      </section>

                      <section className="message-tool">
                        <div className="message-tool-heading"><div><strong>Application follow-up</strong><small>Uses the latest generated PDF, including your edits.</small></div></div>
                        <label>Question<textarea value={assistantState.question} onChange={(event) => setAssistantState({ ...assistantState, question: event.target.value })} placeholder="Why are you interested in this role?" /></label>
                        <button className="primary" disabled={assistantBusy !== "" || !assistantState.question.trim() || !draftPdfIsCurrent(draft)} onClick={generateFollowup}>{assistantBusy === "followup" ? "Writing..." : "Answer Question"}</button>
                        {!draftPdfIsCurrent(draft) ? <small className="field-error">Generate the latest PDF before using follow-up answers.</small> : null}
                        {(assistantState.followups || []).slice().reverse().map((item, index) => <article className="followup-result" key={`${item.created_at}-${index}`}><div className="message-tool-heading"><strong>{item.question}</strong><button onClick={() => copyText(item.answer)}>Copy</button></div><p>{item.answer}</p></article>)}
                      </section>
                    </div>
                  ) : (
                    <div className="search-tools">
                      <div className="search-intro"><strong>Find the right people</strong><p>These buttons open focused LinkedIn searches. The extension does not collect profiles or send messages.</p></div>
                      <section className="search-group">
                        <h4>People</h4>
                        {draftSearches.people.map((item) => <button className="search-row" key={item.query} onClick={() => openLinkedInSearch(item.url)}><span><strong>{item.label}</strong><small>{item.query}</small></span><b>Open</b></button>)}
                      </section>
                      <section className="search-group">
                        <h4>Hiring posts</h4>
                        {draftSearches.posts.map((item) => <button className="search-row" key={item.query} onClick={() => openLinkedInSearch(item.url)}><span><strong>{item.label}</strong><small>{item.query}</small></span><b>Open</b></button>)}
                      </section>
                    </div>
                  )}
                  <div className="action-bar">
                    {/* Temporarily hidden until server resume storage is needed:
                    <label>Resume storage key <input type="password" autoComplete="off" value={resumeStorageKey} onChange={(event) => setResumeStorageKey(event.target.value)} placeholder="Kept only while this panel is open" /></label>
                    {savedResumeNotice ? <span role="status">{savedResumeNotice}</span> : null}
                    <button disabled={busy !== "" || draft.pdf_stale || !draft.pdf_path || draft.pdf_revision !== draft.resume_revision} onClick={() => saveServerResume(false)}>{busy === "save-resume" ? "Working..." : "Save to server"}</button>
                    <button disabled={busy !== ""} onClick={() => saveServerResume(true)}>Download saved resume</button>
                    */}
                    <button onClick={() => send({ type: "OPEN_EDITOR", draftId: draft.id })}>Open Full Editor</button>
                    <button disabled={resumeCopyState === "copying"} onClick={copyResumeContent}>{resumeCopyState === "copying" ? "Copying..." : resumeCopyState === "copied" ? "Copied" : "Copy Content"}</button>
                    {!draft.locked ? <button disabled={busy !== "" || !canRegenerateDraft(draft, busy)} onClick={regenerateDraft}>{busy === "regenerate" ? "Starting..." : "Regenerate"}</button> : null}
                    <button className="primary" disabled={draft.locked || draft.status !== "ready" || auditReviewUnresolved(draft) || busy.startsWith("audit-") || busy === "pdf"} onClick={generateDraftPdf}>{busy === "pdf" ? "Saving..." : "Generate PDF"}</button>
                    <button disabled={draft.status !== "pdf_ready" || draft.pdf_stale || draft.locked} onClick={() => setShowApply(true)}>{draft.locked ? "Applied" : "Mark Applied"}</button>
                  </div>
                </>
              ) : null}
            </section>
          ) : null}

          {showApply && draft ? <form className="apply-band" onSubmit={markApplied}><div className="section-heading"><strong>Mark application as submitted</strong><button type="button" onClick={() => setShowApply(false)}>Close</button></div><label>Applied date<input type="date" value={applyForm.applied_date} onChange={(event) => setApplyForm({ ...applyForm, applied_date: event.target.value })} /></label><label>Status<select value={applyForm.status} onChange={(event) => setApplyForm({ ...applyForm, status: event.target.value })}>{["Applied", "Updated", "Converted", "Ghosted", "Rejected"].map((item) => <option key={item}>{item}</option>)}</select></label><label>Source<input value={applyForm.source} onChange={(event) => setApplyForm({ ...applyForm, source: event.target.value })} /></label><label>Notes<textarea value={applyForm.notes} onChange={(event) => setApplyForm({ ...applyForm, notes: event.target.value })} /></label><button className="primary" type="submit">Confirm Applied</button></form> : null}
        </>
      ) : null}
        </>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);
