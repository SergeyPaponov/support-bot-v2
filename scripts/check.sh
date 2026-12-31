#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
command -v node >/dev/null || { echo "Missing Node.js" >&2; exit 1; }
command -v npm >/dev/null || { echo "Missing npm" >&2; exit 1; }
[[ -f package.json && -f package-lock.json ]] || { echo "Missing package.json or package-lock.json; complete WP1 scaffold first" >&2; exit 1; }
node -e 'const p=require("./package.json"); for (const s of ["typecheck","build","test"]) if (!p.scripts?.[s]) { console.error("Missing required npm script:",s); process.exitCode=1; }'
npm run typecheck
npm run build
npm test
if node -e 'process.exit(require("./package.json").scripts?.lint ? 0 : 1)'; then
  npm run lint
fi
