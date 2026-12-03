(() => {
  let readerVersion = "development";
  let runtimeId = "";
  try {
    readerVersion = chrome.runtime.getManifest?.().version || readerVersion;
    runtimeId = chrome.runtime.id || "";
  } catch (_) {
    return;
  }

  const previousLifecycle = globalThis.__resumeGeneratorHiringCafeLifecycle;
  if (
    previousLifecycle?.version === readerVersion
    && previousLifecycle?.runtimeId === runtimeId
    && previousLifecycle?.isActive?.()
  ) return;
  previousLifecycle?.shutdown?.();

  const panelHostId = "resume-generator-hiringcafe-panel";
  const panelTriggerId = "resume-generator-hiringcafe-trigger";
  const instanceId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
  let lastFingerprint = "";
  let timer = null;
  let stopped = false;
  let observer = null;
  let contextWatchdog = null;
  let clearedForNonDetailPage = false;
  let observedJobId = "";
  let pendingFingerprint = "";
  let lastDescription = "";
  let lastPublishedJobId = "";
  let latestContext = null;
  let pillDrafts = [];
  let hiddenDraftIds = new Set();
  let pillBusy = false;
  let pillError = "";
  let pillPollTimer = null;
  let pillDragPos = null;
  let pillAtsFilter = "all";

  const ACTIVE_STATUSES = new Set([
    "queued", "analyzing", "generating_core", "generating_experience", "reviewing", "pdf_generating",
  ]);
  const READY_STATUSES = new Set(["ready", "pdf_ready"]);

  function cleanText(value) {
    return String(value || "")
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function runtimeAvailable() {
    try {
      return !stopped && Boolean(chrome?.runtime?.id);
    } catch (_) {
      return false;
    }
  }

  function sendRuntimeMessage(message) {
    if (!runtimeAvailable()) return;
    try {
      const pending = chrome.runtime.sendMessage(message);
      pending?.catch?.(() => {});
    } catch (_) {
      shutdown();
    }
  }

  function extensionUrl(path) {
    if (!runtimeAvailable()) return "";
    try {
      const value = chrome.runtime.getURL(path);
      return value && !value.startsWith("chrome-extension://invalid") ? value : "";
    } catch (_) {
      return "";
    }
  }

  function panelContextInvalid() {
    const frame = document.querySelector(`#${panelHostId} iframe`);
    if (!frame) return false;
    return [frame.getAttribute("src"), frame.src]
      .filter(Boolean)
      .some((value) => String(value).startsWith("chrome-extension://invalid"));
  }

  function isVisible(element) {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
  }

  function stripHtml(value) {
    if (!value) return "";
    const holder = document.createElement("div");
    holder.innerHTML = String(value);
    for (const node of holder.querySelectorAll("br")) node.replaceWith("\n");
    for (const node of holder.querySelectorAll("p, div, li, h1, h2, h3, h4, section, ul, ol")) node.append("\n");
    return cleanText(holder.innerText || holder.textContent || "");
  }

  function selectedJob() {
    const dialog = [...document.querySelectorAll("[role='dialog']")].find(isVisible);
    const fullView = dialog?.querySelector("a[href^='/job/']")?.getAttribute("href");
    const dialogSlug = fullView?.match(/^\/job\/([^/?#]+)/)?.[1];
    if (dialogSlug) return { id: dialogSlug.split("-").pop(), url: `${location.origin}/job/${dialogSlug}` };
    const pathSlug = location.pathname.match(/^\/job\/([^/?#]+)/i)?.[1];
    const queryId = new URLSearchParams(location.search).get("v");
    if (pathSlug) return { id: pathSlug.split("-").pop(), url: `${location.origin}/job/${pathSlug}` };
    if (queryId) return { id: queryId, url: `${location.origin}/?v=${encodeURIComponent(queryId)}` };
    return null;
  }

  function jobPostingFrom(value) {
    if (!value || typeof value !== "object") return null;
    if (value["@type"] === "JobPosting") return value;
    if (value.mainEntity?.["@type"] === "JobPosting") return value.mainEntity;
    const graph = Array.isArray(value["@graph"]) ? value["@graph"] : [];
    return graph.find((item) => item?.["@type"] === "JobPosting") || null;
  }

  function structuredJob() {
    for (const node of document.querySelectorAll("script[type='application/ld+json']")) {
      try {
        const parsed = JSON.parse(node.textContent || "null");
        const values = Array.isArray(parsed) ? parsed : [parsed];
        for (const value of values) {
          const job = jobPostingFrom(value);
          if (job) return job;
        }
      } catch (_) {}
    }
    return null;
  }

  function locationFromStructured(job) {
    const locations = Array.isArray(job?.jobLocation) ? job.jobLocation : (job?.jobLocation ? [job.jobLocation] : []);
    const values = locations.map((item) => {
      const address = item?.address || {};
      return [address.addressLocality, address.addressRegion, address.addressCountry].filter(Boolean).join(", ");
    }).filter(Boolean);
    if (values.length) return values.join(" / ");
    return job?.jobLocationType === "TELECOMMUTE" ? "Remote" : "";
  }

  function detailContext() {
    // The permalink uses stable section IDs; classic search uses a dialog.
    const dialog = [...document.querySelectorAll("[role='dialog']")].find(isVisible);
    const root = dialog || document;
    const title = [...root.querySelectorAll("h1")].find(isVisible);
    const description = [...root.querySelectorAll("#job-description article, #job-description, [class*='prose']")].find(isVisible);
    const companyHeading = root.querySelector("#company-info h2");
    const companyName = cleanText(companyHeading?.textContent).replace(/^About\s+/i, "")
      || cleanText(dialog ? title?.nextElementSibling?.querySelector("span")?.textContent : title?.nextElementSibling?.textContent);
    const normalizedCompany = companyName.replace(/^@\s*/, "");
    const locationNode = dialog
      ? [...(title?.parentElement?.children || [])].find(node => node.matches("div") && node.querySelector(":scope > svg") && node.querySelector(":scope > span"))
      : title?.parentElement?.querySelector("div.mt-2");
    return {
      title: cleanText(title?.textContent),
      companyName: normalizedCompany,
      location: cleanText(locationNode?.textContent),
      description: description ? stripHtml(description.innerHTML).replace(/^Job description\s*/i, "") : "",
    };
  }

  function matchingStructuredJob(selected) {
    const job = structuredJob();
    if (!job) return null;
    const identifier = String(job.identifier?.value || "");
    let urlId = "";
    try {
      const slug = new URL(job.url, location.href).pathname.match(/^\/job\/([^/]+)/)?.[1];
      urlId = slug?.split("-").pop() || "";
    } catch (_) {}
    // Next.js can leave the previous page's JSON-LD in place during navigation.
    return identifier === selected.id || urlId === selected.id ? job : null;
  }

  function closePanel() {
    document.getElementById(panelHostId)?.remove();
  }

  function togglePanel() {
    const existing = document.getElementById(panelHostId);
    if (existing) {
      existing.remove();
      return false;
    }
    const panelUrl = extensionUrl("sidepanel.html");
    if (!panelUrl) return false;
    const host = document.createElement("div");
    host.id = panelHostId;
    host.dataset.resumeGeneratorInstance = instanceId;
    Object.assign(host.style, {
      position: "fixed",
      inset: "0 0 0 auto",
      width: "min(460px, 100vw)",
      height: "100vh",
      zIndex: "2147483647",
      background: "#fff",
      boxShadow: "-10px 0 32px rgba(0, 0, 0, 0.22)",
    });
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "Close";
    close.setAttribute("aria-label", "Close Resume Generator");
    Object.assign(close.style, {
      position: "absolute",
      top: "10px",
      right: "12px",
      zIndex: "2",
      border: "1px solid #bbb",
      borderRadius: "6px",
      background: "#fff",
      padding: "6px 10px",
      cursor: "pointer",
    });
    close.addEventListener("click", closePanel);
    const frame = document.createElement("iframe");
    frame.title = "Resume Generator";
    frame.src = panelUrl;
    frame.setAttribute("allow", "clipboard-write");
    Object.assign(frame.style, { width: "100%", height: "100%", border: "0", background: "#fff" });
    host.append(frame, close);
    document.documentElement.appendChild(host);
    return true;
  }

  function apiRequest(path, options = {}) {
    return new Promise((resolve, reject) => {
      if (!runtimeAvailable()) return reject(new Error("Extension disconnected"));
      try {
        chrome.runtime.sendMessage(
          { type: "API_REQUEST", path, method: options.method || "GET", body: options.body },
          (response) => {
            if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
            if (!response?.success) return reject(new Error(response?.error || "Request failed"));
            resolve(response);
          },
        );
      } catch (err) {
        reject(err);
      }
    });
  }

  function matchingDraftForContext(ctx) {
    if (!ctx) return null;
    const extId = String(ctx.external_job_id || "").trim();
    return pillDrafts.find((d) => (
      (extId && d.source === "hiringcafe" && String(d.external_job_id || "") === extId)
      || (ctx.company_name && ctx.role_title
        && String(d.company_name || "").toLowerCase() === ctx.company_name.toLowerCase()
        && String(d.role_title || "").toLowerCase() === ctx.role_title.toLowerCase())
    )) || null;
  }

  function schedulePillPoll() {
    clearTimeout(pillPollTimer);
    if (stopped) return;
    const hasActive = pillDrafts.some((d) => ACTIVE_STATUSES.has(d.status));
    pillPollTimer = setTimeout(refreshPillDrafts, hasActive ? 4000 : 15000);
  }

  async function refreshPillDrafts() {
    if (!runtimeAvailable() || stopped) return;
    try {
      const stored = await chrome.storage.local.get("hiddenResumeDraftIds").catch(() => ({}));
      if (Array.isArray(stored?.hiddenResumeDraftIds)) {
        hiddenDraftIds = new Set(stored.hiddenResumeDraftIds);
      }
      const data = await apiRequest("/api/extension/drafts?limit=50");
      pillDrafts = Array.isArray(data?.drafts) ? data.drafts : [];
      pillError = "";
    } catch (_) {
      // Keep last known counts quietly if server is unreachable.
    }
    renderPill();
    schedulePillPoll();
  }

  async function resolveAtsQuietly() {
    if (!runtimeAvailable()) return null;
    try {
      return await new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: "RESOLVE_HIRINGCAFE_ATS" }, (resp) => {
          if (chrome.runtime.lastError) return resolve(null);
          resolve(resp || null);
        });
      });
    } catch (_) {
      return null;
    }
  }

  async function generateFromPill() {
    if (!latestContext || pillBusy) return;
    pillBusy = true;
    pillError = "";
    renderPill();
    try {
      const atsInfo = await resolveAtsQuietly();
      console.log("[HiringCafe ATS pill]", atsInfo);
      const contextToSend = {
        ...latestContext,
        source_metadata: {
          ...(latestContext.source_metadata || {}),
          apply_url: atsInfo?.applyUrl || latestContext.source_metadata?.apply_url || "",
          ats_platform: atsInfo?.atsPlatform || latestContext.source_metadata?.ats_platform || "",
          ats_debug: atsInfo?.debug || atsInfo?.error || (atsInfo ? "empty_response" : "no_sw_response"),
        },
      };
      await apiRequest("/api/extension/drafts", {
        method: "POST",
        body: { context: contextToSend },
      });
      await refreshPillDrafts();
    } catch (err) {
      pillError = err?.message || "Generate failed";
    } finally {
      pillBusy = false;
      renderPill();
    }
  }

  async function decideDuplicateFromPill(draftId, decision) {
    if (!draftId || pillBusy) return;
    pillBusy = true;
    pillError = "";
    renderPill();
    try {
      await apiRequest(`/api/extension/drafts/${encodeURIComponent(draftId)}/duplicate-decision`, {
        method: "POST",
        body: { decision },
      });
      await refreshPillDrafts();
    } catch (err) {
      pillError = err?.message || "Decision failed";
    } finally {
      pillBusy = false;
      renderPill();
    }
  }

  function renderPill() {
    const host = document.getElementById(panelTriggerId);
    if (!host?.shadowRoot) return;
    const shadow = host.shadowRoot;

    let generating = 0;
    let queued = 0;
    let decisions = 0;
    let ready = 0;
    let failed = 0;
    const visibleDrafts = pillDrafts.filter((d) => !hiddenDraftIds.has(d.id));
    const atsLabel = (ats) => (ats === "career_site" ? "Career Site" : ats === "untagged" ? "Other" : ats);
    const atsCounts = {};
    for (const d of visibleDrafts) {
      const ats = String(d.source_metadata?.ats_platform || "untagged").trim().toLowerCase() || "untagged";
      atsCounts[ats] = (atsCounts[ats] || 0) + 1;
    }
    if (pillAtsFilter !== "all" && !atsCounts[pillAtsFilter]) pillAtsFilter = "all";
    const filteredDrafts = pillAtsFilter === "all"
      ? visibleDrafts
      : visibleDrafts.filter((d) => (String(d.source_metadata?.ats_platform || "untagged").trim().toLowerCase() || "untagged") === pillAtsFilter);
    for (const d of filteredDrafts) {
      if (d.status === "duplicate_review") decisions += 1;
      else if (d.status === "queued") queued += 1;
      else if (ACTIVE_STATUSES.has(d.status)) generating += 1;
      else if (READY_STATUSES.has(d.status)) ready += 1;
      else if (d.status === "failed") failed += 1;
    }
    const atsKeys = Object.keys(atsCounts);
    const atsBarHtml = visibleDrafts.length
      ? `<div class="ats-bar">
          <button type="button" class="ats-chip ${pillAtsFilter === "all" ? "active" : ""}" data-ats="all">All (${visibleDrafts.length})</button>
          ${atsKeys.map((ats) => `<button type="button" class="ats-chip ${pillAtsFilter === ats ? "active" : ""}" data-ats="${ats}">${atsLabel(ats)} (${atsCounts[ats]})</button>`).join("")}
        </div>`
      : "";
    const atsListHtml = pillAtsFilter !== "all" && filteredDrafts.length
      ? `<div class="ats-list">
          ${filteredDrafts.slice(0, 6).map((d) => {
            const url = d.source_metadata?.apply_url || d.canonical_url || "";
            const st = READY_STATUSES.has(d.status) ? "Ready" : (d.status || "");
            return `<div class="ats-item">
              <div class="ats-meta"><strong>${d.company_name || ""}</strong><span>${st}</span></div>
              ${url ? `<button type="button" class="ats-go" data-url="${url}">Apply</button>` : ""}
            </div>`;
          }).join("")}
        </div>`
      : "";

    const activeDraft = matchingDraftForContext(latestContext);
    const activeStatus = activeDraft?.status || "";
    const isJobActive = ACTIVE_STATUSES.has(activeStatus);
    const isJobReady = READY_STATUSES.has(activeStatus);
    const pendingDecisionDraft = activeStatus === "duplicate_review"
      ? activeDraft
      : visibleDrafts.find((d) => d.status === "duplicate_review") || null;

    const statusHtml = [
      decisions ? `<span class="badge dec">${decisions} Decision</span>` : "",
      generating ? `<span class="badge gen"><span class="dot"></span>${generating} Generating</span>` : "",
      queued ? `<span class="badge q">${queued} Queued</span>` : "",
      `<span class="badge r">${ready} Ready</span>`,
      failed ? `<span class="badge f">${failed} Failed</span>` : "",
    ].filter(Boolean).join("");

    let decisionHtml = "";
    if (pendingDecisionDraft) {
      decisionHtml = `
        <div class="decision-box">
          <div class="decision-title">Previous application at <strong>${pendingDecisionDraft.company_name || "company"}</strong></div>
          <div class="decision-sub">${pendingDecisionDraft.role_title || "Continue generation?"}</div>
          <div class="decision-actions">
            <button type="button" class="gen-btn" id="hc-dec-continue" data-draft-id="${pendingDecisionDraft.id}" ${pillBusy ? "disabled" : ""}>Continue</button>
            <button type="button" class="skip-btn" id="hc-dec-skip" data-draft-id="${pendingDecisionDraft.id}" ${pillBusy ? "disabled" : ""}>Skip</button>
          </div>
        </div>
      `;
    }

    let jobHtml = "";
    if (latestContext && (!pendingDecisionDraft || pendingDecisionDraft.id !== activeDraft?.id)) {
      let actionBtn = `<button type="button" class="gen-btn" id="hc-gen-btn" ${pillBusy ? "disabled" : ""}>${pillBusy ? "Queuing..." : "Generate"}</button>`;
      if (isJobActive) {
        const label = activeStatus === "queued" ? "Queued" : activeStatus === "reviewing" ? "Reviewing..." : "Generating...";
        actionBtn = `<span class="job-state active">${label}</span>`;
      } else if (isJobReady) {
        actionBtn = `<span class="job-state ready">Ready ✓</span>`;
      } else if (activeStatus === "failed") {
        actionBtn = `<button type="button" class="gen-btn retry" id="hc-gen-btn" ${pillBusy ? "disabled" : ""}>Retry</button>`;
      } else if (activeStatus === "skipped") {
        actionBtn = `<button type="button" class="skip-btn" id="hc-gen-btn" ${pillBusy ? "disabled" : ""}>Skipped · Retry</button>`;
      }
      jobHtml = `
        <div class="job-row">
          <div class="job-meta" title="${latestContext.company_name} — ${latestContext.role_title}">
            <strong>${latestContext.company_name}</strong>
            <span>${latestContext.role_title}</span>
          </div>
          ${actionBtn}
        </div>
      `;
    }

    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
        .pill {
          display: grid;
          gap: 7px;
          min-width: 250px;
          max-width: 330px;
          padding: 9px 11px;
          border: 1px solid #b7c4bf;
          border-radius: 10px 0 0 10px;
          background: rgba(255, 255, 255, 0.97);
          color: #17201d;
          box-shadow: -4px 6px 22px rgba(0, 0, 0, 0.18);
          font-size: 12px;
        }
        .top { display: flex; align-items: center; justify-content: space-between; gap: 8px; cursor: grab; user-select: none; }
        .top:active { cursor: grabbing; }
        .badges { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
        .badge {
          display: inline-flex; align-items: center; gap: 4px;
          padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 600;
          background: #eef3f1; color: #36443f;
        }
        .badge.gen { background: #e6fcf5; color: #087f5b; border: 1px solid #96f2d7; }
        .badge.dec { background: #fff4e6; color: #b94a00; border: 1px solid #ffd8a8; }
        .badge.q { background: #fff9db; color: #8c6d1f; border: 1px solid #ffec99; }
        .badge.r { background: #ebfbee; color: #2b8a3e; }
        .badge.f { background: #fff5f5; color: #c92a2a; }
        .dot {
          width: 6px; height: 6px; border-radius: 50%; background: #0ca678;
          animation: pulse 1.2s infinite ease-in-out;
        }
        @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.3; } }
        .open-btn {
          border: 1px solid #087f5b; border-radius: 6px; background: #fff; color: #087f5b;
          padding: 4px 9px; font-size: 11px; font-weight: 700; cursor: pointer; white-space: nowrap;
        }
        .open-btn:hover { background: #effaf6; }
        .job-row {
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
          padding-top: 6px; border-top: 1px solid #e3e8e6;
        }
        .job-meta { min-width: 0; display: grid; }
        .job-meta strong, .job-meta span {
          overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        }
        .job-meta strong { font-size: 11px; color: #17201d; }
        .job-meta span { font-size: 10px; color: #5c6964; }
        .gen-btn {
          border: 0; border-radius: 6px; background: #0ca678; color: #fff;
          padding: 6px 11px; font-size: 11px; font-weight: 700; cursor: pointer; white-space: nowrap;
        }
        .gen-btn:hover { background: #099268; }
        .gen-btn:disabled { opacity: 0.6; cursor: default; }
        .gen-btn.retry { background: #c92a2a; }
        .job-state { font-size: 11px; font-weight: 700; white-space: nowrap; }
        .job-state.active { color: #087f5b; }
        .job-state.ready { color: #2b8a3e; }
        .decision-box {
          display: grid; gap: 5px; padding: 7px 8px;
          border: 1px solid #ffd8a8; border-radius: 7px; background: #fff9f2;
        }
        .decision-title { font-size: 11px; color: #7c3aed; color: #9c4221; }
        .decision-sub { font-size: 10px; color: #5c6964; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .decision-actions { display: flex; gap: 6px; }
        .skip-btn {
          border: 1px solid #b7c4bf; border-radius: 6px; background: #fff; color: #36443f;
          padding: 5px 10px; font-size: 11px; font-weight: 600; cursor: pointer; white-space: nowrap;
        }
        .skip-btn:hover { background: #f3f5f4; }
        .err { color: #c92a2a; font-size: 10px; }
        .ats-bar { display: flex; flex-wrap: wrap; gap: 4px; }
        .ats-chip {
          border: 1px solid #cbd5d1; border-radius: 999px; background: #fff; color: #2b3a35;
          padding: 2px 7px; font-size: 10px; font-weight: 700; cursor: pointer; text-transform: capitalize;
        }
        .ats-chip.active { background: #087f5b; border-color: #087f5b; color: #fff; }
        .ats-list { display: grid; gap: 4px; max-height: 150px; overflow-y: auto; border-top: 1px solid #e6ece9; padding-top: 5px; }
        .ats-item { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 3px 5px; border-radius: 5px; background: #f8faf9; }
        .ats-meta { display: grid; min-width: 0; }
        .ats-meta strong { font-size: 10px; color: #17201d; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .ats-meta span { font-size: 9px; color: #5c6964; }
        .ats-go { border: 1px solid #087f5b; border-radius: 5px; background: #fff; color: #087f5b; padding: 2px 7px; font-size: 10px; font-weight: 700; cursor: pointer; }
      </style>
      <div class="pill">
        <div class="top">
          <div class="badges">${statusHtml}</div>
          <button type="button" class="open-btn" id="hc-open-btn">Open</button>
        </div>
        ${decisionHtml}
        ${jobHtml}
        ${pillError ? `<div class="err">${pillError}</div>` : ""}
      </div>
    `;

    shadow.getElementById("hc-open-btn")?.addEventListener("click", togglePanel);
    shadow.getElementById("hc-gen-btn")?.addEventListener("click", generateFromPill);
    shadow.getElementById("hc-dec-continue")?.addEventListener("click", (e) => {
      decideDuplicateFromPill(e.currentTarget.dataset.draftId, "continue");
    });
    shadow.getElementById("hc-dec-skip")?.addEventListener("click", (e) => {
      decideDuplicateFromPill(e.currentTarget.dataset.draftId, "skip");
    });
    const dragHandle = shadow.querySelector(".top");
    if (dragHandle) {
      dragHandle.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || e.target.closest("button")) return;
        const startX = e.clientX;
        const startY = e.clientY;
        const rect = host.getBoundingClientRect();
        const origLeft = rect.left;
        const origTop = rect.top;
        let moved = false;
        dragHandle.setPointerCapture?.(e.pointerId);
        const onMove = (ev) => {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
          if (!moved) return;
          const nextLeft = Math.max(0, Math.min(window.innerWidth - rect.width, origLeft + dx));
          const nextTop = Math.max(0, Math.min(window.innerHeight - rect.height, origTop + dy));
          pillDragPos = { left: Math.round(nextLeft), top: Math.round(nextTop) };
          host.style.left = `${pillDragPos.left}px`;
          host.style.top = `${pillDragPos.top}px`;
          host.style.right = "auto";
          host.style.transform = "none";
        };
        const onUp = () => {
          dragHandle.removeEventListener("pointermove", onMove);
          dragHandle.removeEventListener("pointerup", onUp);
          dragHandle.removeEventListener("pointercancel", onUp);
        };
        dragHandle.addEventListener("pointermove", onMove);
        dragHandle.addEventListener("pointerup", onUp);
        dragHandle.addEventListener("pointercancel", onUp);
      });
    }
  }

  function ensurePanelTrigger() {
    if (globalThis.__resumeGeneratorQuickPill?.isActive?.()) return;
    const existing = document.getElementById(panelTriggerId);
    if (existing?.dataset.resumeGeneratorInstance === instanceId) return;
    existing?.remove();
    const host = document.createElement("div");
    host.id = panelTriggerId;
    host.dataset.resumeGeneratorInstance = instanceId;
    Object.assign(host.style, {
      all: "initial",
      position: "fixed",
      top: pillDragPos ? `${pillDragPos.top}px` : "48%",
      left: pillDragPos ? `${pillDragPos.left}px` : "auto",
      right: pillDragPos ? "auto" : "0",
      transform: pillDragPos ? "none" : "translateY(-50%)",
      zIndex: "2147483646",
    });
    host.attachShadow({ mode: "open" });
    document.documentElement.appendChild(host);
    renderPill();
    refreshPillDrafts();
  }

  function readContext() {
    if (!runtimeAvailable()) return shutdown();
    const selected = selectedJob();
    if (!selected) {
      if (!clearedForNonDetailPage) sendRuntimeMessage({ type: "JOB_CONTEXT_CLEARED" });
      clearedForNonDetailPage = true;
      observedJobId = "";
      lastFingerprint = "";
      pendingFingerprint = "";
      latestContext = null;
      renderPill();
      return;
    }
    if (selected.id !== observedJobId) {
      sendRuntimeMessage({ type: "JOB_CONTEXT_CLEARED" });
      observedJobId = selected.id;
      lastFingerprint = "";
      pendingFingerprint = "";
      latestContext = null;
      renderPill();
    }
    clearedForNonDetailPage = false;
    const structured = matchingStructuredJob(selected);
    const detail = detailContext();
    const roleTitle = cleanText(structured?.title || detail.title);
    const companyName = cleanText(structured?.hiringOrganization?.name || detail.companyName);
    const jobDescription = stripHtml(structured?.description) || detail.description;
    const jobLocation = detail.location || locationFromStructured(structured);
    // Never publish a listing summary or pair a newly selected job with old content.
    if (!roleTitle || !companyName || jobDescription.length < 120
      || (!structured && selected.id !== lastPublishedJobId && jobDescription === lastDescription)) return;
    const fingerprint = JSON.stringify([selected.id, roleTitle, companyName, jobLocation, jobDescription, structured?.datePosted, structured?.dateModified]);
    if (fingerprint === lastFingerprint) return;
    if (fingerprint !== pendingFingerprint) {
      pendingFingerprint = fingerprint;
      clearTimeout(timer);
      timer = setTimeout(readContext, 450);
      return;
    }
    lastFingerprint = fingerprint;
    lastDescription = jobDescription;
    lastPublishedJobId = selected.id;
    latestContext = {
      source: "hiringcafe",
      external_job_id: selected.id,
      url: selected.url,
      company_name: companyName,
      role_title: roleTitle,
      location: jobLocation,
      job_description: jobDescription,
      extraction_confidence: "high",
      source_metadata: {
        posted_at: cleanText(structured?.datePosted),
        posted_at_source: structured?.datePosted ? "page_metadata" : "",
        updated_at: cleanText(structured?.dateModified),
        extracted_at: new Date().toISOString(),
        extraction_method: structured ? "dom_and_json_ld" : "dom",
        extractor_version: readerVersion,
        field_lengths: { company_name: companyName.length, role_title: roleTitle.length, job_description: jobDescription.length },
      },
    };
    sendRuntimeMessage({ type: "JOB_CONTEXT", context: latestContext });
    renderPill();
  }

  function scheduleRead() {
    if (!runtimeAvailable()) {
      shutdown();
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(readContext, 450);
  }

  function handleRuntimeMessage(message, _sender, sendResponse) {
    if (message?.type === "READ_JOB_CONTEXT") scheduleRead();
    if (message?.type === "TOGGLE_RESUME_PANEL") {
      const opened = togglePanel();
      scheduleRead();
      sendResponse({ success: true, opened });
    }
  }

  function shutdown() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    clearTimeout(pillPollTimer);
    clearInterval(contextWatchdog);
    observer?.disconnect();
    window.removeEventListener("popstate", scheduleRead);
    try {
      chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
    } catch (_) {}
    closePanel();
    document.getElementById(panelTriggerId)?.remove();
  }

  globalThis.__resumeGeneratorHiringCafeLifecycle = {
    version: readerVersion,
    runtimeId,
    instanceId,
    isActive: runtimeAvailable,
    shutdown,
  };
  chrome.runtime.onMessage.addListener(handleRuntimeMessage);
  chrome.storage?.onChanged?.addListener((changes, areaName) => {
    if (areaName !== "local" || stopped) return;
    if (Array.isArray(changes.hiddenResumeDraftIds?.newValue)) {
      hiddenDraftIds = new Set(changes.hiddenResumeDraftIds.newValue);
      renderPill();
    }
    if (changes.resumeDraftsUpdatedAt) {
      refreshPillDrafts();
    }
  });
  window.addEventListener("popstate", scheduleRead);
  observer = new MutationObserver(scheduleRead);
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  ensurePanelTrigger();
  contextWatchdog = setInterval(() => {
    if (!runtimeAvailable() || panelContextInvalid()) return shutdown();
    // Also catches URL-only pushState changes, without patching the site's history.
    const currentId = selectedJob()?.id || "";
    if (currentId !== observedJobId) scheduleRead();
  }, 1000);
  scheduleRead();
})();
