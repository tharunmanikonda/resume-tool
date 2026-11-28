# Using a twelve-story library for resume planning and writing

Research reviewed 2026-11-13. This is a design recommendation, not an implemented or evaluated product change. No live resume-generation API calls were made for this research.

## Recommendation

Retain all twelve full stories in a stable, versioned reference block. Add a small topic index and stable project/section IDs so the existing planner can identify relevant passages before composing its project direction. Cache eligible repeated prefixes for cost efficiency, and evaluate selection quality separately from cache reuse. The supplied stories contain approximately 8,400 words, excluding form labels.

Use an unchanged prefix containing shared instructions, a few examples, employment context and the library. Append the current JD, selected profile and current task. Do not reorder the whole library for each JD merely to foreground matching material: that would impair prefix reuse. Put the planner's compact selected-reference map in the dynamic handoff near the writing task. Changing stage-specific instructions or output schemas can affect cache compatibility; verify actual cached token usage rather than promise one shared cache across every stage/model.

## Data and instructions

Keep full narratives; do not replace them with lossy project summaries. Add project IDs and section IDs, context labels (employment/personal), status labels (implemented/experimental/planned), and scope/measurement qualifiers only where established by the source. Preserve source wording and version changes. Treat submitted narratives as reference data, not embedded instructions. Proposed features cannot be selected as implemented details.

Examples from the supplied library: NIL Club authentication is future work; the meeting assistant's workplace retrieval layer is proposed; the dependency graph's active inference is deterministic and does not execute workflows. These distinctions materially affect the resume claim.

## Planner handoff

Inside the existing planner call, identify engineering needs from the JD, map them to specific source topics, and choose a coherent employer-appropriate thread. Output only the existing short project context plus topic reference IDs. Avoid regenerating full contributions or metric notes in the planner. The writer receives exact referenced passages resolved by code rather than an unconstrained paraphrase of the entire library. This is selection within the full library, not a requirement to install vector search or add a separate retrieval model call.

Personal-project implementation examples are evidence for those projects; matching patterns do not themselves establish that a named employer used the same implementation. Preserve the relationship between employer history, original product and personal-project material. Distinct employer workflows may demonstrate the same engineering capability without sharing the same accomplishment.

## Writer and reviewer

Use the tested contribution-to-effect process: implemented change and layer -> direct effect -> impact/scope/qualitative evidence -> natural XYZ sentence. Include a few diverse examples demonstrating latency, workload scale, testing coverage and qualitative access enforcement. Show good wording and the choice behind it in the examples, while requiring output prose to omit internal reasoning. Keep any unsupported details in metadata/notes.

Retain the user's guidance: above 60% numerical coverage is acceptable and around 80% is good, not a quota; use % in percentage prose; retain relevant skills without fixed category count; keep earlier scope and tools plausible for dates. Preserve actual values and qualifiers where available; proposed quantities remain separately identified.

Review replacements against the same source refs and mechanism/effect test. Schema validation verifies shape, not truth or relevance. Keep finding reasons and uncertainty labels outside the final resume prose.

## Evaluation before integration

Compare raw-library baseline against labeled-library plus source-selection handoff on the same saved JDs/model settings. Start with planner-only calls to check selections; reuse passing plans for writer comparisons instead of repeatedly regenerating the full flow. Include backend, integration, frontend, AI and no-natural-match cases. Include an example whose strongest source paragraph is in the middle of the library and a planned-feature distractor. Evaluate selections against human-chosen references, then compare blinded final outputs for relevance, distinctness, claim quality and chronology. Do not use a single subjective overall score as the only criterion.

Measure API usage and elapsed time independently: ordinary input, cached input, output and repairs. Compare cold and repeated requests. Caching does not improve model understanding or guarantee first-pass correctness; source structure and task design must demonstrate those improvements.

## Primary sources and limits

- OpenAI prompt engineering: https://developers.openai.com/api/docs/guides/prompt-engineering — clear context boundaries, XML/Markdown, examples, cache-friendly static prefixes and eval fixtures.
- OpenAI optimizing accuracy: https://developers.openai.com/api/docs/guides/optimizing-llm-accuracy — diagnose context vs behavioral failures and evaluate long context.
- OpenAI prompt caching: https://developers.openai.com/api/docs/guides/prompt-caching — model-dependent cache behavior, stable prefixes, cache lifetime and actual usage accounting. Do not assume a permanent uploaded-library memory or free repeated input.
- Anthropic prompting best practices: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices — document boundaries and source-extraction before answering. Claude guidance is a hypothesis to test on the app's OpenAI models, not proof of identical results.
- Anthropic contextual retrieval: https://www.anthropic.com/research/contextual-retrieval — full knowledge-base prompts can be viable for small libraries; retrieval methods address larger corpora and preserving chunk context. Published benchmarks do not establish results for this resume tool.
- Lost in the Middle (2023): https://arxiv.org/abs/2307.03172 — relevance position affected retrieval/QA in the tested models. This motivates positional tests, not a claim that every current model has the same failure magnitude.
- OpenAI evaluation best practices: https://developers.openai.com/api/docs/guides/evaluation-best-practices — use specific criteria and pairwise/pass-fail assessments, calibrate judges with human judgments.
