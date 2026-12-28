# OwlGate API

The web UI and the public API share one server. Everything below is also browsable with
Swagger UI at **`/api/docs`** (OpenAPI JSON at `/api/openapi.json`).

## Authentication

Two ways in:

| Caller | Header | Notes |
| --- | --- | --- |
| Personal access token | `Authorization: Bearer ogp_…` | Recommended for scripts; restricted to the token's scopes |
| Browser session | `owlgate_token` cookie (or the JWT from `/api/v1/auth/login`) | Full access, the same as the web UI |

Create tokens in **Settings → API Access** or with `POST /api/v1/api-tokens`. The plaintext is
returned once. Scopes:

| Scope | Allows |
| --- | --- |
| `assets:read` | List/read connections and folders |
| `assets:write` | Create/edit/delete connections and folders |
| `ssh:exec` | One-off SSH commands |
| `ssh:session` | Persistent SSH sessions (and commands on them) |
| `audit:read` | Read the audit log |
| `admin` | Everything above (admin accounts only) |

Tokens inherit the owner's role permissions as well — a token cannot do more than its user.

## Assets

```
GET    /api/v1/assets?page=1&pageSize=50&protocol=ssh&groupId=…&q=…&tag=…
POST   /api/v1/assets
GET    /api/v1/assets/{id}
PUT    /api/v1/assets/{id}
DELETE /api/v1/assets/{id}

GET    /api/v1/assets/groups
POST   /api/v1/assets/groups          { "name": "prod", "parentId": null }
PUT    /api/v1/assets/groups/{id}
DELETE /api/v1/assets/groups/{id}
```

The flat, paginated listing is used whenever a query parameter is present; without parameters
the response is the tree the UI consumes. Connection payloads follow the web UI (`name`,
`protocol`, `host`, `port`, `username`, `password`, `privateKey`, `groupId`, `tags`,
`extraConfig`); secrets are never echoed back, only `hasPassword` / `hasPrivateKey`.
Web bookmarks take `extraConfig: { "url": "https://…" }`.

```bash
curl -H "Authorization: Bearer $PAT" "$BASE/api/v1/assets?page=1&pageSize=20&protocol=ssh"
```

## SSH

```
POST   /api/v1/ssh/exec                     one command, fresh connection
POST   /api/v1/ssh/sessions                 persistent connection
GET    /api/v1/ssh/sessions
POST   /api/v1/ssh/sessions/{id}/exec       more commands on that connection
DELETE /api/v1/ssh/sessions/{id}
```

Target selection: either `connectionId` (an existing SSH asset; host/port/credentials come from
it) or an ad-hoc `host`/`port` with `username` + `password` or `privateKey` (+ `passphrase`).
Explicit `username`/`password`/`privateKey` override what the asset stores, so an existing asset
can be driven with another account.

```bash
# one-off
curl -X POST -H "Authorization: Bearer $PAT" -H 'Content-Type: application/json' \
  -d '{"connectionId":"<id>","command":"uptime"}' "$BASE/api/v1/ssh/exec"

# persistent session, two commands, then close
SID=$(curl -s -X POST -H "Authorization: Bearer $PAT" -H 'Content-Type: application/json' \
  -d '{"host":"10.0.0.9","username":"ops","privateKey":"…"}' \
  "$BASE/api/v1/ssh/sessions" | jq -r .id)
curl -X POST -H "Authorization: Bearer $PAT" -H 'Content-Type: application/json' \
  -d '{"command":"cd /srv && ls -la"}' "$BASE/api/v1/ssh/sessions/$SID/exec"
curl -X DELETE -H "Authorization: Bearer $PAT" "$BASE/api/v1/ssh/sessions/$SID"
```

Results contain `stdout`, `stderr`, `exitCode`, `signal`, `durationMs`, `truncated`,
`timedOut` and the negotiated `hostFingerprint`. Sessions are commands-only (no PTY): each
`exec` opens a new channel on the same connection, so shell state such as `cd` does not carry
over — pass `workdir` or `cd` inside the command.

### Limits and safety

- `timeoutSec` default 30, max 300; `maxBytes` default 1 MiB, max 8 MiB.
- Command deny list on by default (`api.ssh.denylist_enabled`, set to `false` to disable):
  recursive `rm -rf /`, `mkfs`, raw `dd` to block devices, shutdown/reboot, fork bombs,
  `chmod 777 /`, moving `/`, and `curl … | sh`.
- Host keys: pass `hostFingerprint` to pin one; otherwise the first connection trusts and the
  fingerprint is returned (and saved on the asset when `connectionId` is used).
- Persistent sessions expire after 15 idle minutes, max 10 per user, and are dropped on restart.
- Every exec/session open/close is written to the audit log (`api.ssh.*`), as are token
  create/revoke events (`api.token.*`).
- Tokens are rate-limited to 240 requests/minute.

## Meta

```
GET /api/v1/version
GET /api/health
GET /api/openapi.json
GET /api/docs
```
