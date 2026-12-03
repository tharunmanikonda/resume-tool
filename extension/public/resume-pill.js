(() => {
  let version = "development";
  let runtimeId = "";
  try {
    version = chrome.runtime.getManifest?.().version || version;
    runtimeId = chrome.runtime.id || "";
  } catch (_) {
    return;
  }

  const prev = globalThis.__resumeGeneratorQuickPill;
  if (prev?.version === version && prev?.runtimeId === runtimeId && prev?.isActive?.()) return;
  prev?.shutdown?.();

  const pillHostId = "resume-generator-quick-pill";
  const instanceId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
  const LEGACY_TRIGGER_IDS = [
    "resume-generator-panel-trigger",
    "resume-generator-linkedin-trigger",
    "resume-generator-dice-trigger",
    "resume-generator-ats-trigger",
    "resume-generator-hiringcafe-trigger",
  ];
  const ACTIVE_STATUSES = new Set([
    "queued", "analyzing", "generating_core", "generating_experience", "reviewing", "pdf_generating",
  ]);
  const READY_STATUSES = new Set(["ready", "pdf_ready"]);

  let stopped = false;
  let latestContext = null;
  let pillDrafts = [];
  let hiddenDraftIds = new Set();
  let pillBusy = false;
  let pillError = "";
  let pillPollTimer = null;
  let pillDragPos = null;

  function runtimeAvailable() {
    try {
      return !stopped && Boolean(chrome?.runtime?.id);
    } catch (_) {
      return false;
    }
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

  function hideLegacyTriggers() {
    for (const id of LEGACY_TRIGGER_IDS) {
      const el = document.getElementById(id);
      if (el) el.style.display = "none";
    }
  }

  function matchingDraftForContext(ctx) {
    if (!ctx) return null;
    const extId = String(ctx.external_job_id || "").trim();
    const src = String(ctx.source || "").trim();
    return pillDrafts.find((d) => (
      (extId && src && String(d.source || "") === src && String(d.external_job_id || "") === extId)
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

  async function resolveHiringCafeAtsQuietly() {
    if (!runtimeAvailable() || latestContext?.source !== "hiringcafe") return null;
    try {
      return await new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: "RESOLVE_HIRINGCAFE_ATS" }, (resp) => {
          if (chrome.runtime.lastError) return resolve({ error: chrome.runtime.lastError.message });
          resolve(resp || null);
        });
      });
    } catch (err) {
      return { error: err?.message || "resolve_failed" };
    }
  }

  let pillAtsFilter = "all";
  let pillHoursFilter = 0;

  function draftTimestampMs(d) {
    const raw = String(d?.pdf_generated_at || d?.created_at || d?.source_metadata?.extracted_at || "").trim();
    if (!raw) return 0;
    const norm = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw.replace(" ", "T")}Z`;
    const ms = Date.parse(norm);
    return Number.isFinite(ms) ? ms : 0;
  }

  async function generateFromPill() {
    if (!latestContext || pillBusy) return;
    pillBusy = true;
    pillError = "";
    renderPill();
    try {
      let contextToSend = latestContext;
      if (latestContext.source === "hiringcafe" && !latestContext.source_metadata?.ats_platform) {
        const atsInfo = await resolveHiringCafeAtsQuietly();
        console.log("[HiringCafe ATS resume-pill]", atsInfo);
        contextToSend = {
          ...latestContext,
          source_metadata: {
            ...(latestContext.source_metadata || {}),
            apply_url: atsInfo?.applyUrl || latestContext.source_metadata?.apply_url || "",
            ats_platform: atsInfo?.atsPlatform || latestContext.source_metadata?.ats_platform || "",
            ats_debug: atsInfo?.debug || atsInfo?.error || (atsInfo ? "empty_response" : "no_sw_response"),
          },
        };
      }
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

  function toggleSidePanel() {
    if (!runtimeAvailable()) return;
    try {
      chrome.runtime.sendMessage({ type: "TOGGLE_ACTIVE_RESUME_PANEL" }).catch?.(() => {});
    } catch (_) {}
  }

  function renderPill() {
    if (stopped) return;
    hideLegacyTriggers();
    const host = document.getElementById(pillHostId);
    if (!host?.shadowRoot) return;
    const shadow = host.shadowRoot;

    let generating = 0;
    let queued = 0;
    let decisions = 0;
    let ready = 0;
    let failed = 0;
    const visibleDrafts = pillDrafts.filter((d) => !hiddenDraftIds.has(d.id));
    for (const d of visibleDrafts) {
      if (d.status === "duplicate_review") decisions += 1;
      else if (d.status === "queued") queued += 1;
      else if (ACTIVE_STATUSES.has(d.status)) generating += 1;
      else if (READY_STATUSES.has(d.status)) ready += 1;
      else if (d.status === "failed") failed += 1;
    }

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
            <button type="button" class="gen-btn" id="rp-dec-continue" data-draft-id="${pendingDecisionDraft.id}" ${pillBusy ? "disabled" : ""}>Continue</button>
            <button type="button" class="skip-btn" id="rp-dec-skip" data-draft-id="${pendingDecisionDraft.id}" ${pillBusy ? "disabled" : ""}>Skip</button>
          </div>
        </div>
      `;
    }

    let jobHtml = "";
    if (latestContext && (!pendingDecisionDraft || pendingDecisionDraft.id !== activeDraft?.id)) {
      let actionBtn = `<button type="button" class="gen-btn" id="rp-gen-btn" ${pillBusy ? "disabled" : ""}>${pillBusy ? "Queuing..." : "Generate"}</button>`;
      if (isJobActive) {
        const label = activeStatus === "queued" ? "Queued" : activeStatus === "reviewing" ? "Reviewing..." : "Generating...";
        actionBtn = `<span class="job-state active">${label}</span>`;
      } else if (isJobReady) {
        actionBtn = `<span class="job-state ready">Ready ✓</span>`;
      } else if (activeStatus === "failed") {
        actionBtn = `<button type="button" class="gen-btn retry" id="rp-gen-btn" ${pillBusy ? "disabled" : ""}>Retry</button>`;
      } else if (activeStatus === "skipped") {
        actionBtn = `<button type="button" class="skip-btn" id="rp-gen-btn" ${pillBusy ? "disabled" : ""}>Skipped · Retry</button>`;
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
          min-width: 245px;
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
        .decision-title { font-size: 11px; color: #9c4221; }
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
          <button type="button" class="open-btn" id="rp-open-btn">Open</button>
        </div>
        ${decisionHtml}
        ${jobHtml}
        ${pillError ? `<div class="err">${pillError}</div>` : ""}
      </div>
    `;

    shadow.getElementById("rp-open-btn")?.addEventListener("click", toggleSidePanel);
    shadow.getElementById("rp-gen-btn")?.addEventListener("click", generateFromPill);
    shadow.getElementById("rp-dec-continue")?.addEventListener("click", (e) => {
      decideDuplicateFromPill(e.currentTarget.dataset.draftId, "continue");
    });
    shadow.getElementById("rp-dec-skip")?.addEventListener("click", (e) => {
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

  function ensurePill() {
    const existing = document.getElementById(pillHostId);
    if (existing?.dataset.resumeGeneratorInstance === instanceId) return;
    existing?.remove();
    const host = document.createElement("div");
    host.id = pillHostId;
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
    try {
      chrome.runtime.sendMessage({ type: "GET_ACTIVE_CONTEXT" }, (res) => {
        if (chrome.runtime.lastError) return;
        if (res?.context) {
          latestContext = res.context;
          renderPill();
        }
      });
    } catch (_) {}
  }

  function handleMessage(message) {
    if (message?.type === "RESUME_PILL_CONTEXT") {
      latestContext = message.context || null;
      renderPill();
    }
  }

  function shutdown() {
    if (stopped) return;
    stopped = true;
    clearTimeout(pillPollTimer);
    try {
      chrome.runtime.onMessage.removeListener(handleMessage);
    } catch (_) {}
    document.getElementById(pillHostId)?.remove();
  }

  globalThis.__resumeGeneratorQuickPill = { version, runtimeId, instanceId, isActive: runtimeAvailable, shutdown };
  chrome.runtime.onMessage.addListener(handleMessage);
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
  ensurePill();
})();
