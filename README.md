<div align="center">

# OwlGate

**English** | [简体中文](README.zh-CN.md)
### <img src="packages/client/public/favicon.png" width="96" alt="OwlGate">


### Self-host your entire remote access stack in one Docker container — 11 protocols, one interface: RDP, SSH, VNC, Telnet, SMB, SFTP, FTP, MySQL, PostgreSQL & Web apps (optional Moonlight).


[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Latest Release](https://img.shields.io/github/v/release/aiuc-labs/owlgate?label=release)](https://github.com/aiuc-labs/owlgate/releases/latest)
[![Docker Image](https://img.shields.io/badge/ghcr.io-aiuc-labs%2Fowlgate-blue?logo=docker)](https://ghcr.io/aiuc-labs/owlgate)

**No middleware. No Java. No server relay. WebAssembly-native RDP running directly in your browser — zero overhead across all protocols.**

[Quick Start](#-quick-start) · [Configuration](#️-configuration) · [Deployment](docs/DEPLOYMENT.md)

[Quick Start](#-quick-start) · [Configuration](#️-configuration)
</div>

---

## 🚀 Why OwlGate?

Most browser-based remote access tools relay your display through a server-side engine, adding latency and complexity. OwlGate's RDP client runs **entirely in your browser** using WebAssembly — pixel-perfect, low-latency RDP with no middleware, no Java, and no extra containers.

> **One container. Zero dependencies.** Open your browser and connect.

---

## ✨ Highlights

| | Feature | What you get |
|:-:|---|---|
|| **11 protocols** | RDP (WebAssembly), SSH, VNC, Telnet, SMB, SFTP, FTP, PostgreSQL, MySQL, Web apps (HTTP/WS reverse proxy) — plus optional Moonlight |
|| **Split-pane workspace** | Unlimited sessions side by side with drag-and-drop tabs |
|| **Session recording & audit** | Encrypted RDP video, SSH asciinema, command-level audit log with auto-redacted passwords, file activity tracking |
|| **Credential library** | Reusable username/password and SSH key credentials; rotate a password once and every connection follows |
|| **Granular RBAC** | 30 fine-grained permissions, custom roles, per-connection sharing, protocol-level access control |
|| **Auth flexibility** | Local accounts, LDAP/AD, OpenID Connect (SSO), MFA (TOTP), IP access rules |
|| **Alerting** | SMTP, Telegram, Slack, Webhook channels with a no-code rule builder |
|| **Encrypted backup & restore** | Single-file `.geb` backup with AES-256 encryption |

👉 **[Full feature list →](#-highlights)**

---

## 🐳 Quick Start

### Docker Compose

**Step 1 — generate the encryption key first.** OwlGate encrypts every stored credential with it, so it must exist before the first start:

```bash
# generate a fresh 64-hex-char key and store it in .env
printf 'OWLGATE_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 32)" > .env
```

Keep secrets elsewhere? Run `openssl rand -hex 32` once, then paste the 64-char output into `OWLGATE_ENCRYPTION_KEY=` in `.env` (never commit `.env`). `docker compose` reads that file automatically.

**Step 2 — create `docker-compose.yml`:**

```yaml
# docker-compose.yml
services:
  owlgate:
    image: ghcr.io/aiuc-labs/owlgate:latest
    container_name: owlgate
    restart: unless-stopped
    ports:
      - '7443:7443'
    volumes:
      - ./data:/app/data
    environment:
      - OWLGATE_ENCRYPTION_KEY=${OWLGATE_ENCRYPTION_KEY}   # from .env
```

**Step 3 — start it:**

```bash
docker compose up -d
```

### Docker Run

```bash
# generate the key once, keep the file — every restart must reuse the same value
printf 'OWLGATE_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 32)" > owlgate.env

docker run -d \
  --name owlgate \
  --restart unless-stopped \
  -p 7443:7443 \
  -v ./data:/app/data \
  --env-file owlgate.env \
  ghcr.io/aiuc-labs/owlgate:latest
```

> [!IMPORTANT]
> **Keep this key.** It is the only way to decrypt the credentials in `./data` — if you lose it or change it, every saved password and SSH key becomes unreadable and must be re-entered. Back it up somewhere safe (e.g. a password manager), separately from `./data`.
>
> If you skip it, the container still starts but generates `/app/data/encryption.key` next to the database and logs a red `SECURITY WARNING — INSECURE KEY STORAGE`. The key then lives in the same volume as the ciphertext, so anyone who can read `./data` can decrypt everything: acceptable for a throwaway test, not for production. The value must be 64 hex chars (or 32 bytes base64) — anything else makes the container exit with `FATAL: Invalid OWLGATE_ENCRYPTION_KEY`.

Then open **`https://<YOUR_IP>:7443`** and create your admin account on first launch.

> [!NOTE]
> The browser will warn about the self-signed certificate. Accept the exception to proceed, or [bring your own cert](#️-configuration).

---

## ⚙️ Configuration

### Core

| Variable | Default | Description |
|---|---|---|
| `OWLGATE_ENCRYPTION_KEY` | *(auto-generated file)* | 64-char hex AES-256 key used to encrypt stored credentials. **Generate it before the first start** with `openssl rand -hex 32` and keep it — the same value must be present on every restart. See [Quick Start](#-quick-start). |
| `PORT` | `7443` | HTTPS port |
| `DATA_DIR` | `/app/data` | Database, certs, recordings, and logs |
| `TLS_CERT_PATH` / `TLS_KEY_PATH` | *(auto)* | Custom TLS certificate & key paths |
| `BASE_PATH` | `/` *(root)* | URL path prefix for serving behind a reverse proxy (e.g. `/sys/ftp`). Plain path segments only (`A-Z a-z 0-9 . _ ~ -`); leading/trailing slashes are normalized. |

### Authentication

| Variable | Default | Description |
|---|---|---|
| `OIDC_TOKEN_AUTH_METHOD` | `client_secret_basic` | OIDC token endpoint client auth: `client_secret_basic` (or `basic`) or `client_secret_post` (or `post`). |

> **Note:** If no encryption key is set, OwlGate auto-generates one at `/app/data/encryption.key` and shows a warning banner. Fine for a home lab — not recommended for production.

👉 **[Full configuration reference →](#️-configuration)**

---

## 🌙 Optional: Moonlight / Sunshine

Moonlight is **off by default**. The helper it uses, [moonlight-web-stream](https://github.com/MrCreativ3001/moonlight-web-stream), is GPL-3.0 and is not bundled — OwlGate itself stays MIT.

> [!TIP]
> Enable it by setting `ENABLE_MOONLIGHT` to `1`, `true`, or `yes`.

```yaml
services:
  owlgate:
    environment:
      - ENABLE_MOONLIGHT=1
```

On start, the entrypoint downloads a pinned release into `/opt/moonlight-web` and Moonlight appears in the protocol picker. PIN pairing uses the Sunshine web UI.

When the variable is unset, Moonlight is hidden; stored Moonlight connections are kept and return if you enable it later.

See [THIRD_PARTY.md](THIRD_PARTY.md) for the license note and pinned release.

---

## 🔌 API

Personal access tokens plus a REST API (connections/folders CRUD, SSH one-off exec and persistent sessions) with an OpenAPI description:

- Create or revoke tokens in the app: **Settings → API Access** (each token is scoped and can expire).
- Swagger UI: `…/api/docs` on your instance (OpenAPI JSON: `…/api/openapi.json`).
- Endpoint reference, scopes and curl examples: [`docs/API.md`](docs/API.md).
- MCP server (Streamable HTTP, PAT auth): see [`docs/MCP.md`](docs/MCP.md) — endpoint `…/mcp`.

## 🔄 Updating

```bash
docker compose pull && docker compose up -d
```

---

## 🛠️ Building from Source

```bash
git clone https://github.com/aiuc-labs/owlgate && cd owlgate

# With Docker
docker compose up --build -d

# Without Docker (Node.js 20+)
npm install && npm run build && npm start
```

---

## 📄 License

[MIT](LICENSE)
