# Contact Enrichment and Approval Workflow

## Purpose

The lead process has two stages:

1. **Lead discovery:** find and classify promising companies.
2. **Contact enrichment:** find the people who own the relevant workflow, prepare separate messages, and wait for approval.

The contact-enrichment stage is not allowed to send email or social messages automatically.

## Contact Selection Order

For each qualified company, look for:

1. COO, VP Customer Success, Head of Implementation, Professional Services, or Customer Operations.
2. Head of Sales, GTM, CRO, founding sales engineer, or revenue-operations leader.
3. CPO, CTO, Head of Engineering, Product Engineer, or technical implementation leader.
4. CFO or VP Finance only when the angle is revenue visibility, forecasting, billing, or financial controls.
5. CEO/founder when the company is small or founder-led.

Use public company pages, official team pages, hiring posts, LinkedIn-visible employee pages/posts, X-visible profiles, founder posts, and published work emails. Never guess an email address. A generic inbox is a weak fallback and must be labeled as such.

## Contact Fallback Rule

Do not stop after checking one person. For every company, attempt up to three
named contacts in this order:

1. The person closest to the workflow being discussed: technical, product, customer-success, implementation, or GTM owner.
2. A second owner from a neighboring function, using a different angle and message.
3. The founder, CEO, or operating lead when the company is small or the first two routes fail.

“No email found” means no usable email was found for that individual. It does
not mean the company is unreachable. Continue to the next named contact before
marking the company LinkedIn/X-first or `Needs deeper research`. Keep the
company in the queue as long as at least one named direct-message route exists.

## Output per Company

For every company carried over from the discovery report, return:

- up to 3 named contacts when publicly supported, trying the next person when the previous person has no usable email;
- each person’s role and why that role owns the relevant workflow;
- LinkedIn and X profile links when available;
- a public direct work email only when explicitly supported;
- the best route for that person;
- one company-specific evidence signal;
- a different first-touch message for each contact;
- status: `Ready to send`, `Sent`, `Replied`, `Follow-up due`, `No response`, or `Not a fit`.

## Real-Person Requirement

The primary queue may contain only named people. A sales@, info@, contact@, support@, careers@, partnerships@, or other department inbox does not count as contact discovery and must not be used as the main route. It may appear only as a clearly labeled fallback after a named person and profile route have been exhausted.

For a contact to count as verified, we need at least two of these:

- name and current role supported by an official company page, public professional profile, hiring post, or company announcement;
- LinkedIn or X profile;
- direct work email published by the person or company;
- a public post or activity showing that the person owns the relevant workflow.

If fewer than three real people are publicly supported, return the verified contacts and mark the account `Needs deeper research`. Do not fill the gap with guessed names or guessed email patterns. Do not count generic inboxes toward the three-contact minimum.

## Approval Gate

The automation must prepare drafts only. It must show the user:

- the company;
- the contact and route;
- the evidence used;
- the exact message;
- whether a resume is attached or merely offered.

It must ask for explicit approval before sending. After approval, send only the approved messages and record the result in `docs/outreach-lead-pipeline.md`.

## Message Separation

Messages to the same company must not be duplicates:

- CEO/founder: strategic operating question;
- COO/CS/implementation: onboarding, adoption, customer-health, or expansion question;
- Sales/GTM: lead quality, rep action, pipeline, or CRM context;
- Product/engineering: integrations, event data, reliability, or feedback loop;
- CFO: revenue visibility, forecasting, billing, or controls;
- Marketing: customer outcomes, lifecycle proof, and market feedback.
