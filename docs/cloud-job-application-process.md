# Cloud job application process: agreed direction and implementation plan

Last updated: November 8, 2026 (America/Chicago).

This document records what we agreed, what has been tested, and what remains to be built. It is a design reference, not evidence that unattended applications are already enabled or authorization to submit to every employer.

## Architecture decision: own server

The user accepted an own-server backend on November 8, 2026. This supersedes the earlier requirement to avoid additional hosting, while preserving ChatGPT as the only intended user interface. No new server purchase, deployment, model billing arrangement or public endpoint exposure has been authorized by this architecture decision alone.

Use the server for persistent private data, scheduling, job queues, document rendering, browser execution and submission records. Use an authenticated ChatGPT connection for requests, review, missing answers and status. Model execution/authentication is a separate integration decision; the server does not automatically inherit model access from a ChatGPT subscription.

The repo already includes production deployment scripts and a Poke-specific MCP adapter. Verify whether the existing deployment is available and suitable before provisioning new infrastructure. Reuse renderer and workflow components where appropriate. Poke-specific identity headers and bearer authentication do not establish compatibility with ChatGPT; implement and test the supported ChatGPT authentication and transport separately.

Implementation details and rollout gates are in [Own-server implementation plan](own-server-application-plan.md). References below to the earlier Codex-Cloud-only target preserve the history and test evidence; the own-server decision governs future execution design.

## 1. What we want

Run the job application workflow in the cloud and use ChatGPT as the only user interface, including on a phone. The user's computer should not need to stay on or run the local resume server. Do not introduce a separate mobile dashboard or an additional paid hosting service.

The intended flow is:

**Find jobs → check eligibility and fit → generate a tailored resume → open the application → upload the resume → read all questions → choose or draft answers → submit → verify confirmation → save the result.**

Questions may appear before or after the resume upload, or on later form steps. The worker must inspect the actual form at every step rather than assume a fixed order.

Use the model running the Codex cloud task for reasoning and writing. Reuse the resume tool's evidence, templates, document renderer, discovery tools and tracking where practical. JEV is a reference for useful readers and form-handling ideas; adopting its external model dependency is not required.

## 2. What “decision model” means here

The decision role reads a question, identifies what it asks, finds the relevant saved facts, and decides whether it can answer. The writing role drafts a natural answer when free text is needed. The same Codex model can perform both roles; a second model is optional.

Calling a separate model from a script would be a separate integration with its own authentication and usage requirements. It is not automatically supplied by having a ChatGPT subscription. The planned subscription-oriented path uses reasoning inside the cloud chat and passes structured results to the repository tools.

The existing local app still has API-based generation/classification paths. The tested command-driven cloud preparation path avoids those model API calls; it does not automatically replace them throughout the app or extension.

## 3. Information supplied once, then maintained

Keep a private candidate profile containing:

- Contact details, current city, professional links and preferred name fields.
- Verified employment, dates, projects, education, certifications, skills and original resume evidence.
- Explicit work authorization and sponsorship answers, distinguishing current and future requirements.
- Job preferences: target roles, seniority, locations, remote/on-site arrangements, relocation, travel and compensation expectations.
- Availability and other frequently requested facts, when the user has supplied them.
- Optional self-identification choices only if the user chooses to save them.
- Reusable approved answers, their scope, source and last confirmation date.

Missing facts stay missing. A complete initial profile reduces interruptions but cannot anticipate every employer's question. Personal facts and preferences can change and must be editable.

Store private profiles, resumes, answers and submission history outside the public repository. Select and test a private persistence method within the user's accepted services before enabling recurring runs. An expiring cloud task workspace is not the permanent application database.

## 4. End-to-end processing

### A. Discover and filter jobs

Read permitted public job sources, normalize employer/platform/job IDs and canonical URLs, and remove duplicates. Check whether an application already exists before preparing another. Retrieve the full JD and distinguish original posting dates from updates; do not invent times for date-only metadata.

Evaluate eligibility and fit against actual evidence and user preferences. Return `match`, `needs_review` or `skip`, with reasons. Flag requirements the profile does not establish. Do not automatically substitute another role when the original closes.

### B. Generate and validate the resume

Capture a job snapshot and the relevant candidate evidence. Have Codex select and rewrite supported content into the renderer's structured format. Preserve employment identity, dates, qualifications and factual meaning. Do not invent experience, tools, metrics or credentials to match the JD.

Validate the structured content and evidence references, render DOCX/PDF with the existing renderer, and inspect the PDF for layout problems. References help auditing but do not by themselves prove that a claim is supported; the generated wording must also be checked.

Assign a revision and file hash. Show the job, fit gaps and exact generated resume in ChatGPT. Bind subsequent application activity to that revision so a different file cannot be uploaded silently.

### C. Inspect and complete the live form

Open the canonical employer application in the cloud browser. Check that the role remains active and matches the captured job. Read visible fields, required markers, available choices, conditional questions and upload requirements.

Enter known details, select actual location suggestions, upload the exact validated PDF, and continue through the form. Never fabricate hidden location coordinates or bypass field validation. Reinspect after each step because new questions can appear dynamically.

### D. Decide and draft answers

| Question category | Planned handling |
| --- | --- |
| Contact, employment, education | Use exact saved facts; map them to the form's actual fields. |
| Sponsorship, authorization, relocation, salary | Use explicit preferences with matching scope; ask when missing, stale or ambiguous. |
| Experience, motivation, project examples | Draft concise, natural answers from verified evidence and the JD. |
| Ordinary technical application questions | Reason through the question and draft a relevant, accurate answer; do not claim personal experience without evidence. |
| Assessments requiring independent work or restricting AI | Respect the stated rules; pause when model assistance is prohibited or unclear. |
| Optional demographic questions | Use explicit saved choices or leave unanswered; never infer sensitive traits. |
| AI-use disclosure | Answer truthfully about the assistance used. |
| Unknown required facts or commitments | Ask the user and save the response with its intended scope. |

For every proposed answer, record the question text, field ID, selected option or answer, supporting facts and whether user input is needed. A model's confidence alone is not evidence. Check length limits and consistency with the resume and other answers.

“Like a human” means clear, relevant writing in the candidate's voice. It does not mean impersonating unsupported experience or concealing AI assistance when disclosure is requested.

### E. Authorization and submission

The initial preference was automatic generation with approval in ChatGPT before submission. The later desired end state is automatic question answering and final submission for jobs within an explicitly authorized scope.

These are separate operating modes:

- **Initial rollout:** review the exact job, resume and proposed answers in ChatGPT, then authorize that application.
- **Future unattended mode:** automatically submit only within user-defined job criteria and permitted answer rules. Define and save this scope before enabling the mode. This planning conversation does not authorize arbitrary applications.

Pause when required information is unknown, a material commitment needs a decision, or an action requires fresh confirmation. CAPTCHA, login, binding agreements and browser security problems may prevent unattended completion. Never silently expand permissions or disable protections to keep a run moving.

Before final submission, verify the employer/job, exact PDF, required answers, eligibility, authorization and duplicate status. If the job, document or material answers change, re-evaluate the authorization.

### F. Verify and record the outcome

Submit once, then inspect the employer's actual confirmation. A button click or HTTP success status alone is not proof of an application.

Save job identity, resume revision/hash, submitted answers, authorization, attempt time, outcome, confirmation text/reference and a screenshot where available. Keep records private and accessible for interview preparation.

If the outcome is uncertain, record `submission_unknown` and reconcile through read-only confirmation evidence before retrying. Avoid duplicate applications. Report completion, failure or required user input in ChatGPT.

## 5. What has actually been verified

| Capability | Evidence/status |
| --- | --- |
| Public Greenhouse job and question capture | Tested against an active Censys role. This uses a public job-data API. |
| Codex-authored tailored resume | Completed using candidate evidence; no separate model API call in this tested preparation path. |
| Cloud DOCX/PDF rendering | Completed with the existing renderer; one-page PDF visually reviewed. |
| Review in ChatGPT web | Generated PDF and HTML preview opened successfully. Actual phone access remains untested. |
| Focused preparation/rendering checks | 41 tests passed during the preparation milestone. |
| Synthetic browser form, PDF upload and submission | Passed in an isolated cloud fixture after a specifically approved inner-sandbox exception. |
| Real employer application | Attempted navigation to Censys, then stopped at a certificate validation error before entering details or uploading. Nothing submitted. |
| Recurring discovery through final submission | Not implemented or verified end to end. |

The Censys test used Greenhouse job `8684280002`, Distributed Systems Engineer (Data Platform). The earlier job `8846269002` was unavailable. The candidate's seniority and specialist-skill gaps were kept visible rather than hidden by resume changes.

## 6. Current cloud browser blocker

The sandboxed Chromium launch failed with `No usable sandbox`. An isolated synthetic retry succeeded with the inner Chromium sandbox disabled. Later, the user approved that exception specifically for the Censys application; it is not a blanket setting for future employers.

The real employer navigation then failed with `ERR_CERT_AUTHORITY_INVALID`. Read-only diagnosis found that curl/Python accepted the cloud proxy's certificate chain, while Chromium rejected it. This points to a cloud browser trust-store mismatch, but does not independently verify the employer's origin certificate.

The proposed fix is to identify and verify the cloud-provided CA, configure supported browser trust with appropriate authorization, and retest read-only navigation with certificate validation enabled. This fix has not been applied or proven. Do not suppress HTTPS errors or click through a browser security warning. If the environment cannot support normal validation, use a supported browser route within the user's constraints or report the blocker.

## 7. Remaining implementation stages

1. Resolve browser trust and select an acceptable browser isolation setup; verify read-only employer access.
2. Complete one explicitly authorized real application, including dynamic questions, upload and confirmed submission.
3. Implement reusable question classification, grounded answer generation, validation and private answer history.
4. Implement authorization records, duplicate prevention, resumable state and reconciliation of uncertain outcomes.
5. Expand ATS adapters incrementally. Existing extension extraction support does not establish cloud form-submission support for that platform.
6. Choose and test durable private profile/history storage and ChatGPT mobile access to results.
7. Test scheduled execution with the required repository tools and private inputs. Enable recurring runs only after end-to-end checks pass.
8. Define the job criteria and answer rules for unattended submission, then enable that mode within the agreed scope.

The first useful target is a reliable small workflow, then broader platform coverage. Do not claim universal support across all employer forms.

## 8. Scheduling and ChatGPT-only constraints

Official documentation describes scheduled web tasks on eligible accounts, using uploaded context and available tools. It also states that scheduled web tasks do not retain a local project folder between runs. General scheduling support therefore does not establish that this exact repository workflow will run persistently without additional setup and testing.

The initial target was ChatGPT-only interaction with no additional paid hosting. The architecture decision above now permits planning an own-server backend while retaining ChatGPT-only interaction. Account access, model usage limits, durable storage and supported connection tools remain practical constraints. Do not assume unlimited execution or silently select a paid model integration.

## 9. Acceptance criteria

The process is ready for a limited rollout when it can discover an eligible job, create a factual readable resume, answer supported questions, pause for missing facts, use the exact intended attachment, submit within authorization, verify employer confirmation, retain private history and avoid duplicates. Repeat execution and mobile review must work without the user's local server.

Unattended mode additionally requires tested scheduling, persistent private inputs/state and explicit submission scope. Unsupported forms must produce a clear review request or failure record rather than fabricated answers or false success.

## 10. Related implementation and sources

- [Preparation commands and implementation scope](cloud-application-workflow.md)
- [Earlier design and test history](cloud-job-automation-plan.md) — historical statements may describe earlier milestones; this document records the latest agreed direction.
- [Cloud preparation verification](cloud-preparation-verification.json) — snapshot of the preparation milestone, not the later submission attempt.
- [ChatGPT scheduled tasks](https://learn.chatgpt.com/docs/automations)
- [Cloud environments](https://learn.chatgpt.com/docs/environments/cloud-environments)
- [Chromium Linux certificate management](https://chromium.googlesource.com/chromium/src/+/HEAD/docs/linux/cert_management.md)
- [Greenhouse Job Board API](https://docs.greenhouse.io/job-board.html)

Product capabilities and availability can change. The test results above record this session; retest the relevant gates before enabling production automation.
