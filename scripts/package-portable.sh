#!/bin/bash
# Build a portable bundle for Linux or Windows:
#   scripts/package-portable.sh linux|windows <version> <dist-dir>
# The bundle contains a Node 22 runtime, so the target needs no Node.js installed.
set -euo pipefail

TARGET="${1:?usage: package-portable.sh linux|windows <version> <dist-dir>}"
VERSION="${2:?version required}"
DIST="${3:-dist}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

bash scripts/package-runtime.sh "$STAGE/runtime"

OUT_DIR="$DIST/owlgate-${VERSION}-${TARGET}-x64"
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"
cp -r "$STAGE/runtime/." "$OUT_DIR/"

NODE_INDEX="https://nodejs.org/dist/latest-v22.x"

case "$TARGET" in
  linux)
    FILE=$(curl -fsSL "$NODE_INDEX/" | grep -oE 'node-v22\.[0-9.]+-linux-x64\.tar\.gz' | head -n 1)
    curl -fsSL "$NODE_INDEX/$FILE" -o "$STAGE/node.tar.gz"
    mkdir -p "$OUT_DIR/runtime"
    tar -xzf "$STAGE/node.tar.gz" -C "$STAGE"
    NODE_DIR="${FILE%.tar.gz}"
    cp "$STAGE/$NODE_DIR/bin/node" "$OUT_DIR/runtime/node"
    chmod +x "$OUT_DIR/runtime/node"
    cp LICENSE "$OUT_DIR/LICENSE"

    cat > "$OUT_DIR/start.sh" <<'SH'
#!/bin/sh
# OwlGate portable server. Data (database, certs, recordings) lives in ./data.
cd "$(dirname "$0")" || exit 1
export DATA_DIR="${DATA_DIR:-$PWD/data}"
export PORT="${PORT:-7443}"
export NODE_ENV=production
export NODE_OPTIONS="--openssl-legacy-provider"
exec ./runtime/node packages/server/dist/index.js
SH
    chmod +x "$OUT_DIR/start.sh"

    cat > "$OUT_DIR/owlgate.service" <<'UNIT'
[Unit]
Description=OwlGate remote access gateway
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/owlgate
Environment=PORT=7443
Environment=DATA_DIR=/opt/owlgate/data
Environment=OWLGATE_TLS=on
ExecStart=/opt/owlgate/start.sh
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT

    tar -czf "$DIST/owlgate-${VERSION}-linux-x64.tar.gz" -C "$DIST" "$(basename "$OUT_DIR")"
    echo "Built $DIST/owlgate-${VERSION}-linux-x64.tar.gz"
    ;;

  windows)
    FILE=$(curl -fsSL "$NODE_INDEX/" | grep -oE 'node-v22\.[0-9.]+-win-x64\.zip' | head -n 1)
    curl -fsSL "$NODE_INDEX/$FILE" -o "$STAGE/node.zip"
    unzip -jo "$STAGE/node.zip" '*/node.exe' -d "$OUT_DIR" >/dev/null
    cp LICENSE "$OUT_DIR/LICENSE"

    cat > "$OUT_DIR/start.cmd" <<'CMD'
@echo off
REM OwlGate portable server. Data (database, certs, recordings) lives in .\data
cd /d "%~dp0"
if "%DATA_DIR%"=="" set DATA_DIR=%CD%\data
if "%PORT%"=="" set PORT=7443
set NODE_ENV=production
set NODE_OPTIONS=--openssl-legacy-provider
node.exe packages\server\dist\index.js
CMD

    (cd "$DIST" && rm -f "owlgate-${VERSION}-windows-x64.zip" && \
      zip -qr "owlgate-${VERSION}-windows-x64.zip" "$(basename "$OUT_DIR")")
    echo "Built $DIST/owlgate-${VERSION}-windows-x64.zip"
    ;;

  *)
    echo "Unknown target: $TARGET" >&2
    exit 1
    ;;
esac
