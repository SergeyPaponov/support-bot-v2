# Harness — clean Codex workflow

This is a repository-level workflow, not an installed global Codex environment. Use new Codex task/environment with clean instructions; inspect active branch and repository-level rules before writing. Do not merge legacy skills or instructions by default. The provided support-bot-start skill contains a short repeatable workflow; confirm skill discovery in chosen Codex installation.

## WP0
No npm install/runtime checks needed before implementation scaffold. Inspect repo read-only, inventory existing clients/tests/docs and identify exact proven baseline SHA. Do not access real services or extract real secrets. Mark tests not run (WP0 only).

## WP1 onward
Use the approved Node version, package manager and lockfile. Install only approved dependencies in a disposable environment with npm ci once lockfile exists. Use existing corporate proxy/CA config when needed; never disable global TLS to install dependencies. No real env files or secrets. Use mocked local fixtures. A failing install, missing tool or unavailable network is a blocker, not permission to change dependency versions or weaken checks.

Required standard npm scripts: typecheck, build, test; lint optional if adopted. npm test must be non-interactive and offline (except local fixtures). scripts/check.sh requires all three and runs lint when configured. For targeted edits run relevant subset additionally. At WP completion run full script and report results; max 3 fix cycles per failure; stop if unresolved.

## Definition of done
Owner-approved scope only; record files and evidence; all relevant checks run and passing or explicitly blocked; acceptance criteria verified; no unstated changes to architecture/security contracts; no real deployment. Report risks, omissions and next decision; await owner acceptance.
