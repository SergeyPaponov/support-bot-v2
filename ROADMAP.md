# Roadmap — V2

One WP at a time. Exit report and owner acceptance before next WP. Tests use synthetic/mocked data unless specifically authorized.

| WP | Scope | Exit criteria |
|---|---|---|
| WP0 | Governance and inventory | Exact baseline SHA/branch, reuse matrix (port/adapt/reimplement/exclude and rationale), clean-branch migration proposal, contract proposals/open decisions, no code migration or legacy changes; owner approval. |
| WP1 | Foundation | Node/TS scaffold, locked dependencies, env/config, REST input/auth contracts, health/readiness, request context and structured/readable runtime/HTTP logs, metrics skeleton, check.sh passes. Synthetic tests for malformed input, concurrent context, secret protection, error diagnosis. |
| WP2 | Acquisition | Shared HTTP transport/TLS, Splunk query window and modes, pagination/tolerance, API identity first, Analytics conditional, shared APIC token manager, Management Swagger. Synthetic upstream failure, 401 retry and incomplete results tests, handling Mainframe strings and malformed JSON. |
| WP3 | Trusted Analysis | Deterministic chain, failure evidence, selected OpenAPI context, local validation statuses, readable local fallback formatter, no disclosure checks, explicit uncertainty. Tests for missing/ambiguous evidence and immutability. |
| WP4 | Outbound boundary | Simple context builder, one sanitizer/verification on exact payload, policy/fixtures for nested JSON/XML/text, credential false positives (Bearer in), unsupported unsafe data, no raw payload path to client. Failure leaves local report intact. No real LLM call. |
| WP5 | LLM Integration | Vertex contract, correct auth, UTF-8 Base64, timeout/2 MiB, format validation, human-readable report prompt, content passed unchanged; meaningful degraded fallback. Mocked success/error/timeout/oversize/invalid response. |
| WP6 | Integration/Deployment | E2E fixtures, comparison with approved V1 cases, observability acceptance, approved security/config/release review, OpenShift manifests and safe deployment instructions. Actual deployment only after explicit approval. |
| WP7 | Dashboard | Separately approved read-only interface for monitoring, runtime logs, metrics, request traces and safe analysis reports; ready for future multiple-tool catalog. |

## Cross-WP release tests
- Valid input once; invalid input and 404 distinct from upstream failure.
- ACE mixed/plain/Mainframe/unknown payload never crashes entire analysis.
- Complete original trusted evidence preserved, no arbitrary truncation.
- Gap: no Analytics when sufficient; Management selector correct; partial evidence yields useful analysis.
- Contract results and evidence traceable, no invented diagnosis.
- LLM report readable and unchanged; local fallback readable and explicitly not LLM-authored.
- No LLM without approved safe payload, no repeated disclosure passes; outbound policy and credentials tested.
- Actual upstream error and runtime steps traceable, no credential leak, concurrency isolated.
- npm typecheck/build/test pass; no test weakening, no undocumented skipped checks.
