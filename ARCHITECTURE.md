# Architecture

## Flow
REST authentication → one input validation → request context → acquisition → trusted analysis → local result → LLM context builder → outbound security boundary → LLM client → response validator → response presenter.

Splunk first; optional Analytics for missing identity/evidence; Management for relevant Swagger. Shared HTTP transport and Token Manager. Observability is cross-cutting, not another analysis stage.

Normal path: LLM receives facts/selected evidence and returns readable report. Local result is the evidence basis, independent of model; fallback only if LLM cannot participate. Preserve original evidence in memory within request scope; do not reuse it in external LLM payload after boundary.

## Suggested module boundaries (illustrative, not imposed file-per-class)
src/
  api/                 # HTTP route, input contract, response adapter
  analysis/            # use case, correlation, classification, local validation
  acquisition/         # Splunk/Analytics/Management orchestration
  clients/             # Splunk, Analytics, Management, Vertex
  transport/           # shared HTTP transport, TLS, timeout, errors
  auth/                # service auth, shared APIC Token Manager
  llm/                 # buildLlmContext, outbound boundary, response contract
  observability/       # logger, context, metrics, redaction
  config/              # validated startup configuration
  main.ts
tests/                 # synthetic fixtures, local mocked transport

No HTTP dependency in analyzeTransaction use case; future MCP adapter invokes same use case. No LLM-based authorization, execution or tool calls in V2.

## Logical contracts (illustrative)
- AnalyzeInput: { transaction_id: string }
- RequestContext: request_id, transaction_id, startTime
- AcquisitionResult: source events (original payload), normalized technical fields, identity, coverage/warnings, selected spec optional.
- TransactionAnalysisResult: chain, observed failures, evidence refs, contract status/reason, uncertainty, sources, local summary facts.
- LlmContext: instructions + relevant evidence + normalized local result + relevant spec and missing information.
- SafeLlmPayload: exact serialized body produced only by outbound boundary. Client cannot append original evidence; do not expose a generic raw-context send path.
- LlmResult: validated external response or explicit typed failure; no fabricated success.

## Error behavior
Invalid input → meaningful HTTP 400, auth failure → 401/403, confirmed not-found → 404. If no useful evidence because upstream failed → distinguish operational error, not 404. Partial evidence → local analysis and warnings, LLM if authorized/safe. LLM error → readable local fallback. Approve exact HTTP status/API shape in WP0; avoid misleading HTTP success semantics.
