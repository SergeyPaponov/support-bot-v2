# Decisions — 2026-12-30

Recorded owner-approved decisions from review blocks 1–4, consolidated (no legacy test or prompt is authority for V2).

| Review IDs | Decision |
|---|---|
| 1–4 | One Zod parse and request context; validated request body logging; actual transaction_id and request_id, no HMAC. |
| 5–9 | No arbitrary event cap, default Error details, Full details available, ACE/Mainframe tolerant normalization, incomplete counts warn, logging separate from analysis and LLM sanitization. |
| 10–14 | Discovery only outbound, Splunk-first identity, no automatic Analytics, remove permitted()/identity selector disclosure. |
| 15–16 | Simple applicable Swagger validation; inspect accountMismatch only for real business/correlation necessity; no standalone disclosure. |
| 17–18 | Central shared HTTP transport, explicit local synthetic debug TLS profile, safe operation elsewhere. |
| 19–22 | No blocking Evidence Check; relevant Swagger extracted before LLM (consistent with previously agreed flow); targeted credential redaction; no Identity Disclosure Guard. |
| 23–25 | No complex response protection, global disclosure context or standalone recursive stage; necessary traversal inside boundary. |
| 26–30 | No second sanitization pass, no specialized budgets or registry; one integrated final verification, no repeated checks after boundary; simple context building function. |
| 31–35 | Static recommendations tested, not rechecked at runtime; no separate outbound gate, repeated release check or postprocessor; valid LLM response unchanged, local fallback preserved. |
| 36–37 | Full observability required from WP1; no multi-layer disclosure inheritance. |
| Owner clarification | Normal human-facing result must be readable LLM-formatted analysis, not a raw Splunk dump. Independent deterministic analysis is the basis; readable explicitly degraded fallback only when LLM cannot be used. |

## Choices proposed for WP0 approval
- Repository remains support-bot; preserve exact V1 SHA/tag. Suggested branch v2/clean-baseline. Decide clean tree creation method from inventory, do not delete/overwrite legacy and do not push without owner approval.
- Node.js 24+ supported LTS candidate, npm lockfile and TypeScript; verify existing approved runtime and OpenShift image compatibility first. Choose exact runtime and libraries in WP0.
- Exact REST contract/schema, fallback HTTP status, report format (plain text or existing valid structured report), source citation/evidence identifiers, expected authentication policy, default technical limits and timeouts per client.
- Confirm approved logging sinks and data classifications, body capture settings, outbound data rules, permitted destinations, trust anchors, deployment profile; no real sensitive data in cloud Codex.
- Confirm legacy Swagger endpoint, Splunk query and fields, pagination, token response properties, Vertex response envelope with supplied synthetic fixtures.
- Choose exact observability implementation and test runner, no invented project dependencies.

No unresolved item is permission to change scope. Owner approval is required for material changes; record new decisions with date, rationale and impact. No runtime governance gates merely to enforce development process.

## 2026-12-31 — Owner review of V1 reuse

- V2 governs architecture, functionality, security and acceptance. Use SergeyPaponov/support-bot commit `5b7150bef0d31a33d1882268ce6a13b87c73179e` solely for reproducible source and test comparisons. Resolve conflicts with legacy code and tests in favor of V2.
- R-09 (WP2). Adapt the shared token manager from V1 `src/apic-auth.ts` to reuse its cache and single-flight refresh logic. Verify password grant, expiry, short TTL, concurrent refresh and a single retry after 401 for both Analytics and Management.
- R-06 (WP2). Remove the legacy SPL head limit to avoid losing relevant events. Use supported pagination and completion signals. Bound time, memory and bytes, preserve usable evidence, distinguish unavailable from incomplete results and report confirmed gaps. A count mismatch alone must not abort analysis.
- R-18 (WP5). Enforce the configured limit on the entire Vertex HTTP response body at the transport layer, including the JSON envelope. Default to 2,097,152 bytes and 60,000 ms with no retry. Omit V1's extra allowance for JSON escaping so the transport bound remains effective.

## 2026-12-31 — WP4 evidence fidelity

- Preserve relevant diagnostic messages, field names, values, bodies, local findings and selected contract details under R-10, R-13 and R-17. Replacing evidence with a fixed vocabulary discarded information necessary for diagnosis.
- Apply credential protection inside the single outbound boundary. The owner will specify additional classified fields separately. No default banking field list has been approved.
- Ask the owner before adding restrictions beyond the documented requirements. A proposed restriction must not silently become project policy.

## 2026-12-31 — Owner corrections before WP5

- Always initialize acquisition. Fail startup on missing source settings so a healthy process cannot silently serve the former disabled route.
- Validate original request bodies with Ajv and dialect-specific adaptation. Keep confirmed violations when independent checks are inconclusive. External references remain offline.
- Apply length-preserving middle masking only at the outbound boundary to fields configured in LLM_MASK_FIELDS. The owner selected an empty default. Keep credential removal unconditional.

## WP5 — Vertex response (R-14–R-18)

Owner confirmed the V1 connector envelope with success=true and a nonblank
response string. Preserve the string unchanged in the existing HTTP 200 JSON
report wrapper. Keep local findings and identify degraded reports explicitly.
