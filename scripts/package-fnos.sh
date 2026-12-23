#!/bin/bash
# Build the fnOS (飞牛) .fpk package:
#   scripts/package-fnos.sh <version> <dist-dir>
# Requires fnpack in PATH (https://static2.fnnas.com/fnpack/fnpack-1.2.3-linux-amd64).
set -euo pipefail

VERSION="${1:?usage: package-fnos.sh <version> <dist-dir>}"
DIST="${2:-dist}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

command -v fnpack >/dev/null || { echo "fnpack not found in PATH" >&2; exit 1; }

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

bash scripts/package-runtime.sh "$STAGE/server"

rm -rf fnos/app/server
mkdir -p fnos/app/server
cp -r "$STAGE/server/." fnos/app/server/

# fnpack reads the version from the manifest — keep it in sync with the release tag.
sed -i.bak -E "s/^version              = .*/version              = ${VERSION}/" fnos/manifest
rm -f fnos/manifest.bak

# Executable bits are carried into the .fpk; the checkout may not preserve them.
chmod +x fnos/cmd/*

mkdir -p "$DIST"
rm -f fnos/*.fpk
# 发布包用开发者证书签名（fnpack 1.3.4+）：
#   FNPACK_KEY=~/Dev/.pki/developer.key FNPACK_CERT=~/Dev/.pki/developer.crt bash scripts/package-fnos.sh <version> dist-artifacts
if [ -n "${FNPACK_KEY:-}" ] && [ -n "${FNPACK_CERT:-}" ]; then
  echo "Signing with ${FNPACK_CERT}"
  (cd fnos && fnpack build --directory . --key "$FNPACK_KEY" --cert "$FNPACK_CERT")
else
  echo "WARNING: FNPACK_KEY/FNPACK_CERT not set - building an UNSIGNED package (local debugging only)"
  (cd fnos && fnpack build --directory .)
fi

FPK=$(ls fnos/*.fpk 2>/dev/null | head -n 1)
[ -n "$FPK" ] || { echo "fnpack produced no .fpk" >&2; exit 1; }
mv "$FPK" "$DIST/owlgate-${VERSION}-fnos.fpk"
echo "Built $DIST/owlgate-${VERSION}-fnos.fpk"
