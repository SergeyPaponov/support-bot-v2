---
name: support-bot-start
description: Start or review an approved Support Bot V2 work package, establish scope and repo baseline, then perform the agreed local validation workflow. Use at WP start or handoff, not to add new features autonomously.
---

# Workflow
1. Read root AGENTS.md and the requested WP's ROADMAP entry. Establish branch/SHA and approved WP. Read relevant requirements and decisions only; reject ambiguous scope by asking the owner.
2. WP0 is read-only inventory. For implementation WPs, inspect relevant files/tests; keep trusted analysis separate from the single outbound boundary and preserve readable LLM report/fallback.
3. Use synthetic fixtures. Follow HARNESS.md, run relevant local tests and scripts/check.sh at completion. No actual upstream or production access.
4. If a check fails, diagnose/fix/rerun at most three cycles; do not weaken validation. Report failures instead of hiding them.
5. Summarize changed files, requirement coverage, checks/results, limitations and owner decisions; await acceptance. Do not start another WP.
