# Codex task: Support Bot V2 — WP0 (architecture restart)

Use the provided **Support Bot V2 Clean Baseline** as the authoritative proposed V2 scope. Existing support-bot V1 is reference material only. Do not continue legacy WP7.x.

## Objective
Prepare a clean V2 implementation plan with selective reuse of proven V1 components, not a refactor of the entire legacy tree. Work read-only until the owner approves the actual migration plan.

## Tasks
1. Read new AGENTS.md and relevant baseline docs (requirements, architecture, security, observability, decisions, roadmap). Identify current repository/branch/SHA and candidate V1 stable baseline. If unavailable, report blocker, do not assume a SHA.
2. Inventory the actual code and tests: Splunk client and queries, API Analytics, Management, token manager, Vertex connector, transport, normalization, observability, REST, OpenShift. For each, recommend port/adapt/reimplement/exclude, file paths, dependencies, relevant test evidence and rationale. Explicitly list obsolete disclosure mechanisms and checks that must not enter V2. Do not copy files yet. Determine whether accountMismatch has independent legitimate correlation purpose.
3. Propose a safe new V2 branch/tree strategy retaining original V1 SHA and history. No branch changes, commits, pushes, deletions or deployment in WP0.
4. Draft API/request/report/fallback contracts and synthetic examples; normal response must be LLM-formatted readable report of local findings, not raw event output. Valid model content unchanged. Degraded fallback readable and explicit. Specify status, content type, schema and source evidence IDs. Reconcile exact Vertex contract.
5. Propose Node runtime/package versions, shared transport, config schema, logging/metrics, TLS debug/production rules, test and harness setup; list data-classification and destination decisions needed. No credentials or real bank data.
6. Produce owner review report and proposed WP1 acceptance criteria; map to requirement IDs, flag ambiguity/conflict, do not invent requirements. Separate verified V1 findings from assumptions. Note checks not executed because WP0 is read-only.

## Exit
Return WP0 READY_FOR_OWNER_REVIEW or BLOCKED and explain why. Await explicit owner approval before implementation, migration, branch creation or deployment. No next WP automatically.
