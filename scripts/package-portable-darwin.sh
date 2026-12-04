#!/bin/bash
# Build a portable, self-contained OwlGate bundle for macOS:
#   scripts/package-portable-darwin.sh [version] [dist-dir]
#
# Produces dist/owlgate-<version>-darwin-<arch>/ plus a matching .tar.gz:
#   runtime/node            official Node 22 build (nodejs.org, checksum-verified)
#   packages/{server,client}/dist
#   node_modules            production dependencies only
#   start.sh                embedded/trusted-auth defaults (PORT, DATA_DIR, BASE_PATH)
#
# Run `npm run build` first. Unlike package-portable.sh this stages node_modules in a temp
# directory, so the repository's own node_modules (and its dev dependencies) are left alone.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [ "$(uname -s)" != "Darwin" ]; then
  echo "package-portable-darwin.sh must run on macOS (got $(uname -s))" >&2
  exit 1
fi

VERSION="${1:-$(node -p "require('./package.json').version")}"
DIST="${2:-dist}"

case "$(uname -m)" in
  arm64|aarch64) ARCH=arm64 ;;
  x86_64|amd64)  ARCH=x64 ;;
  *) echo "Unsupported macOS architecture: $(uname -m)" >&2; exit 1 ;;
esac

for f in packages/server/dist/index.js packages/client/dist/index.html; do
  [ -f "$f" ] || { echo "Missing $f — run 'npm run build' first" >&2; exit 1; }
done

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

echo "==> Staging production tree (version $VERSION, darwin-$ARCH)"
APP="$STAGE/app"
mkdir -p "$APP/packages/server" "$APP/packages/client"
cp package.json package-lock.json "$APP"/
cp packages/server/package.json "$APP/packages/server/"
cp packages/client/package.json "$APP/packages/client/"
(cd "$APP" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --workspace=packages/server --include-workspace-root >/dev/null)

cp -R packages/server/dist "$APP/packages/server/"
cp -R packages/client/dist "$APP/packages/client/"

# sql.js ships every build variant it ever produced; only sql-wasm.js/.wasm is loaded.
if [ -d "$APP/node_modules/sql.js/dist" ]; then
  find "$APP/node_modules/sql.js/dist" -type f ! -name 'sql-wasm.js' ! -name 'sql-wasm.wasm' -delete
fi

echo "==> Downloading Node 22 darwin-$ARCH runtime"
NODE_INDEX="${NODE_INDEX:-https://nodejs.org/dist/latest-v22.x}"
SHASUMS="$(curl -fsSL "$NODE_INDEX/SHASUMS256.txt")"
FILE="$(printf '%s\n' "$SHASUMS" | grep -oE "node-v22\.[0-9.]+-darwin-${ARCH}\.tar\.gz" | head -n 1)"
if [ -z "$FILE" ]; then
  echo "Could not find a Node 22 darwin-$ARCH tarball in $NODE_INDEX/SHASUMS256.txt" >&2
  exit 1
fi
EXPECTED="$(printf '%s\n' "$SHASUMS" | awk -v f="$FILE" '$2 == f { print $1; exit }')"
[ -n "$EXPECTED" ] || { echo "No checksum published for $FILE" >&2; exit 1; }

curl -fsSL "$NODE_INDEX/$FILE" -o "$STAGE/$FILE"
ACTUAL="$(shasum -a 256 "$STAGE/$FILE" | awk '{ print $1 }')"
if [ "$EXPECTED" != "$ACTUAL" ]; then
  echo "Checksum mismatch for $FILE: expected $EXPECTED, got $ACTUAL" >&2
  exit 1
fi
tar -xzf "$STAGE/$FILE" -C "$STAGE"
NODE_DIR="${FILE%.tar.gz}"

OUT_DIR="$DIST/owlgate-${VERSION}-darwin-${ARCH}"
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR/runtime"
cp -R "$APP"/. "$OUT_DIR"/
cp "$STAGE/$NODE_DIR/bin/node" "$OUT_DIR/runtime/node"
chmod +x "$OUT_DIR/runtime/node"
cp "$STAGE/$NODE_DIR/LICENSE" "$OUT_DIR/runtime/LICENSE.node.txt"
cp LICENSE THIRD_PARTY.md "$OUT_DIR"/

cat > "$OUT_DIR/start.sh" <<'SH'
#!/bin/sh
# OwlGate portable server — self-contained, uses ./runtime/node (no host Node.js required).
# Data (database, certs, recordings) lives in ./data unless DATA_DIR says otherwise.
set -eu
cd "$(dirname "$0")" || exit 1

export NODE_ENV=production
export PORT="${PORT:-7443}"
export DATA_DIR="${DATA_DIR:-$PWD/data}"
export BASE_PATH="${BASE_PATH:-/owlgate}"
export OWLGATE_TLS=off
# Embedded mode: Roost (same host) authenticates the user and injects X-Roost-User.
export OWLGATE_TRUSTED_AUTH=1
# Trusted auth only accepts loopback peers, so listen on loopback by default.
export HOST="${HOST:-127.0.0.1}"

exec ./runtime/node packages/server/dist/index.js
SH
chmod +x "$OUT_DIR/start.sh"

cat > "$OUT_DIR/README-PORTABLE.txt" <<'TXT'
OwlGate portable bundle (macOS)

Start:   PORT=17446 ./start.sh
Stop:    Ctrl-C / SIGTERM (graceful)

Environment:
  PORT                     listen port (default 7443)
  DATA_DIR                 data directory (default ./data)
  BASE_PATH                URL prefix (default /owlgate)
  OWLGATE_TRUSTED_AUTH     enabled by start.sh; accepts only loopback peers carrying
                           X-Roost-User: roost-admin (OWLGATE_TRUSTED_USER overrides)
  HOST                     listen address (default 127.0.0.1)

Health:  curl -fsS http://127.0.0.1:$PORT$BASE_PATH/health
TXT

echo "==> Bundled runtime: $("$OUT_DIR/runtime/node" -v) ($ARCH)"

COPYFILE_DISABLE=1 tar -czf "$DIST/owlgate-${VERSION}-darwin-${ARCH}.tar.gz" -C "$DIST" "$(basename "$OUT_DIR")"

echo "Built $OUT_DIR ($(du -sh "$OUT_DIR" | cut -f1))"
echo "Tarball $DIST/owlgate-${VERSION}-darwin-${ARCH}.tar.gz ($(du -sh "$DIST/owlgate-${VERSION}-darwin-${ARCH}.tar.gz" | cut -f1))"
