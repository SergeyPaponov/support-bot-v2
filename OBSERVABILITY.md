# Observability — mandatory foundation and release criteria

Implement in WP1, extend each subsequent WP. Structured JSON logs for OpenShift stdout/stderr and readable single-line console format for local debugging. Optional rotated file logs only when enabled and authorized (legacy 5 MB × 5 is a candidate, confirm deployment). No double-emission of sensitive payloads.

## Schema
timestamp (UTC ISO8601), level, event, message, component, operation, request_id, transaction_id (when validated and permitted), duration_ms when relevant, status/outcome, source; error.name/message/stack and HTTP status/body diagnostics where allowed. Stages log start/end/error and duration; useful decision reasons, missing evidence, fallback status. No HMAC on transaction ID. Correlation across concurrent requests via AsyncLocalStorage. No duplicate setters. Do not log raw unvalidated malformed input as if safe.

## Required events
- service.start/config.summary (no secrets), ready/unready, shutdown, health dependency outcomes.
- analysis.start/end, validation error, chain/coverage summary, correlation conflict, classification, contract result and reasons.
- splunk.search.start/end, pagination/completion/truncation, matched event count; api.identity.resolve; analytics.used/skipped and why; management.swagger.start/end.
- token.cache.hit/miss, refresh start/end, 401 retry, expiry metadata (no token values).
- http.request/response/error for every client and inbound REST: actual authorized URL (strip userinfo/secret query), method, status, elapsed, remote error context; transport failure reason/cause.
- llm.context.prepared, outbound.boundary.completed/rejected with counts/reason not discovered values; llm.request.start/end, response validation failure; fallback reason, no raw protected outbound context.
- metrics: requests by route/status, analysis outcome/duration, source latency/errors, token refreshes, LLM latency/outcome, fallback count, boundary rejections. No transaction/request IDs as metric labels.

## Body and credential handling
Validated inbound body with transaction_id as-is in approved internal log scope. Splunk original response available to local analyzer; configurable body logging (none/approved detailed) for authorized destination, preserving non-protected diagnostic values. Do not silently replace remote errors with generic stub; retain status and safe original message/stack. Credentials (Authorization, passwords, access tokens, API keys, client secrets, cookies, URL credentials) removed/redacted including error messages; classification-required fields protected when sink cannot store them. Payload capture must be explicitly allowed; no unconditional export of bank/PII data. No broad masking of technical identity/URL/operation. Never mutate source objects while logging. Encode logs as data to avoid log injection.

## Readable example (synthetic)
14:32:10.001 INFO  analysis.start      request_id=r-001 transaction_id=t-001
14:32:10.021 INFO  splunk.search.start request_id=r-001
14:32:10.845 INFO  splunk.search.end   duration_ms=824 events=25
14:32:10.851 INFO  analytics.skipped   reason=identity_and_evidence_sufficient
14:32:11.124 INFO  swagger.retrieved   duration_ms=271
14:32:11.129 WARN  contract.invalid    reason=missing_required_field
14:32:11.140 INFO  llm.boundary.ok     sanitized_payload_prepared=true
14:32:13.210 INFO  llm.response        status=200 duration_ms=2069
14:32:13.215 INFO  analysis.end        duration_ms=3214 mode=llm

## Acceptance
Test concurrent request IDs, source payload immutability, readable and JSON output, real (synthetic) remote 4xx/5xx errors, timeout/transport causes, stage durations, disabled body capture, enabled authorized capture, redaction even in nested/error content, no secrets in console/JSON/metrics, optional-source skipped reasons, successful LLM and degraded fallback, readiness and shutdown. Fail WP acceptance if diagnostics cannot explain why a stage failed or was skipped.
