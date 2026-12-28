# Deployment & release pipeline

OwlGate ships four artefacts from one Git tag, all built by
[`.github/workflows/release.yml`](../.github/workflows/release.yml):

| Artefact | File | Runtime |
|---|---|---|
| Docker image (multi-arch) | `ghcr.io/<owner>/<repo>:<version>` | Node 22 in the image |
| Linux portable tarball | `owlgate-<version>-linux-x64.tar.gz` | bundled Node 22 |
| Windows portable zip | `owlgate-<version>-windows-x64.zip` | bundled `node.exe` |
| fnOS package | `owlgate-<version>-fnos.fpk` | platform `nodejs_v22` |

CI ([`ci.yml`](../.github/workflows/ci.yml)) runs on every push/PR: build, both test suites,
and a Docker build + `/health` smoke test.

## Before publishing to GitHub

1. The repository slug is already wired to `aiuc-labs/owlgate` (`README*.md`,
   `packages/server/src/routes/version.ts`, sidebar GitHub links). The update check can be
   pointed elsewhere at runtime with `OWLGATE_GITHUB_REPO=<owner>/<repo>`.
2. Repo → Settings → Actions → General: allow Actions to create releases and packages
   (default `GITHUB_TOKEN` with `contents: write`, `packages: write` is already requested by
   the workflow).
3. Push a tag:
   ```bash
   git tag 1.3.0 && git push origin 1.3.0
   ```
   or run **Actions → Release → Run workflow** with a version input.
4. First publish makes the GHCR package private — flip it to public under
   *Packages → owlgate → Package settings* if you want anonymous pulls.

## Docker

Generate the encryption key **before** the first start, then start the stack:

```bash
KEY=$(openssl rand -hex 32)                       # 64 hex chars — keep this value
sed "s/^OWLGATE_ENCRYPTION_KEY=.*/OWLGATE_ENCRYPTION_KEY=$KEY/" \
  .env.example > .env                             # .env now carries the key
docker compose up -d      # pulls OWLGATE_IMAGE, or `docker compose build` for local
```

`OWLGATE_ENCRYPTION_KEY` is the AES-256 key for every credential OwlGate stores; the same
value must be present on every restart, so save it outside `./data` (lost key = every saved
password and SSH key has to be re-entered). Leaving it empty still boots, but the container
falls back to `/app/data/encryption.key` sitting next to the ciphertext and logs
`SECURITY WARNING — INSECURE KEY STORAGE` — fine for a throwaway test, not for production.

Data (SQLite DB, certs, recordings, logs) lives in `./data`. The image serves HTTPS on 7443
with a self-signed certificate unless you mount your own:

```yaml
    environment:
      TLS_CERT_PATH: /certs/fullchain.pem
      TLS_KEY_PATH: /certs/privkey.pem
    volumes:
      - ./certs:/certs:ro
```

## Linux (portable)

```bash
tar -xzf owlgate-1.3.0-linux-x64.tar.gz
cd owlgate-1.3.0-linux-x64
./start.sh                        # https://<host>:7443, data in ./data
```

As a service: copy the tree to `/opt/owlgate`, then

```bash
sudo cp owlgate.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now owlgate
```

## China / restricted networks

`ghcr.io` blob downloads are often throttled from mainland China (a 36 MB layer can stall
indefinitely). Pull through a GHCR accelerator and retag:

```bash
docker pull ghcr.dockerproxy.net/aiuc-labs/owlgate:1.3.0
docker tag  ghcr.dockerproxy.net/aiuc-labs/owlgate:1.3.0 ghcr.io/aiuc-labs/owlgate:1.3.0
```

Verified on a fnOS NAS in mainland China: a direct `ghcr.io` pull retried forever on one
36 MB layer; `ghcr.dockerproxy.net` completed the 319 MB image in ~8 minutes. Also working at
the time of testing: `ghcr.1ms.run`, `ghcr.chenby.cn` (exchange the host in the two commands
above). `ghcr.m.daocloud.io` (allowlist) and `docker.1panel.live` refused the image.

## Windows (portable)

Unpack the zip and double-click `start.cmd` (or run it from `cmd`). The bundle contains
`node.exe`; no Node.js installation is needed. Data goes to `.\data`, UI on
`https://localhost:7443`.

For a service, wrap `start.cmd` with NSSM or Task Scheduler (“At startup”, run as a dedicated
user).

## fnOS (飞牛)

On fnOS use the `.fpk` — it is the supported deployment there. The Docker image is for
other hosts; running it on the NAS only adds a second, redundant copy.

The `.fpk` installs to `/var/apps/owlgate` and reuses the platform runtime `nodejs_v22`.

1. 应用中心 → 手动安装 → choose `owlgate-<version>-fnos.fpk`.
2. First start creates `@appdata/owlgate/data`; logs: `@appdata/owlgate/app.log`.
3. Two entries are registered:
   - unified gateway (default): `https://<NAS>:<port>/app/owlgate` — LAN and FN Connect, reuses the NAS session;
   - optional LAN port: `http://<NAS>:<port>/app/owlgate/`, default `18200`, allowed 1024-65535,
     configurable in the install wizard and in 应用设置 → 访问端口 (blank keeps the value; an occupied
     port is rejected with the owning process). Plain HTTP, no NAS session — OwlGate asks for its own login.
   The app itself listens on `127.0.0.1:19080` only (plain HTTP, `BASE_PATH=/app/owlgate`);
   `gateway/gateway.js` owns `${TRIM_APPDEST}/app.sock` (gateway) plus the optional
   `0.0.0.0:<port>` listener and proxies HTTP and WebSocket upgrades.

Build locally (needs [fnpack](https://static2.fnnas.com/fnpack/fnpack-1.2.3-linux-amd64)):

```bash
npm ci && npm run build
bash scripts/package-fnos.sh 1.3.1 dist-artifacts
```

### Where the key file is / diagnostics

- key material: `@appdata/<app>/encryption.env` (0600), exposed to the service as `OWLGATE_ENCRYPTION_KEY`;
- downloadable copy: **文件管理 → 应用文件 → owlgate → `OWLGATE-ENCRYPTION-KEY.txt`**, plus `@appdata/owlgate/ENCRYPTION-KEY.txt`;
- copies are refreshed on every start; if one is deleted the same key is recovered from another copy — only when all are gone does a new key get generated (which makes existing encrypted credentials unreadable);
- diagnostics: `bash /vol1/@appcenter/owlgate/scripts/fnos-doctor.sh` prints version, key locations, listeners, account lock state and port config; `fnos-reset-admin.sh` resets a password / unlocks.

### Login sessions

The login page has a "Remember me for 7 days on this device" switch (on by default):

- checked: the token and cookie live for 7 days, and the token is also stored in this
  browser's localStorage, so environments that drop cookies (the fnOS app / WebViews) still
  stay signed in for 7 days;
- unchecked: only a session cookie is issued (gone when the browser closes) and the token
  stays in sessionStorage;
- the administrator's "maximum session length" setting remains the upper bound.

> Changelog convention: Keep the manifest changelog to short, user-visible bullet points (one line per release); the first release just states that plus the feature scope.

> `manifest` `version` is the single source: the vite build reads it first, the server `/api/v1/version` prefers `TRIM_APPVER`, and Docker/portable builds fall back to `package.json`.

## Release signing (fnOS)

- Tool: `fnpack` 1.3.4+ (https://developer.fnnas.com/docs/cli/fnpack/); older builds have no `fnpack cert` and cannot sign.
- Key/certificate live in the local hidden directory `~/Dev/.pki/` (`developer.key` 600, `developer.crt`; they must pair).
- Import and build:
  ```bash
  fnpack cert import -key ~/Dev/.pki/developer.key -crt ~/Dev/.pki/developer.crt
  fnpack cert status
  FNPACK_KEY=~/Dev/.pki/developer.key FNPACK_CERT=~/Dev/.pki/developer.crt \
    bash scripts/package-fnos.sh <version> dist-artifacts
  ```
- A signed package carries `META-INF/signature.json` (RSA-SHA256 + certificate fingerprint); `--nosign` is for local debugging only and cannot be published.
- The certificate is valid for one year; after renewal just `fnpack cert import -crt <new cert>`.

## Behind a reverse proxy (TLS terminated elsewhere)

```yaml
environment:
  OWLGATE_TLS: "off"      # serve plain HTTP; cookies stop carrying Secure
  BASE_PATH: /remote      # optional sub-path
```

Point the proxy at `http://owlgate:7443` and forward `Host`, `X-Forwarded-For`,
`X-Forwarded-Proto` (WebSocket upgrade must be allowed for RDP/SSH/VNC/Telnet/Web apps).

## Packaging scripts

| Script | Purpose |
|---|---|
| `scripts/package-runtime.sh <dir>` | Stage built client + server + production `node_modules` |
| `scripts/package-portable.sh linux\|windows <version> <dist>` | Portable bundle with bundled Node |
| `scripts/package-fnos.sh <version> <dist>` | Stage runtime into `fnos/` and run `fnpack build` |
