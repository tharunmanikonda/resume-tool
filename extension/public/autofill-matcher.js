(() => {
  const config = globalThis.ResumeAutofillConfig;

  function detectPlatform() {
    const host = location.hostname.toLowerCase();
    for (const [platform, suffixes] of Object.entries(config.platformHosts)) {
      if (suffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) return platform;
    }
    return "generic";
  }

  function rootsFrom(root = document) {
    const roots = [root];
    const visit = (scope) => {
      scope.querySelectorAll?.("*").forEach((element) => {
        if (element.shadowRoot && !roots.includes(element.shadowRoot)) {
          roots.push(element.shadowRoot);
          visit(element.shadowRoot);
        }
      });
    };
    visit(root);
    return roots;
  }

  function queryDeep(selector) {
    const results = [];
    const seen = new Set();
    for (const root of rootsFrom()) {
      root.querySelectorAll(selector).forEach((element) => {
        if (!seen.has(element)) {
          seen.add(element);
          results.push(element);
        }
      });
    }
    return results;
  }

  function text(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function visible(element) {
    if (!element || element.disabled || element.readOnly || element.type === "hidden") return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && !element.closest("[aria-hidden='true']");
  }

  const PLACEHOLDER_OPTION_RE = /^(choose|choose an option|select|select one|select one required|select a value|select an option|please select|make a selection|not specified|pick|-+\s*select.*-+|-+\s*make a selection\s*-+|--.*--|none selected)$/i;

  function isGenericWidgetLabel(value) {
    return /^(select|select one|select one required|select a value|select an option|choose|choose an option|please select|required|search|--.*--|month|day|year)$/i.test(text(value));
  }

  function cleanWidgetLabel(value) {
    return text(value).replace(/\s*(select one(\s+required)?|choose\s+one(\s+required)?|select\s+a\s+value)\s*$/i, "").trim();
  }

  function labelFor(element) {
    const labelledBy = text(element.getAttribute("aria-labelledby"));
    if (labelledBy) {
      const value = cleanWidgetLabel(labelledBy.split(/\s+/).map((id) => text(document.getElementById(id)?.textContent)).filter(Boolean).join(" "));
      if (value && !isGenericWidgetLabel(value)) return value;
    }
    const aria = cleanWidgetLabel(element.getAttribute("aria-label"));
    if (aria && !isGenericWidgetLabel(aria)) return aria;
    if (element.id) {
      for (const root of rootsFrom(element.getRootNode())) {
        const label = root.querySelector?.(`label[for="${CSS.escape(element.id)}"]`);
        if (text(label?.textContent) && !isGenericWidgetLabel(label?.textContent)) return text(label.textContent);
      }
    }
    const wrapping = element.closest("label");
    if (text(wrapping?.textContent) && !isGenericWidgetLabel(wrapping?.textContent)) return text(wrapping.textContent);
    const formField = element.closest("[data-automation-id^='formField' i], [data-automation-id*='formField' i]");
    if (formField) {
      const ffLabel = formField.querySelector("label, legend, [data-automation-id='fieldLabel'], [data-automation-id*='label']");
      if (text(ffLabel?.textContent) && !isGenericWidgetLabel(ffLabel?.textContent)) return text(ffLabel.textContent);
    }
    let parent = element.parentElement;
    for (let depth = 0; parent && depth < 6; depth += 1, parent = parent.parentElement) {
      const label = parent.querySelector?.(":scope > label, :scope > legend, :scope > [data-automation-id*='label'], :scope > [class*='label']");
      if (text(label?.textContent) && !isGenericWidgetLabel(label?.textContent)) return text(label.textContent);
    }
    return text(aria || element.placeholder || element.getAttribute("aria-placeholder") || element.name || element.id || element.getAttribute("data-automation-id") || "Field");
  }

  function optionsFor(element) {
    if (element.tagName === "SELECT") return Array.from(element.options).map((option) => ({ value: option.value, label: text(option.textContent) }));
    if (element.type === "radio" || element.getAttribute("role") === "radio") {
      if (element.type === "radio" && element.name) {
        return queryDeep("input[type='radio']").filter((item) => item.name === element.name).map((item) => ({ value: item.value, label: labelFor(item) }));
      }
      const group = element.closest("[role='radiogroup'], fieldset");
      if (group) {
        return Array.from(group.querySelectorAll("[role='radio'], input[type='radio']")).map((item) => ({ value: text(item.getAttribute("data-value") || item.value || item.textContent), label: labelFor(item) || text(item.textContent) }));
      }
    }
    const controls = text(element.getAttribute("aria-controls"));
    const owner = controls ? document.getElementById(controls) : null;
    return owner ? Array.from(owner.querySelectorAll("[role='option']")).map((option) => ({ value: text(option.getAttribute("data-value") || option.textContent), label: text(option.textContent) })) : [];
  }

  function radioGroupLabelFor(element) {
    const group = element.closest("fieldset, [role='radiogroup']");
    if (group) {
      const groupLabelledBy = text(group.getAttribute("aria-labelledby"));
      if (groupLabelledBy) {
        const val = groupLabelledBy.split(/\s+/).map((id) => text(document.getElementById(id)?.textContent)).filter(Boolean).join(" ");
        if (val) return val;
      }
      const groupAria = text(group.getAttribute("aria-label"));
      if (groupAria) return groupAria;
      const legend = group.querySelector("legend, [data-automation-id*='label'], h3, h4, p");
      if (text(legend?.textContent)) return text(legend.textContent);
    }
    return labelFor(element);
  }

  function typeFor(element) {
    if (element.type === "file") return "file";
    if (element.type === "radio" || element.getAttribute("role") === "radio") return "radio";
    if (element.type === "checkbox") return "checkbox";
    if (element.tagName === "SELECT") return "select";
    if (element.getAttribute("role") === "combobox" || (element.tagName === "BUTTON" && element.getAttribute("aria-haspopup") === "listbox")) return "combobox";
    return "text";
  }

  function fileContextText(element) {
    const parts = [
      element.getAttribute("aria-label"),
      element.getAttribute("data-automation-id"),
      element.id,
      element.name,
    ];
    let parent = element.parentElement;
    for (let depth = 0; parent && depth < 5; depth += 1, parent = parent.parentElement) {
      const heading = parent.querySelector?.("h1, h2, h3, h4, label, legend, button, [class*='title'], [class*='label'], [class*='autofill']");
      if (text(heading?.textContent)) parts.push(text(heading.textContent));
      if (/autofill|resume|cv/i.test(text(parent.className) + " " + text(parent.getAttribute("data-automation-id")))) {
        parts.push(text(parent.textContent).slice(0, 140));
      }
    }
    return text(parts.filter(Boolean).join(" "));
  }

  function isRequiredField(element, label, type) {
    if (element.required || element.getAttribute("aria-required") === "true") return true;
    if (type === "radio" && element.name) {
      if (queryDeep("input[type='radio']").some((item) => item.name === element.name && (item.required || item.getAttribute("aria-required") === "true"))) {
        return true;
      }
    }
    if (/\*|\(\s*required\s*\)/i.test(label || "")) return true;
    let parent = element.parentElement;
    for (let depth = 0; parent && depth < 3; depth += 1, parent = parent.parentElement) {
      if (parent.getAttribute?.("aria-required") === "true") return true;
      const marker = parent.querySelector?.(":scope > label .required, :scope > label .asterisk, :scope > legend .required, :scope > .required, :scope > [data-automation-id*='required' i], :scope > [aria-label*='required' i]");
      if (marker && text(marker.textContent || marker.getAttribute("aria-label"))) return true;
    }
    return false;
  }

  function fields() {
    const elements = queryDeep("input:not([type='hidden']), textarea, select, [role='combobox'], [role='radio'], button[aria-haspopup='listbox'], [contenteditable='true']")
      .filter((element) => (element.type === "file" ? !element.disabled : visible(element)));
    const result = [];
    const radioNames = new Set();
    for (const element of elements) {
      const type = typeFor(element);
      if (type === "radio") {
        const key = element.name || radioGroupLabelFor(element);
        if (radioNames.has(key)) continue;
        radioNames.add(key);
      }
      const fieldLabel = type === "radio" ? radioGroupLabelFor(element) : labelFor(element);
      result.push({
        element,
        type,
        label: fieldLabel,
        fileContext: type === "file" ? fileContextText(element) : "",
        name: text(element.name || element.id || element.getAttribute("data-automation-id")),
        placeholder: text(element.placeholder || element.getAttribute("aria-placeholder")),
        options: optionsFor(element),
        required: isRequiredField(element, fieldLabel, type),
        accept: text(element.accept),
        multiline: element.tagName === "TEXTAREA" || element.isContentEditable,
        maxLength: Number(element.maxLength) > 0 ? Number(element.maxLength) : 0,
      });
    }
    if (!result.some((item) => item.type === "file")) {
      for (const dropZone of queryDeep("[data-automation-id='file-upload-drop-zone'], [data-automation-id*='drop-zone' i]")) {
        if (!visible(dropZone)) continue;
        result.push({
          element: dropZone,
          type: "file",
          label: text(dropZone.getAttribute("aria-label") || "Autofill with Resume"),
          fileContext: fileContextText(dropZone),
          name: text(dropZone.getAttribute("data-automation-id") || "file-upload-drop-zone"),
          placeholder: "",
          options: [],
          required: false,
          accept: ".pdf,.doc,.docx",
          multiline: false,
          maxLength: 0,
          isDropZone: true,
        });
      }
    }
    return result;
  }

  function confidence(pattern, searchText) {
    const match = searchText.match(pattern);
    if (!match) return 0;
    const ratio = match[0].length / Math.max(searchText.length, 1);
    return ratio > 0.8 ? 0.96 : ratio > 0.5 ? 0.86 : 0.72;
  }

  function matchField(field, profile) {
    const labelText = text(field.label).toLowerCase();
    const nameText = text(field.name).toLowerCase().replace(/[_-]+/g, " ");
    const placeholderText = text(field.placeholder).toLowerCase();
    const searchText = text(`${labelText} ${nameText} ${placeholderText}`).toLowerCase();
    const candidates = [
      { value: labelText, weight: 0.04 },
      { value: nameText, weight: 0.02 },
      { value: placeholderText, weight: 0.01 },
      { value: searchText, weight: 0 },
    ].filter((candidate) => candidate.value);
    const matches = [];
    for (const [dataField, patterns] of Object.entries(config.fieldPatterns)) {
      for (const pattern of patterns) {
        for (const candidate of candidates) {
          if (pattern.test(candidate.value)) {
            matches.push({ dataField, confidence: Math.min(0.99, confidence(pattern, candidate.value) + candidate.weight), value: profile[dataField] ?? "" });
          }
        }
      }
    }
    for (const [question, answer] of Object.entries(profile.customAnswers || {})) {
      if (question && searchText.includes(question.toLowerCase())) matches.push({ dataField: `custom:${question}`, confidence: 0.98, value: answer });
    }
    return matches.sort((left, right) => right.confidence - left.confidence)[0] || null;
  }

  function normalized(value) {
    return text(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  const DEFAULT_QUESTION_BANK = [
    { key: "work_authorized_us", patterns: ["legally authorized to work", "authorized to work in the united states", "right to work", "eligible to work"], default_answer: "Yes", profile_field: "workAuthorization", synonyms: ["Yes", "I am authorized", "True"] },
    { key: "require_sponsorship", patterns: ["require sponsorship", "visa sponsorship", "future sponsorship", "require immigration sponsorship", "h-1b"], default_answer: "No", profile_field: "sponsorshipRequired", synonyms: ["No", "I do not require sponsorship"] },
    { key: "age_18_plus", patterns: ["at least 18 years", "18 years of age", "over 18", "legally of working age"], default_answer: "Yes", synonyms: ["Yes"] },
    { key: "previously_worked_here", patterns: ["previously worked for", "worked for this company before", "former employee", "previously employed", "ever worked for"], default_answer: "No", synonyms: ["No", "I have not"] },
    { key: "referred_by_employee", patterns: ["referred by a current employee", "employee referral", "know anyone working"], default_answer: "No", synonyms: ["No"] },
    { key: "relatives_at_company", patterns: ["relative", "family member", "related to anyone"], default_answer: "No", synonyms: ["No"] },
    { key: "non_compete_restriction", patterns: ["non-compete", "noncompete", "non-solicitation", "employment restriction", "bound by any agreement"], default_answer: "No", synonyms: ["No"] },
    { key: "background_check_consent", patterns: ["background check", "drug screen", "drug test", "pre-employment screening"], default_answer: "Yes", synonyms: ["Yes", "I agree"] },
    { key: "security_clearance", patterns: ["security clearance", "active clearance", "secret clearance", "ts/sci"], default_answer: "No", synonyms: ["No", "None"] },
    { key: "government_conflict", patterns: ["government official", "former government employee", "conflict of interest", "public sector official"], default_answer: "No", synonyms: ["No"] },
    { key: "how_did_you_hear", patterns: ["how did you hear", "where did you find", "referral source"], default_answer: "LinkedIn", synonyms: ["LinkedIn", "Job Board", "Company Website", "Online Job Board", "Career Site", "Social Media"] },
    { key: "phone_device_type", patterns: ["phone device type", "device type"], default_answer: "Mobile", profile_field: "phoneDeviceType", synonyms: ["Mobile", "Cell", "Cellular", "Smartphone"] },
    { key: "country_phone_code", patterns: ["country phone code", "country code", "dialing code"], default_answer: "United States of America (+1)", synonyms: ["United States of America (+1)", "United States (+1)", "US (+1)", "+1"] },
    { key: "eeo_pronouns", patterns: ["pronouns", "preferred pronouns"], default_answer: "Decline to self-identify", synonyms: ["Decline to self-identify", "Prefer not to say", "Decline", "Do not wish to provide"] },
    { key: "willing_to_relocate", patterns: ["willing to relocate", "open to relocation"], default_answer: "Yes", profile_field: "relocationWilling", synonyms: ["Yes"] },
    { key: "onsite_hybrid_commute", patterns: ["comfortable working from", "onsite", "on-site", "hybrid", "commute to"], default_answer: "Yes", synonyms: ["Yes"] },
    { key: "notice_period", patterns: ["notice period", "when can you start", "earliest start date", "availability to start"], default_answer: "2 weeks", profile_field: "noticePeriod", synonyms: ["2 weeks", "Two weeks", "Immediate", "Immediately"] },
    { key: "years_experience", patterns: ["how many years of experience", "years of total", "years of relevant experience", "years of software"], default_answer: "4+", profile_field: "yearsOfExperience", synonyms: ["3-5 years", "4+ years", "3+ years", "4"] },
    { key: "highest_education", patterns: ["highest level of education", "highest degree", "academic qualification"], default_answer: "Master's Degree", profile_field: "highestDegree", synonyms: ["Master", "Masters", "Master's Degree", "MS", "Graduate"] },
    { key: "eeo_gender", patterns: ["gender", "sex"], default_answer: "Decline to self-identify", synonyms: ["Decline", "Prefer not to say", "I do not wish to answer", "Decline to self identify"] },
    { key: "eeo_hispanic_latino", patterns: ["hispanic", "latino"], default_answer: "Decline to self-identify", synonyms: ["Decline", "Prefer not to say", "I do not wish to answer", "No"] },
    { key: "eeo_race_ethnicity", patterns: ["race", "ethnicity"], default_answer: "Decline to self-identify", synonyms: ["Decline", "Prefer not to say", "I do not wish to answer"] },
    { key: "eeo_veteran", patterns: ["veteran", "protected veteran", "vevraa"], default_answer: "I am not a protected veteran", profile_field: "veteranStatus", synonyms: ["I am not a protected veteran", "No, I am not a protected veteran", "Not a Veteran", "Not a protected veteran", "No", "Decline", "I do not wish to self-identify", "I choose not to self-identify", "I don't wish to answer"] },
    { key: "eeo_disability", patterns: ["disability", "voluntary self-identification of disability"], default_answer: "I do not want to answer", profile_field: "disabilityStatus", synonyms: ["I do not want to answer", "I do not wish to answer", "No, I do not have a disability", "No, I don't have a disability", "No", "Decline", "Decline to self-identify"] },
    { key: "reason_for_leaving", patterns: ["reason for leaving", "why are you leaving", "why did you leave", "reason for separation"], default_answer: "Seeking career growth and new technical challenges", profile_field: "reasonForLeaving", synonyms: ["Seeking career growth", "Career advancement", "New opportunity", "End of contract"] },
    { key: "signature_full_name", patterns: ["type your full name", "electronic signature", "applicant signature", "signed by", "full name signature"], default_answer: "{{fullName}}", profile_field: "fullName", synonyms: [] },
    { key: "current_date", patterns: ["today's date", "todays date", "current date", "date signed", "signature date", "application date"], default_answer: "{{today}}", profile_field: "currentDate", synonyms: [] },
    { key: "profile_submit_consent", patterns: ["i certify", "i attest", "i acknowledge", "i agree", "terms and conditions", "privacy policy", "submit profile", "declare that the information", "confirm that all information"], default_answer: "Yes", synonyms: ["Yes", "True", "Checked", "I agree", "Accept"] },
  ];

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function formatDateForField(raw, field) {
    const d = raw === "{{today}}" || raw === "today" ? new Date() : new Date(raw);
    if (Number.isNaN(d.getTime())) return String(raw || "");
    const yyyy = d.getFullYear();
    const mm = pad2(d.getMonth() + 1);
    const dd = pad2(d.getDate());
    const hint = `${field?.element?.type || ""} ${field?.placeholder || ""} ${field?.label || ""} ${field?.element?.getAttribute?.("aria-label") || ""}`.toLowerCase();
    if (field?.element?.type === "date" || /yyyy[-/]mm[-/]dd/.test(hint)) return `${yyyy}-${mm}-${dd}`;
    if (/mm\s*\/\s*yyyy|month\s*\/\s*year/.test(hint)) return `${mm}/${yyyy}`;
    if (/^\s*mm\s*$/.test(field?.placeholder || "") || /\bmonth\b/.test(hint) && !/day|year/.test(hint)) return `${mm}`;
    if (/^\s*yyyy\s*$/.test(field?.placeholder || "") || /\byear\b/.test(hint) && !/month|day/.test(hint)) return `${yyyy}`;
    if (/dd\s*\/\s*mm\s*\/\s*yyyy/.test(hint)) return `${dd}/${mm}/${yyyy}`;
    return `${mm}/${dd}/${yyyy}`;
  }

  function optionValue(field, value, synonyms = []) {
    const target = normalized(value);
    if (!target) return "";
    const aliases = Array.from(new Set([
      ...(config.dropdownMappings[target] || [target]),
      ...(synonyms || []),
      value,
    ].map((item) => normalized(item)).filter(Boolean)));
    const ranked = field.options
      .filter((option) => !PLACEHOLDER_OPTION_RE.test(text(option.label)))
      .map((option) => {
        const optionText = normalized(`${option.label} ${option.value}`);
        let score = 0;
        if (optionText === target) score = 100;
        else if (aliases.some((alias) => optionText === alias)) score = 95;
        else if (aliases.some((alias) => optionText.includes(alias))) score = 80;
        else if (optionText.includes(target) || target.includes(optionText)) score = 60;
        return { ...option, score };
      }).sort((left, right) => right.score - left.score);
    return ranked[0]?.score >= 60 ? ranked[0].value : "";
  }

  function resolveQuestionBankMatch(field, profile = {}, questionBank = null) {
    const bank = Array.isArray(questionBank) && questionBank.length ? questionBank : DEFAULT_QUESTION_BANK;
    const search = text(`${field.label} ${field.name} ${field.placeholder}`).toLowerCase();
    if (!search) return null;
    for (const entry of bank) {
      const patterns = Array.isArray(entry.patterns) ? entry.patterns : [];
      if (!patterns.some((pat) => search.includes(String(pat).toLowerCase()))) continue;
      let val = entry.profile_field && profile[entry.profile_field] ? profile[entry.profile_field] : entry.default_answer;
      if (val === "{{fullName}}") {
        val = profile.fullName || text(`${profile.firstName || ""} ${profile.lastName || ""}`);
      } else if (val === "{{today}}") {
        val = formatDateForField("{{today}}", field);
      } else if (entry.key === "current_date" && val) {
        val = formatDateForField(val, field);
      }
      if (!val) continue;
      return {
        key: entry.key,
        value: String(val),
        synonyms: Array.isArray(entry.synonyms) ? entry.synonyms : [],
      };
    }
    return null;
  }

  function valueFor(field, profile, dataField) {
    const raw = dataField.startsWith("custom:") ? (profile.customAnswers || {})[dataField.slice(7)] : profile[dataField];
    if (raw === undefined || raw === null || raw === "") return "";
    if (dataField === "phone") {
      const hasCountryCode = queryDeep("input, button, select").some((el) => /country.*phone.*code|country.*code|dialing.*code/i.test(labelFor(el)));
      if (hasCountryCode) {
        const digits = String(raw).replace(/\D+/g, "");
        if (digits.length === 11 && digits.startsWith("1")) return digits.slice(1);
        if (digits.length === 10) return digits;
      }
    }
    if (field.element.type === "date" || /date/i.test(`${field.label} ${field.placeholder}`)) {
      const formatted = formatDateForField(raw, field);
      if (formatted) return formatted;
    }
    if (["select", "radio", "combobox"].includes(field.type)) return optionValue(field, raw) || String(raw);
    return String(raw);
  }

  function filled(field) {
    const element = field.element;
    if (field.type === "checkbox") return Boolean(element.checked);
    if (field.type === "radio") {
      if (element.type === "radio" && element.name) {
        return queryDeep("input[type='radio']").some((item) => item.name === element.name && item.checked);
      }
      const group = element.closest("[role='radiogroup'], fieldset");
      if (group) {
        return Array.from(group.querySelectorAll("[role='radio'], input[type='radio']")).some((item) => item.checked || item.getAttribute("aria-checked") === "true");
      }
      return Boolean(element.checked || element.getAttribute("aria-checked") === "true");
    }
    if (field.type === "file") return Boolean(element.files?.length);
    if (field.type === "select") {
      if (!text(element.value)) return false;
      const selectedLabel = text(element.options[element.selectedIndex]?.textContent || "");
      return !PLACEHOLDER_OPTION_RE.test(selectedLabel);
    }
    if (field.type === "combobox") {
      if (element.tagName === "BUTTON") {
        const label = text(element.textContent);
        return Boolean(label) && !/^(select|select one|choose|--.*--|none selected)$/i.test(label);
      }
      const val = text(element.value || element.getAttribute("data-value"));
      if (val) return true;
      const container = element.closest("[data-automation-id*='select' i], [data-automation-id*='prompt' i], [data-automation-id='multiSelectContainer'], .select__control, .select__value-container, [class*='select']");
      const selectedChip = container?.querySelector("[data-automation-id='selectedItem'], [data-automation-id='promptSelection'], [data-automation-id='selectSelectedOption'], .select__single-value");
      return Boolean(selectedChip && text(selectedChip.textContent) && !isGenericWidgetLabel(selectedChip.textContent));
    }
    const wdContainer = element.closest("[data-automation-id*='select' i], [data-automation-id*='prompt' i], [data-automation-id='multiSelectContainer']");
    if (wdContainer?.querySelector("[data-automation-id='selectedItem'], [data-automation-id='promptSelection']")) return true;
    return Boolean(text(element.isContentEditable ? element.textContent : element.value));
  }

  globalThis.ResumeAutofillMatcher = {
    detectPlatform,
    queryDeep,
    fields,
    matchField,
    valueFor,
    filled,
    labelFor,
    optionValue,
    formatDateForField,
    resolveQuestionBankMatch,
    DEFAULT_QUESTION_BANK,
  };
})();
