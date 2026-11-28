# Own-server job application implementation plan

Decision recorded: November 8, 2026 (America/Chicago).

## Intended behavior

ChatGPT is the interface. Our server holds private candidate data, discovers jobs, generates documents, executes browser steps and records results. The user does not need a separate mobile dashboard or a local server running on their computer.

Conceptual flow:

```text
ChatGPT
  ↕ authenticated tools and scoped file access
Application service
  ├─ private profile, preferences and verified answer library
  ├─ persistent workflow state, job queue and scheduler
  ├─ discovery and job normalization
  ├─ model reasoning and answer generation
  ├─ existing resume validator and DOCX/PDF renderer
  └─ isolated browser worker → employer form → verified outcome
```

This is the accepted architecture direction, not deployed functionality.

## Reuse what exists

The repository has Flask, SQLAlchemy, PostgreSQL driver/migrations, a deterministic renderer, job discovery components, an MCP adapter and documented production deployment scripts. Inspect the existing deployment before creating another server. Repository documentation is not proof that a server is currently reachable or healthy.

The existing MCP adapter is designed around Poke identity and authentication. Do not expose it as a ChatGPT connector unchanged or trust caller-supplied identity headers. Confirm supported ChatGPT connector authentication, transport, account availability and mobile behavior before implementing that connection.

The current Dockerfile runs the Flask development server and does not install the full browser/PDF runtime. It is not the proposed production worker configuration. Existing resume background work also has in-memory assumptions; do not scale web processes and assume that durable application jobs will follow automatically.

## Responsibilities

| Component | Responsibility |
| --- | --- |
| ChatGPT connection | Start work, show status and artifacts, collect missing facts, approve a specific application or configure permitted submission scope. |
| Application service | Authenticate each request, enforce user/job scope and state transitions, validate inputs and authorize actions. |
| Persistent storage | Profiles, job snapshots, grounded answers, resume revisions, authorization, attempts and confirmations. |
| Queue/scheduler | Durable jobs, bounded concurrency, checkpoints and recovery after restart. |
| Model layer | Evaluate fit, write grounded resume content, classify questions and draft supported answers. |
| Renderer | Produce validated DOCX/PDF using existing templates; no model call required for rendering. |
| Browser worker | Inspect the real form, fill verified answers, upload the exact PDF, submit within authorization and capture confirmation. |

Choose the simplest durable queue supported by the first deployment. A database-backed queue is a candidate for a single-user rollout; Redis or another separate queue is not mandatory before requirements justify it. Keep browser work out of web request handlers.

## Model access remains a separate gate

Choose and test a supported model authentication and execution path before enabling unattended runs. ChatGPT connector access and model inference credentials are different things. Do not copy browser session cookies or treat a subscription as an unrestricted inference API.

Compare supported Codex execution using account entitlements with an API-backed worker, including unattended authentication, usage limits, expiry/recovery and cost. Do not purchase credits or select a billable integration without the user's decision. The prior cloud preparation test demonstrated zero separate model API calls; it did not establish this server's unattended model access.

## Durable workflow

Proposed states:

```text
discovered → evaluating → preparing_resume → ready_for_form
           → filling_form → answering_questions → ready_to_submit
           → submitting → submitted
```

Any step can return `needs_user_input`, `blocked` or `failed` with a reason and a resumable checkpoint. A submission attempt without confirmed outcome becomes `submission_unknown`, not `failed` with automatic retry. Reconcile before another attempt.

Persist the job identity, canonical destination, evidence snapshot, document revision/hash, exact questions/answers and authorization. Use a deduplication key and an exclusive submission lock. A worker restart must not cause the same application to be submitted twice.

## Browser and private data

Use a browser runtime that supports normal certificate validation and an acceptable sandbox configuration. Do not carry forward the temporary Codex Cloud sandbox exception as the server default. Verify the actual host/container setup before visiting employer forms.

Keep private files outside source control and public web roots. Scope artifact access to the authenticated user and revision, with expiring download links. Restrict browser worker access to backend secrets and internal network services. Protect stored sessions if login is needed; do not log credentials, cookies or complete network payloads. Establish backups, retention and recovery for private records.

Apply the question-answering rules in [the complete process document](cloud-job-application-process.md): facts come from the profile, experience claims require evidence, ordinary technical answers can be model-drafted, and restricted assessments must follow their rules. Missing facts and required confirmations pause the workflow.

## Rollout order

1. **Inventory existing deployment.** Confirm hosting ownership/access, runtime, storage, TLS, health and current production responsibilities without altering it. Identify required upgrades and any costs.
2. **Create durable preparation jobs.** Reuse the command-driven capture/proposal/renderer path. Persist progress, artifacts and errors; demonstrate recovery after worker restart.
3. **Connect ChatGPT.** Verify authenticated tool access, resume downloads, status and missing-answer continuation from ChatGPT web/mobile. Do not claim mobile compatibility from desktop-only tests.
4. **Prove one ATS.** Start with Greenhouse. Test read-only navigation, question mapping and exact PDF upload; then complete one specifically authorized application and verify employer confirmation.
5. **Add answer generation and history.** Store question text, source facts, proposed/final answers and review decisions. Validate consistency and detect unsupported personal claims.
6. **Enable bounded scheduling.** Test discovery, deduplication, queue limits, retry behavior and notifications. Notify for meaningful completion, failures or required input rather than every unchanged poll.
7. **Enable scoped unattended submission.** First save the user's permitted job criteria and answer rules. Keep pauses for missing facts, required consent, CAPTCHA/login and uncertain outcomes.
8. **Expand platforms.** Add adapters individually after each platform passes the same checks.

## First milestone acceptance

From ChatGPT, start a preparation job and receive a factual, visually checked PDF plus application-question preview. The job survives a worker restart, private data is access-controlled, and no submission occurs without the applicable authorization. Then prove one real submission as a separate gate.

## Decisions still required before deployment

- Reuse the existing server or provision a new host, after inventory.
- Supported model execution/authentication and acceptable usage budget.
- Supported ChatGPT connection and mobile access.
- Storage/backup and browser isolation details based on the actual host.
- Initial discovery criteria, schedule, concurrency and submission scope.

Do not confuse architecture approval with authorization to purchase services, expose endpoints, migrate production data or submit arbitrary applications.
