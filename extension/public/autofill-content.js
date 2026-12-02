(() => {
  let version = "development";
  let runtimeId = "";
  try {
    version = chrome.runtime.getManifest?.().version || version;
    runtimeId = chrome.runtime.id || "";
  } catch (_) {
    return;
  }
  const previous = globalThis.__resumeAutofillLifecycle;
  if (
    previous?.version === version
    && previous?.runtimeId === runtimeId
    && previous?.isActive?.()
  ) return;
  previous?.shutdown?.();

  const matcher = globalThis.ResumeAutofillMatcher;
  const config = globalThis.ResumeAutofillConfig;
  if (!matcher || !config) return;

  let stopped = false;
  let observer = null;
  let scanTimer = null;
  let lastAutoFillSignature = "";
  let lastStatusSignature = "";
  const userEditedElements = new WeakSet();
  const autoFilledElements = new WeakSet();

  function markUserEdited(event) {
    if (!event?.isTrusted || !event.target) return;
    userEditedElements.add(event.target);
    const parentWidget = event.target.closest?.("[role='combobox'], [data-automation-id]");
    if (parentWidget) userEditedElements.add(parentWidget);
  }

  function runtimeAvailable() {
    try {
      return !stopped && Boolean(chrome?.runtime?.id);
    } catch (_) {
      return false;
    }
  }

  function send(message) {
    if (!runtimeAvailable()) return Promise.resolve(null);
    try {
      return chrome.runtime.sendMessage(message).catch(() => null);
    } catch (_) {
      stopped = true;
      return Promise.resolve(null);
    }
  }

  function applicationPage() {
    const value = `${location.href} ${document.title} ${(document.body?.innerText || "").slice(0, 5000)}`.toLowerCase();
    if (["apply", "application", "candidate", "resume", "cover letter", "work authorization", "sponsorship", "submit application"].some((signal) => value.includes(signal))) {
      return true;
    }
    const fields = matcher.fields();
    const fieldText = fields.map((field) => `${field.label} ${field.name}`).join(" ").toLowerCase();
    const hasIdentity = /\b(first name|last name|full name|e-?mail|phone)\b/.test(fieldText);
    const hasApplicationField = fields.some((field) => field.type === "file" && /resume|cv|pdf|document/i.test(`${field.label} ${field.name} ${field.accept}`))
      || /\b(linkedin|work authorization|sponsorship|current company|years of experience|cover letter)\b/.test(fieldText);
    return fields.length >= 3 && hasIdentity && hasApplicationField;
  }

  function fieldSignature(fields) {
    return [location.href, ...fields.map((field) => `${field.type}:${field.name}:${field.label}`)].join("|");
  }

  async function profile(identityId = "") {
    const result = await send({ type: "AUTOFILL_GET_PROFILE", identityId });
    return result?.success ? result.profile : null;
  }

  function stableQuestionId(value) {
    let hash = 2166136261;
    for (const character of String(value || "")) {
      hash ^= character.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return `question-${(hash >>> 0).toString(16)}`;
  }

  function applicationQuestion(field, match) {
    if (field.type !== "text" || match) return { detected: false, eligible: false, blockedReason: "" };
    const label = String(field.label || "").replace(/\s+/g, " ").trim();
    const normalized = label.toLowerCase();
    const ordinaryField = /^(name|full name|first name|last name|email|phone|telephone|address|city|state|province|country|zip|postal code|linkedin|github|portfolio|website|current company|current title)$/i.test(label);
    const writtenPrompt = field.multiline || label.length >= 18 && (
      label.includes("?") || /\b(why|how|what|describe|explain|tell us|share|experience|interested|interest|challenge|example|additional information|cover letter)\b/.test(normalized)
    );
    if (ordinaryField || !writtenPrompt) return { detected: false, eligible: false, blockedReason: "" };
    const sensitive = /\b(work authorization|authorized to work|sponsor|sponsorship|visa|salary|compensation|pay range|desired pay|start date|available to start|availability|security clearance|criminal|felony|conviction|disability|veteran|race|ethnicity|gender|sexual orientation|demographic|eeo|equal employment)\b/i.test(label);
    return {
      detected: true,
      eligible: !sensitive,
      blockedReason: sensitive ? "Answer this manually because it requires personal or legal confirmation." : "",
    };
  }

  function fieldSummary(field, userProfile) {
    const match = matcher.matchField(field, userProfile || {});
    let value = match ? matcher.valueFor(field, userProfile || {}, match.dataField) : "";
    const qb = !value && matcher.resolveQuestionBankMatch ? matcher.resolveQuestionBankMatch(field, userProfile || {}) : null;
    if (!value && qb && field.required) value = qb.value;
    const question = applicationQuestion(field, match);
    return {
      label: field.label,
      name: field.name,
      type: field.type,
      required: field.required,
      filled: matcher.filled(field),
      matched: Boolean((match || qb) && value),
      dataField: match?.dataField || (qb ? `qb:${qb.key}` : ""),
      confidence: match?.confidence || (qb ? 0.92 : 0),
      reviewRequired: Boolean(match && config.sensitiveFields.has(match.dataField)),
      fileKind: field.type === "file" ? (/resume|cv/i.test(field.label) ? "resume" : "document") : "",
      multiline: Boolean(field.multiline),
      maxLength: Number(field.maxLength || 0),
      applicationQuestion: question.detected,
      aiEligible: question.eligible,
      aiBlockedReason: question.blockedReason,
      questionId: stableQuestionId(`${location.href}|${field.name}|${field.label}`),
      frameUrl: location.href,
    };
  }

  async function scan({ identityId = "", announce = true } = {}) {
    const userProfile = await profile(identityId);
    const allFields = applicationPage() ? matcher.fields() : [];
    const fields = allFields.map((field) => fieldSummary(field, userProfile));
    const status = {
      success: true,
      platform: matcher.detectPlatform(),
      url: location.href,
      frameUrl: location.href,
      topFrame: window === window.top,
      applicationPage: applicationPage(),
      continueEnabled: userProfile?.autoFillEnabled !== false,
      totalFields: fields.filter((field) => field.type !== "file").length,
      filledFields: fields.filter((field) => field.type !== "file" && field.filled).length,
      matchedFields: fields.filter((field) => field.type !== "file" && field.matched).length,
      fileFields: fields.filter((field) => field.type === "file").length,
      fields,
    };
    const signature = JSON.stringify([status.url, status.totalFields, status.filledFields, status.matchedFields, status.fileFields]);
    if (announce && signature !== lastStatusSignature) {
      lastStatusSignature = signature;
      send({ type: "AUTOFILL_STATUS_CHANGED", status });
    }
    return { status, allFields, userProfile };
  }

  function dispatchEvents(element, previousValue = "") {
    if (element._valueTracker?.setValue) element._valueTracker.setValue(previousValue);
    try {
      element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: String(element.value || "") }));
    } catch (_) {
      element.dispatchEvent(new Event("input", { bubbles: true }));
    }
    element.dispatchEvent(new Event("change", { bubbles: true }));
    element.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
  }

  function setNativeValue(element, value) {
    const target = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
      ? element
      : element?.querySelector?.("input, textarea, select") || element;
    if (!target) return;
    const previous = target.value;
    const prototype = target instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : target instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : target instanceof HTMLInputElement
          ? HTMLInputElement.prototype
          : null;
    const descriptor = prototype ? Object.getOwnPropertyDescriptor(prototype, "value") : null;
    target.focus?.();
    if (descriptor?.set) descriptor.set.call(target, value);
    else if ("value" in target) target.value = value;
    else target.textContent = value;
    dispatchEvents(target, previous);
  }

  async function clickPromptOption(option) {
    if (!option) return false;
    const clickable = option.querySelector?.("[data-automation-id='promptLeafNode'], [role='radio'], input, label, span") || option;
    for (const target of new Set([clickable, option])) {
      for (const evtName of ["pointerdown", "mousedown", "mouseup", "click"]) {
        target.dispatchEvent(new MouseEvent(evtName, { bubbles: true, cancelable: true, view: window }));
      }
    }
    return true;
  }

  async function waitForPromptOptions(target, timeoutMs = 2600) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const options = matcher.queryDeep("[data-automation-id='promptOption'], [data-automation-id='menuItem'], [role='option'], [role='listbox'] li")
        .filter((opt) => opt.getAttribute("aria-disabled") !== "true");
      if (options.length) {
        const match = options.find((option) => {
          const optionText = normalized(option.textContent || "");
          return optionText && (optionText === target || optionText.includes(target) || target.includes(optionText));
        });
        if (match) return match;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    return null;
  }

  async function fillWorkdayPrompt(element, value, { fallbackOther = false, block = null } = {}) {
    const input = element instanceof HTMLInputElement ? element : element?.querySelector?.("input");
    if (!input || !value) return false;
    setNativeValue(input, value);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
    const match = await waitForPromptOptions(normalized(value), fallbackOther ? 2800 : 1800);
    if (match) {
      await clickPromptOption(match);
      dispatchEvents(input);
      return true;
    }
    if (fallbackOther) {
      setNativeValue(input, "Other");
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      const otherMatch = await waitForPromptOptions("other", 1000);
      if (otherMatch) {
        await clickPromptOption(otherMatch);
        dispatchEvents(input);
        await new Promise((r) => setTimeout(r, 350));
        const scope = block || input.closest("section, fieldset, [role='group']") || document;
        const otherInput = Array.from(scope.querySelectorAll("input[type='text'], input:not([type])"))
          .find((el) => el !== input && !el.disabled && !el.readOnly && /other|school\s*name/i.test(matcher.labelFor(el)));
        if (otherInput) setNativeValue(otherInput, value);
        return true;
      }
    }
    return false;
  }

  function findAddButtonNearHeading(section, headingRe, preferredPattern) {
    const heading = Array.from(section.querySelectorAll("h1, h2, h3, h4, div, span"))
      .find((el) => headingRe.test(String(el.textContent || "").trim()));
    if (!heading) return null;
    let scope = heading.parentElement;
    for (let depth = 0; scope && depth < 4; depth += 1, scope = scope.parentElement) {
      const btn = Array.from(scope.querySelectorAll("button"))
        .find((b) => !b.disabled && preferredPattern.test(String(b.textContent || "").trim()));
      if (btn) return btn;
    }
    return null;
  }

  function findAddButtonNearBlocks(section, blocks, preferredPattern, headingRe = null) {
    if (!blocks.length && headingRe) return findAddButtonNearHeading(section, headingRe, preferredPattern);
    const lastBlock = blocks[blocks.length - 1];
    let scope = lastBlock?.parentElement;
    for (let depth = 0; scope && depth < 4; depth += 1, scope = scope.parentElement) {
      const btn = Array.from(scope.querySelectorAll("button"))
        .find((b) => !b.disabled && preferredPattern.test(String(b.textContent || "").trim()));
      if (btn) return btn;
    }
    return Array.from(section.querySelectorAll("button"))
      .find((b) => !b.disabled && preferredPattern.test(String(b.textContent || "").trim()));
  }

  function normalized(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  async function fillCombobox(element, value) {
    element.focus();
    element.click();
    await new Promise((resolve) => setTimeout(resolve, 120));
    const target = normalized(value);
    const options = matcher.queryDeep("[role='option'], [role='listbox'] li, [data-value]").filter((option) => {
      const optionText = normalized(`${option.getAttribute("data-value") || ""} ${option.textContent || ""}`);
      return optionText === target || optionText.includes(target) || target.includes(optionText);
    });
    const option = options.find((item) => item.getAttribute("aria-disabled") !== "true");
    if (option) {
      option.click();
      dispatchEvents(element);
      return true;
    }
    if (element instanceof HTMLInputElement) {
      setNativeValue(element, value);
      return true;
    }
    return false;
  }

  function triggerPointerClick(target) {
    if (!target) return;
    ["pointerdown", "mousedown", "mouseup", "click"].forEach((type) => {
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    });
  }

  async function waitForComboboxOptions(timeoutMs = 320) {
    const selector = "[role='option'], [role='listbox'] li, [data-automation-id='promptOption'], .select__option, [role='listbox'] [data-value], [role='menu'] [data-value]";
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const items = matcher.queryDeep(selector).filter((item) => {
        const style = getComputedStyle(item);
        return style.display !== "none" && style.visibility !== "hidden" && item.getClientRects().length > 0;
      });
      if (items.length > 0) return items;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    return [];
  }

  async function fillComboboxSmart(element, value, synonyms = []) {
    const rawCandidates = [
      value,
      ...(Array.isArray(synonyms) ? synonyms : []),
      ...(config.dropdownMappings?.[normalized(value)] || []),
    ].filter(Boolean);
    const candidates = Array.from(new Set(rawCandidates.map((c) => normalized(c)).filter(Boolean)));
    if (!candidates.length) return false;

    const toggle = element.tagName === "INPUT"
      ? (element.closest(".select__control, [data-automation-id*='select' i]") || element.closest("[class*='select']:not([class*='value-container'])"))?.querySelector("button[aria-label*='Toggle' i], button[aria-label*='Open' i], button[aria-haspopup]")
      : null;

    element.focus();
    triggerPointerClick(toggle || element);
    let options = await waitForComboboxOptions(280);

    if (!options.length && element.tagName === "INPUT") {
      const searchTerms = Array.from(new Set([value, ...(Array.isArray(synonyms) ? synonyms : [])].map((s) => String(s || "").trim()).filter(Boolean)));
      for (const term of searchTerms.slice(0, 3)) {
        setNativeValue(element, term);
        element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
        element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        options = await waitForComboboxOptions(320);
        if (options.length) break;
      }
    }

    let bestOption = null;
    let bestScore = 0;
    for (const item of options) {
      const optionText = normalized(item.textContent || item.getAttribute("data-value") || "");
      if (!optionText) continue;
      for (const cand of candidates) {
        let score = 0;
        if (optionText === cand) score = 100;
        else if (optionText.startsWith(cand) || cand.startsWith(optionText)) score = 85;
        else if (optionText.includes(cand) || cand.includes(optionText)) score = 70;
        if (score > bestScore) {
          bestScore = score;
          bestOption = item;
        }
      }
    }

    if (!bestOption || bestScore < 70) {
      element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      return false;
    }

    triggerPointerClick(bestOption);
    bestOption.click();
    return true;
  }

  async function fillField(field, value, overwriteExisting = false, synonyms = []) {
    const element = field.element;
    if (!element || !value || (!overwriteExisting && matcher.filled(field))) return false;

    if (field.type === "text") {
      if (element.isContentEditable) {
        element.focus();
        element.textContent = value;
        dispatchEvents(element);
      } else {
        setNativeValue(element, value);
      }
    } else if (field.type === "select") {
      const matchedVal = matcher.optionValue ? matcher.optionValue(field, value, synonyms) : "";
      let option = matchedVal
        ? Array.from(element.options).find((item) => item.value === matchedVal)
        : null;
      if (!option) {
        const candidates = Array.from(new Set([value, ...(synonyms || [])].map((c) => normalized(c)).filter(Boolean)));
        option = Array.from(element.options).find((item) => {
          if (/^(choose|choose an option|select|select one|select a value|select an option|please select|make a selection|not specified|pick|-+\s*select.*-+|-+\s*make a selection\s*-+|--.*--|none selected)$/i.test(String(item.textContent || "").trim())) return false;
          const candidate = normalized(`${item.value} ${item.textContent}`);
          return candidates.some((target) => candidate === target || candidate.includes(target) || target.includes(candidate));
        });
      }
      if (!option) return false;
      const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
      descriptor?.set ? descriptor.set.call(element, option.value) : (element.value = option.value);
      dispatchEvents(element);
    } else if (field.type === "combobox") {
      const ok = await fillComboboxSmart(element, value, synonyms);
      if (!ok) return false;
    } else if (field.type === "radio") {
      const candidates = Array.from(new Set([value, ...(synonyms || [])].map((c) => normalized(c)).filter(Boolean)));
      const group = element.closest("[role='radiogroup'], fieldset");
      const radioPool = element.type === "radio" && element.name
        ? matcher.queryDeep("input[type='radio']").filter((item) => item.name === element.name)
        : (group ? Array.from(group.querySelectorAll("[role='radio'], input[type='radio']")) : [element]);
      const option = radioPool.find((item) => {
        const candidate = normalized(`${item.getAttribute("data-value") || item.value || ""} ${matcher.labelFor(item)} ${item.textContent || ""}`);
        return candidates.some((target) => candidate === target || candidate.includes(target) || target.includes(candidate));
      });
      if (!option) return false;
      if (option.getAttribute("role") === "radio") {
        triggerPointerClick(option);
      } else {
        if (!option.checked) option.click();
        dispatchEvents(option);
      }
    } else if (field.type === "checkbox") {
      const desired = ["true", "yes", "1", "checked", "i agree", "accept"].includes(normalized(value));
      if (element.checked !== desired) element.click();
      dispatchEvents(element);
    } else {
      return false;
    }
    element.dataset.resumeAutofill = "filled";
    element.style.outline = "2px solid #0ca678";
    element.style.outlineOffset = "1px";
    return true;
  }

  const QUESTION_DATA_FIELDS = new Set([
    "workAuthorization",
    "sponsorshipRequired",
    "workAuthExpiration",
    "j1Visa",
    "previousWorker",
    "phoneDeviceType",
    "relocationWilling",
    "noticePeriod",
    "yearsOfExperience",
    "highestDegree",
    "veteranStatus",
    "disabilityStatus",
    "reasonForLeaving",
    "currentDate",
    "howDidYouHear",
    "salaryExpectation",
    "startDate",
    "availability",
    "gender",
    "race",
    "hispanicLatino",
  ]);

  async function fill({
    identityId = "",
    automatic = false,
    approved = false,
    safeOnly = true,
    overwriteExisting = false,
    mandatoryQuestionsOnly = true,
  } = {}) {
    if (!approved) {
      return {
        success: false,
        error: "Confirm this application before filling it.",
        filledCount: 0,
        skippedCount: 0,
      };
    }
    const { allFields, userProfile } = await scan({ identityId, announce: false });
    if (!userProfile) return { success: false, error: "The local resume profile is unavailable.", filledCount: 0, skippedCount: 0 };
    let filledCount = 0;
    let skippedCount = 0;
    const errors = [];
    for (const field of allFields) {
      if (field.type === "file") continue;
      if (automatic && (userEditedElements.has(field.element) || autoFilledElements.has(field.element))) continue;
      if (!overwriteExisting && matcher.filled(field)) continue;
      const match = matcher.matchField(field, userProfile);
      let value = match && match.confidence >= 0.6 ? matcher.valueFor(field, userProfile, match.dataField) : "";
      const qb = matcher.resolveQuestionBankMatch ? matcher.resolveQuestionBankMatch(field, userProfile) : null;
      const synonyms = qb?.synonyms || [];
      const isQuestion = Boolean(
        (!match && qb)
        || (match && (QUESTION_DATA_FIELDS.has(match.dataField) || match.dataField.startsWith("custom:")))
      );
      if (mandatoryQuestionsOnly && isQuestion && !field.required) {
        skippedCount += 1;
        continue;
      }
      let qbSensitive = false;
      if (!value && qb) {
        value = qb.value;
        qbSensitive = ["eeo_gender", "eeo_hispanic_latino", "eeo_race_ethnicity", "eeo_veteran", "eeo_disability"].includes(qb.key);
      }
      if (!value) {
        skippedCount += 1;
        continue;
      }
      if (match && safeOnly && config.sensitiveFields.has(match.dataField)) {
        skippedCount += 1;
        continue;
      }
      if (safeOnly && qbSensitive) {
        skippedCount += 1;
        continue;
      }
      try {
        if (await fillField(field, value, overwriteExisting, synonyms)) {
          autoFilledElements.add(field.element);
          filledCount += 1;
        } else {
          skippedCount += 1;
        }
      } catch (error) {
        errors.push(`${field.label}: ${error.message}`);
      }
      await new Promise((resolve) => setTimeout(resolve, automatic ? 45 : 70));
    }
    const { status } = await scan({ identityId, announce: true });
    return { success: filledCount > 0, filledCount, skippedCount, errors, status };
  }

  async function fillSingle({
    identityId = "",
    approved = false,
    fieldName = "",
    fieldLabel = "",
    overwriteExisting = true,
  } = {}) {
    if (!approved) return { success: false, error: "Confirm this application before filling it." };
    const { allFields, userProfile } = await scan({ identityId, announce: false });
    if (!userProfile) return { success: false, error: "The local resume profile is unavailable." };
    const target = allFields.find((field) => field.type !== "file" && ((fieldName && field.name === fieldName) || (fieldLabel && field.label === fieldLabel)));
    if (!target) return { success: false, error: "Field not found on this page." };
    if (!overwriteExisting && matcher.filled(target)) return { success: false, skipped: true };
    const match = matcher.matchField(target, userProfile);
    const value = match ? matcher.valueFor(target, userProfile, match.dataField) : "";
    if (!match || !value) return { success: false, error: `No saved value matched "${target.label}".` };
    const ok = await fillField(target, value);
    const { status } = await scan({ identityId, announce: true });
    return { success: ok, filledCount: ok ? 1 : 0, status };
  }

  function decodeBase64(value) {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }

  function pickResumeUploadField(fileFields) {
    const hay = (field) => `${field.label} ${field.fileContext || ""} ${field.name} ${field.accept}`.toLowerCase();
    const autofillField = fileFields.find((field) => /autofill|parse|import.*resume|upload.*autofill/i.test(hay(field)));
    if (autofillField) return { field: autofillField, kind: "autofill" };
    const resumeField = fileFields.find((field) => /resume|cv|curriculum/i.test(hay(field)));
    if (resumeField) return { field: resumeField, kind: "resume" };
    const pdfField = fileFields.find((field) => /pdf|doc/i.test(field.accept || ""));
    return pdfField ? { field: pdfField, kind: "resume" } : { field: fileFields[0] || null, kind: "resume" };
  }

  async function attachResume(message) {
    const fileFields = matcher.fields().filter((field) => field.type === "file");
    const { field, kind } = pickResumeUploadField(fileFields);
    if (!field) return { success: false, error: "No resume file field was found in this frame." };
    const file = new File([decodeBase64(message.base64)], message.filename || "resume.pdf", { type: message.mimeType || "application/pdf" });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    if (field.isDropZone || field.element.tagName !== "INPUT") {
      const nestedInput = field.element.querySelector("input[type='file']") || document.querySelector("input[type='file'][data-automation-id*='file-upload' i], input[type='file']");
      if (nestedInput) {
        nestedInput.files = transfer.files;
        dispatchEvents(nestedInput);
      } else {
        for (const eventName of ["dragenter", "dragover", "drop"]) {
          const evt = new DragEvent(eventName, { bubbles: true, cancelable: true, dataTransfer: transfer });
          field.element.dispatchEvent(evt);
        }
      }
    } else {
      field.element.files = transfer.files;
      dispatchEvents(field.element);
    }
    field.element.dataset.resumeAutofill = kind;
    field.element.style.outline = "2px solid #0ca678";
    return { success: true, filename: file.name, targetKind: kind };
  }

  function parseMonthYearRange(datesText) {
    const months = {
      jan: "01", january: "01", feb: "02", february: "02", mar: "03", march: "03",
      apr: "04", april: "04", may: "05", jun: "06", june: "06", jul: "07", july: "07",
      aug: "08", august: "08", sep: "09", sept: "09", september: "09",
      oct: "10", october: "10", nov: "11", november: "11", dec: "12", december: "12",
    };
    const raw = String(datesText || "").trim();
    const parts = raw.split(/\s*[–—-]\s*|\s+to\s+/i);
    const parsePart = (part) => {
      if (!part) return { month: "", year: "", current: false };
      if (/present|current|now/i.test(part)) return { month: "", year: "", current: true };
      const ym = part.match(/\b(20\d{2}|19\d{2})\b/);
      const mm = part.match(/\b([a-zA-Z]+)\b/);
      const mKey = mm ? mm[1].toLowerCase() : "";
      return { month: months[mKey] || "", year: ym ? ym[1] : "", current: false };
    };
    const start = parsePart(parts[0] || "");
    const end = parsePart(parts[1] || "");
    return { startMonth: start.month, startYear: start.year, endMonth: end.month, endYear: end.year, current: end.current };
  }

  async function fillWorkdayExperience({ experience = [], overwriteExisting = false, onlyIndex = null } = {}) {
    const section = document.querySelector("[data-automation-id='workExperience-section']") || document.body;
    const findBlockForTitleInput = (inputEl) => {
      let node = inputEl.parentElement;
      for (let depth = 0; node && depth < 8; depth += 1, node = node.parentElement) {
        const text = String(node.textContent || "");
        const hasCompany = Boolean(node.querySelector("[data-automation-id='company']")) || /\bCompany\b/i.test(text);
        const hasDesc = Boolean(node.querySelector("textarea, [data-automation-id='roleDescription']"));
        if (hasCompany && hasDesc && node.querySelectorAll("textarea").length === 1) return node;
      }
      return inputEl.closest("section, fieldset, [role='group']") || inputEl.parentElement?.parentElement?.parentElement;
    };
    const getBlocks = () => {
      const byAuto = Array.from(section.querySelectorAll("[data-automation-id^='workExperience-']"))
        .filter((el) => el.querySelector("[data-automation-id='jobTitle'], [data-automation-id='company'], input"));
      if (byAuto.length) return byAuto;
      const titleFields = matcher.fields().filter((f) => f.type !== "file" && (/^job\s*title\b/i.test(f.label) || /jobTitle/i.test(f.name)));
      const seenBlocks = [];
      for (const tf of titleFields) {
        const blk = findBlockForTitleInput(tf.element);
        if (blk && !seenBlocks.includes(blk)) seenBlocks.push(blk);
      }
      return seenBlocks;
    };
    let blocks = getBlocks();
    while (blocks.length < experience.length) {
      const addBtn = findAddButtonNearBlocks(section, blocks, /^(add|add another|add experience)$/i, /^Work Experience$/i);
      if (!addBtn) break;
      addBtn.click();
      await new Promise((r) => setTimeout(r, 450));
      const nextBlocks = getBlocks();
      if (nextBlocks.length <= blocks.length) break;
      blocks = nextBlocks;
    }
    if (!blocks.length) return { success: false, filledCount: 0, error: "Workday My Experience blocks not found on this step." };
    const findInputByLabel = (block, labelRe) => {
      const controls = Array.from(block.querySelectorAll("input, textarea")).filter((el) => !el.disabled && !el.readOnly);
      return controls.find((el) => labelRe.test(matcher.labelFor(el)));
    };
    let filledCount = 0;
    for (let i = 0; i < Math.min(blocks.length, experience.length); i += 1) {
      if (Number.isInteger(onlyIndex) && onlyIndex >= 0 && i !== onlyIndex) continue;
      const block = blocks[i];
      const item = experience[i];
      const parsedDates = parseMonthYearRange(item.dates);
      const setBox = (sel, labelRe, val) => {
        const el = (sel ? block.querySelector(sel) : null) || findInputByLabel(block, labelRe);
        if (!el || !val) return false;
        if (!overwriteExisting && String(el.value || "").trim()) return false;
        setNativeValue(el, val);
        return true;
      };
      if (setBox("[data-automation-id='jobTitle']", /^job\s*title/i, item.title)) filledCount += 1;
      if (setBox("[data-automation-id='company']", /^company/i, item.company)) filledCount += 1;
      if (setBox("[data-automation-id='location']", /^location/i, item.location)) filledCount += 1;
      const curBox = block.querySelector("[data-automation-id='currentlyWorkHere'] input[type='checkbox'], input[data-automation-id='currentlyWorkHere']")
        || findInputByLabel(block, /currently\s+work\s+here/i);
      if (curBox && Boolean(curBox.checked) !== parsedDates.current) {
        curBox.click();
        await new Promise((r) => setTimeout(r, 120));
      }
      const monthInputs = Array.from(block.querySelectorAll(
        "[data-automation-id='dateSectionMonth-input'], [data-automation-id='startDate-month'] input, [data-automation-id='endDate-month'] input, input[aria-label*='Month' i], input[placeholder='MM']"
      ));
      const yearInputs = Array.from(block.querySelectorAll(
        "[data-automation-id='dateSectionYear-input'], [data-automation-id='startDate-year'] input, [data-automation-id='endDate-year'] input, input[aria-label*='Year' i], input[placeholder='YYYY']"
      ));
      if (monthInputs.length && yearInputs.length) {
        if (parsedDates.startMonth) { setNativeValue(monthInputs[0], parsedDates.startMonth); filledCount += 1; }
        if (parsedDates.startYear) { setNativeValue(yearInputs[0], parsedDates.startYear); filledCount += 1; }
        if (!parsedDates.current && monthInputs[1] && yearInputs[1]) {
          if (parsedDates.endMonth) { setNativeValue(monthInputs[1], parsedDates.endMonth); filledCount += 1; }
          if (parsedDates.endYear) { setNativeValue(yearInputs[1], parsedDates.endYear); filledCount += 1; }
        }
      } else {
        const startCombined = block.querySelector("[data-automation-id*='startDate' i] input")
          || findInputByLabel(block, /^from\b/i);
        if (startCombined && parsedDates.startMonth && parsedDates.startYear) {
          setNativeValue(startCombined, `${parsedDates.startMonth}/${parsedDates.startYear}`);
          filledCount += 1;
        }
        if (!parsedDates.current) {
          const endCombined = block.querySelector("[data-automation-id*='endDate' i] input")
            || findInputByLabel(block, /^to\b/i);
          if (endCombined && parsedDates.endMonth && parsedDates.endYear) {
            setNativeValue(endCombined, `${parsedDates.endMonth}/${parsedDates.endYear}`);
            filledCount += 1;
          }
        }
      }
      const bulletsText = Array.isArray(item.bullets) ? item.bullets.map((b) => `• ${b}`).join("\n") : "";
      if (setBox("[data-automation-id='roleDescription'], textarea", /^role\s*description/i, bulletsText)) filledCount += 1;
    }
    return { success: filledCount > 0, filledCount };
  }

  function parseDegreeParts(degreeText) {
    const raw = String(degreeText || "").trim();
    const parts = raw.split(/\s+in\s+/i);
    const deg = parts[0] || raw;
    const field = parts.slice(1).join(" in ").trim() || "";
    let level = deg;
    if (/master/i.test(deg)) level = "Master";
    else if (/bachelor/i.test(deg)) level = "Bachelor";
    else if (/ph\.?d|doctor/i.test(deg)) level = "Doctorate";
    return { raw, level, field };
  }

  async function fillWorkdayEducation({ education = [], overwriteExisting = true } = {}) {
    const section = document.querySelector("[data-automation-id='education-section']") || document.body;
    const findBlockForSchoolInput = (inputEl) => {
      let node = inputEl.parentElement;
      for (let depth = 0; node && depth < 8; depth += 1, node = node.parentElement) {
        const txt = String(node.textContent || "");
        if ((node.querySelector("[data-automation-id='degree'], [data-automation-id='fieldOfStudy']") || /\bDegree\b/i.test(txt)) &&
            node.querySelectorAll("[data-automation-id='school'], input[aria-label*='School' i]").length <= 1) {
          return node;
        }
      }
      return inputEl.closest("section, fieldset, [role='group']") || inputEl.parentElement?.parentElement?.parentElement;
    };
    const getBlocks = () => {
      const byAuto = Array.from(section.querySelectorAll("[data-automation-id^='education-']"))
        .filter((el) => el.querySelector("[data-automation-id='school'], [data-automation-id='degree'], input"));
      if (byAuto.length) return byAuto;
      const schoolFields = matcher.fields().filter((f) => f.type !== "file" && (/school|university|institution/i.test(f.label) || /school/i.test(f.name)));
      const seen = [];
      for (const sf of schoolFields) {
        const blk = findBlockForSchoolInput(sf.element);
        if (blk && !seen.includes(blk)) seen.push(blk);
      }
      return seen;
    };
    let blocks = getBlocks();
    while (blocks.length < education.length) {
      const addBtn = findAddButtonNearBlocks(section, blocks, /^(add|add another|add education)$/i, /^Education$/i);
      if (!addBtn) break;
      addBtn.click();
      await new Promise((r) => setTimeout(r, 450));
      const nextBlocks = getBlocks();
      if (nextBlocks.length <= blocks.length) break;
      blocks = nextBlocks;
    }
    if (!blocks.length) return { success: false, filledCount: 0, error: "Workday Education blocks not found on this step." };
    let filledCount = 0;
    for (let i = 0; i < Math.min(blocks.length, education.length); i += 1) {
      const block = blocks[i];
      const item = education[i];
      const deg = parseDegreeParts(item.degree);
      const parsedDates = parseMonthYearRange(item.dates);
      const findControl = (sel, labelRe) => {
        const el = sel ? block.querySelector(sel) : null;
        if (el) return el;
        return Array.from(block.querySelectorAll("input, textarea, select, [role='combobox'], button[aria-haspopup='listbox']"))
          .find((c) => !c.disabled && labelRe.test(matcher.labelFor(c)));
      };
      const schoolEl = findControl("[data-automation-id='school'] input, [data-automation-id='school']", /school|university|institution/i);
      if (schoolEl && item.institution && (overwriteExisting || !String(schoolEl.value || "").trim())) {
        if (await fillWorkdayPrompt(schoolEl, item.institution, { fallbackOther: true, block })) filledCount += 1;
      }
      const degreeEl = findControl("[data-automation-id='degree'], button[aria-haspopup='listbox']", /^degree\b/i);
      if (degreeEl && deg.level) {
        if (degreeEl.tagName === "SELECT" || degreeEl.getAttribute("role") === "combobox" || degreeEl.getAttribute("aria-haspopup") === "listbox") {
          if (await fillCombobox(degreeEl, deg.level)) filledCount += 1;
        } else {
          setNativeValue(degreeEl, deg.raw);
          filledCount += 1;
        }
      }
      const fieldEl = findControl("[data-automation-id='fieldOfStudy'] input, [data-automation-id='fieldOfStudy']", /field\s*of\s*study|major/i);
      if (fieldEl && deg.field && (overwriteExisting || !String(fieldEl.value || "").trim())) {
        if (await fillWorkdayPrompt(fieldEl, deg.field)) filledCount += 1;
      }
      const yearInputs = Array.from(block.querySelectorAll(
        "input[data-automation-id='dateSectionYear-input'], input[aria-label*='Year' i], input[placeholder='YYYY']"
      )).filter((el) => !el.disabled && !el.readOnly);
      const monthInputs = Array.from(block.querySelectorAll(
        "input[data-automation-id='dateSectionMonth-input'], input[aria-label*='Month' i], input[placeholder='MM']"
      )).filter((el) => !el.disabled && !el.readOnly);
      if (yearInputs[0] && parsedDates.startYear) { setNativeValue(yearInputs[0], parsedDates.startYear); filledCount += 1; }
      if (yearInputs[1] && parsedDates.endYear) { setNativeValue(yearInputs[1], parsedDates.endYear); filledCount += 1; }
      if (monthInputs[0] && parsedDates.startMonth) { setNativeValue(monthInputs[0], parsedDates.startMonth); filledCount += 1; }
      if (monthInputs[1] && parsedDates.endMonth) { setNativeValue(monthInputs[1], parsedDates.endMonth); filledCount += 1; }
    }
    return { success: filledCount > 0, filledCount };
  }

  async function fillWorkdayAuth({ email = "", password = "" } = {}) {
    let filledCount = 0;
    const isHoneypot = (el) => /robots|human|honeypot/i.test(
      `${matcher.labelFor(el)} ${el.getAttribute("aria-label") || ""} ${el.name || ""} ${el.id || ""}`
    );
    const emailSelectors = [
      "input#primary-email-0",
      "input[name='primary-email']",
      "input#email[name='css_loginName']",
      "input[data-automation-id='email']",
      "input[data-automation-id*='email' i]",
      "input[type='email']",
      "input[aria-label*='email' i]",
      "input[placeholder*='email' i]",
      "input[autocomplete='email']",
      "input[autocomplete='username']",
      "input[name*='email' i]",
      "input[id*='email' i]",
      "input[id*='Login']",
      "input[name*='Login']",
      "input[id*='userName']",
    ].join(", ");
    const emailInputs = Array.from(document.querySelectorAll(emailSelectors))
      .filter((el) => !el.disabled && !el.readOnly && !isHoneypot(el));
    for (const el of emailInputs) {
      if (email) {
        setNativeValue(el, email);
        filledCount += 1;
      }
    }
    const passwordInputs = Array.from(document.querySelectorAll(
      "input[type='password'], input[data-automation-id='password'], input[data-automation-id='verifyPassword'], input[id*='Password'], input[name*='Password']"
    )).filter((el) => !el.disabled && !el.readOnly && !isHoneypot(el));
    if (passwordInputs.length && !password) {
      return { success: filledCount > 0, filledCount, needsPassword: true };
    }
    for (const el of passwordInputs) {
      if (password) {
        setNativeValue(el, password);
        filledCount += 1;
      }
    }
    const consentSelectors = [
      "input#accept_gdpr[type='checkbox']",
      "input#legal-disclaimer-checkbox[type='checkbox']",
      "input[type='checkbox'][data-automation-id*='createAccount' i]",
      "input[type='checkbox'][data-automation-id*='agreement' i]",
      "input[type='checkbox'][data-automation-id*='consent' i]",
    ].join(", ");
    for (const consentBox of document.querySelectorAll(consentSelectors)) {
      if (!consentBox.disabled && !consentBox.checked) {
        consentBox.click();
        if (!consentBox.checked) {
          const lbl = consentBox.id ? document.querySelector(`label[for="${CSS.escape(consentBox.id)}"]`) : null;
          lbl?.click();
        }
        filledCount += 1;
      }
    }
    if (!filledCount) return { success: false, filledCount: 0, error: "No sign-in or email gate fields found on this page." };
    return { success: true, filledCount };
  }

  async function maybeAutoFill() {
    const { status, allFields, userProfile } = await scan({ announce: true });
    if (!status.applicationPage || !allFields.length || userProfile?.autoFillEnabled === false) return;
    const approvalResponse = await send({ type: "AUTOFILL_GET_APPROVAL" });
    const approval = approvalResponse?.success ? approvalResponse.approval : null;
    if (approval?.mode !== "application") return;
    const signature = fieldSignature(allFields);
    if (signature === lastAutoFillSignature) return;
    lastAutoFillSignature = signature;
    await fill({
      identityId: approval.identityId || userProfile.identityId,
      automatic: true,
      approved: true,
      safeOnly: true,
    });
  }

  function scheduleScan(delay = 450) {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => maybeAutoFill().catch(() => {}), delay);
  }

  function detectPageStep(allFields) {
    const bodyText = String(document.body?.innerText || "").slice(0, 6000).toLowerCase();
    const hasPw = document.querySelectorAll("input[type='password']").length;
    if (hasPw >= 2 || /create\s+account/i.test(bodyText) && hasPw >= 1) return "create_account";
    if (hasPw === 1) return "sign_in";
    if (/\/apply\/email\b/i.test(location.href) || (allFields.length <= 3 && allFields.some((f) => f.type === "text" && /email/i.test(f.label)))) return "email_gate";
    if (/verification\s+code|security\s+code|one[- ]time\s+passcode/i.test(bodyText)) return "otp";
    if (document.querySelector("[data-automation-id='workExperience-section'], [data-automation-id='education-section']") || /\bwork experience\b.*\beducation\b/is.test(bodyText)) return "my_experience";
    if (/autofill with resume/i.test(bodyText) && allFields.some((f) => f.type === "file")) return "resume_autofill";
    if (/\bmy information\b/i.test(bodyText)) return "my_information";
    if (/\bvoluntary disclosures\b|\bself[- ]identify\b/i.test(bodyText)) return "voluntary_disclosures";
    if (/\breview\b/i.test(document.querySelector("h1, h2")?.textContent || "")) return "review";
    if (/\bapplication questions\b/i.test(bodyText)) return "application_questions";
    return "application";
  }

  function detectCaptchaPresent() {
    return Boolean(document.querySelector(
      "div#h-captcha, div.h-captcha, div.grecaptcha-badge, iframe[src*='recaptcha' i], iframe[src*='hcaptcha' i], [class*='cf-turnstile' i]"
    ));
  }

  async function getPageState({ identityId = "", mandatoryOnly = true } = {}) {
    const { allFields, userProfile } = await scan({ identityId, announce: false });
    const isHoneypot = (f) => /robots|human|honeypot/i.test(`${f.label} ${f.name}`);
    const screeningQuestions = [];
    const fileFields = [];
    for (let i = 0; i < allFields.length; i += 1) {
      const f = allFields[i];
      if (isHoneypot(f)) continue;
      if (f.type === "file") {
        fileFields.push({
          id: f.name || `file_${i}`,
          label: f.label,
          isAutofillUpload: /autofill|parse|import.*resume/i.test(`${f.label} ${f.fileContext || ""} ${f.name}`),
        });
        continue;
      }
      const filled = matcher.filled(f);
      if (!filled && (!mandatoryOnly || f.required)) {
        screeningQuestions.push({
          id: f.name || stableQuestionId(`${f.label}|${i}`),
          label: f.label,
          type: f.type,
          required: Boolean(f.required),
          options: (f.options || []).map((o) => o.label).filter(Boolean).slice(0, 40),
        });
      }
    }
    return {
      success: true,
      platform: matcher.detectPlatform(),
      url: location.href,
      title: document.title,
      step: detectPageStep(allFields),
      captchaPresent: detectCaptchaPresent(),
      hasProfile: Boolean(userProfile),
      fileFields,
      screeningQuestions,
    };
  }

  async function fillAnswers({ answers = [], overwriteExisting = false } = {}) {
    const allFields = matcher.fields();
    let filledCount = 0;
    const errors = [];
    for (const ans of answers) {
      const val = String(ans?.value ?? "").trim();
      if (!val) continue;
      const target = allFields.find((f, i) => {
        const fid = f.name || stableQuestionId(`${f.label}|${i}`);
        return (ans.id && fid === ans.id) || (ans.label && normalized(f.label) === normalized(ans.label));
      });
      if (!target) continue;
      try {
        if (await fillField(target, val, overwriteExisting, ans.synonyms || [])) filledCount += 1;
      } catch (err) {
        errors.push(`${target.label}: ${err.message}`);
      }
    }
    await scan({ announce: true });
    return { success: filledCount > 0, filledCount, errors };
  }

  function handleMessage(message, _sender, sendResponse) {
    let operation = null;
    if (message?.type === "AUTOFILL_SCAN_FRAME") operation = scan({ identityId: message.identityId, announce: false }).then(({ status }) => status);
    if (message?.type === "AUTOFILL_FILL_FRAME") {
      operation = fill({
        identityId: message.identityId,
        automatic: Boolean(message.automatic),
        approved: Boolean(message.approved),
        safeOnly: message.safeOnly !== false,
        overwriteExisting: Boolean(message.overwriteExisting),
      });
    }
    if (message?.type === "AUTOFILL_FILL_FIELD") {
      operation = fillSingle({
        identityId: message.identityId,
        approved: Boolean(message.approved),
        fieldName: message.fieldName || "",
        fieldLabel: message.fieldLabel || "",
        overwriteExisting: message.overwriteExisting !== false,
      });
    }
    if (message?.type === "AUTOFILL_APPROVAL_CHANGED") {
      lastAutoFillSignature = "";
      scheduleScan(100);
      sendResponse({ success: true });
      return false;
    }
    if (message?.type === "AUTOFILL_ATTACH_FRAME") operation = attachResume(message);
    if (message?.type === "AUTOFILL_FILL_WORKDAY_EXPERIENCE") operation = fillWorkdayExperience(message);
    if (message?.type === "AUTOFILL_FILL_WORKDAY_EDUCATION") operation = fillWorkdayEducation(message);
    if (message?.type === "AUTOFILL_FILL_WORKDAY_AUTH") operation = fillWorkdayAuth(message);
    if (message?.type === "AUTOFILL_GET_PAGE_STATE") operation = getPageState({ identityId: message.identityId });
    if (message?.type === "AUTOFILL_FILL_ANSWERS") operation = fillAnswers({ answers: message.answers, overwriteExisting: Boolean(message.overwriteExisting) });
    if (!operation) return false;
    operation.then(sendResponse).catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  function shutdown() {
    stopped = true;
    clearTimeout(scanTimer);
    observer?.disconnect();
    document.removeEventListener("input", markUserEdited, true);
    document.removeEventListener("change", markUserEdited, true);
    try { chrome.runtime.onMessage.removeListener(handleMessage); } catch (_) {}
  }

  globalThis.__resumeAutofillLifecycle = { version, runtimeId, isActive: runtimeAvailable, shutdown };
  chrome.runtime.onMessage.addListener(handleMessage);
  document.addEventListener("input", markUserEdited, true);
  document.addEventListener("change", markUserEdited, true);
  observer = new MutationObserver(() => scheduleScan(500));
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("popstate", () => { lastAutoFillSignature = ""; scheduleScan(250); });
  scheduleScan(300);
})();
