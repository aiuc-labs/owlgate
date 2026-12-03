#!/bin/bash
# Stage a self-contained production tree (built client + server + prod node_modules)
# into $1. Expects `npm run build` to have run already.
#
# Used by the release pipeline for the Linux tarball, the Windows zip and the fnOS package.
set -euo pipefail

OUT="${1:?usage: package-runtime.sh <out-dir>}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

rm -rf "$OUT"
mkdir -p "$OUT"

# Production dependencies only. The client is prebuilt, so its dev deps are not needed.
npm ci --omit=dev --ignore-scripts --no-audit --no-fund --workspace=packages/server --include-workspace-root

cp package.json "$OUT"/
cp -r node_modules "$OUT"/

mkdir -p "$OUT/packages/server" "$OUT/packages/client"
cp packages/server/package.json "$OUT/packages/server/"
cp packages/client/package.json "$OUT/packages/client/"
cp -r packages/server/dist "$OUT/packages/server/"
cp -r packages/client/dist "$OUT/packages/client/"

# sql.js ships every build variant it ever produced; only sql-wasm.js/.wasm is loaded.
if [ -d "$OUT/node_modules/sql.js/dist" ]; then
  find "$OUT/node_modules/sql.js/dist" -type f ! -name 'sql-wasm.js' ! -name 'sql-wasm.wasm' -delete
fi

echo "Staged runtime in $OUT ($(du -sh "$OUT" | cut -f1))"
