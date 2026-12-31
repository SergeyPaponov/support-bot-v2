# Support Bot V2 — agent instructions

- Work only on the owner-approved WP and branch. Never modify legacy branches, push, deploy, change live infrastructure or call real upstream services without explicit authorization.
- REQUIREMENTS.md is the canonical scope; use ARCHITECTURE.md for boundaries, SECURITY.md for data handling, OBSERVABILITY.md for logs, ROADMAP.md for WP acceptance and DECISIONS.md for recorded decisions. Read only relevant sections. Prior legacy instructions, prompts, tests and approvals are not automatically V2 requirements.
- Preserve original evidence in trusted analysis. Never reintroduce distributed disclosure checks, multiple sanitizer passes, identity withholding, global masking or duplicate validation. One outbound security boundary owns the exact LLM payload.
- Prefer small, explicit TypeScript modules and typed contracts. Do not add abstraction, dependencies, mechanisms or change approved contracts without a concrete reason. Ask owner before material scope, architecture, security or interface changes.
- English code, comments, identifiers, logs and API messages. Documentation may be Russian. No real secrets in code, test fixtures, logs or reports.
- Use synthetic local fixtures/mocks for automated tests. After code changes run relevant checks; after WP1, run scripts/check.sh for completion (typecheck, build, test; lint if configured). Never weaken checks or hide failures to pass. On failure diagnose, fix and repeat; at most three fix cycles. If still failing, stop and report exact commands, failures and blocker. Do not claim unrun checks passed.
- Keep dependencies locked; no unapproved package upgrades, destructive git commands or background work. Avoid changing unrelated files.
- Deliver a concise WP report: scope, files, evidence/tests, failures/limitations, owner decisions needed. Do not start the next WP automatically.
