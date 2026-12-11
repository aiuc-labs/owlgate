<div align="center">

# OwlGate

**中文** | [English](README.md)

### <img src="packages/client/public/favicon.png" width="96" alt="OwlGate">

### 一个 Docker 容器自托管整套远程访问能力 —— 11 种协议，一个界面：RDP、SSH、VNC、Telnet、SMB、SFTP、FTP、MySQL、PostgreSQL 与 Web 应用反向代理（可选 Moonlight）。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Latest Release](https://img.shields.io/github/v/release/aiuc-labs/owlgate?label=release)](https://github.com/aiuc-labs/owlgate/releases/latest)
[![Docker Image](https://img.shields.io/badge/ghcr.io-aiuc-labs%2Fowlgate-blue?logo=docker)](https://ghcr.io/aiuc-labs/owlgate)

**无需中间件、无需 Java、无需服务端转码中继。WebAssembly 原生 RDP 直接在浏览器中运行 —— 所有协议零额外开销。**

[快速开始](#-快速开始) · [配置](#️-配置) · [部署文档](docs/DEPLOYMENT.zh-CN.md)
</div>

---

## 🚀 为什么选 OwlGate？

大多数基于浏览器的远程访问工具，都要把画面经由服务端引擎中继，从而带来延迟与复杂度。OwlGate 的 RDP 客户端使用 WebAssembly **完全在浏览器内**运行 —— 像素级清晰、低延迟，且不需要中间件、Java 或额外的容器。

> **一个容器，零依赖。** 打开浏览器即可连接。

---

## ✨ 核心特性

| | 特性 | 说明 |
|:-:|---|---|
| | **10 种协议** | RDP（WebAssembly）、SSH、VNC、Telnet、SMB、SFTP、FTP、PostgreSQL、MySQL —— 以及可选的 Moonlight |
| | **分屏工作区** | 可同时打开无限会话，标签页支持拖拽 |
| | **会话录制与审计** | 加密的 RDP 视频、SSH 的 asciinema 录制、含自动脱敏密码的命令级审计日志、文件操作追踪 |
| | **凭据库** | 用户名/密码与 SSH 私钥凭据可复用；改一次密码，所有连接同步生效 |
| | **细粒度 RBAC** | 30 项细粒度权限、自定义角色、按连接共享、按协议控制访问 |
| | **灵活的认证方式** | 本地账号、LDAP/AD、OpenID Connect（SSO）、MFA（TOTP）、IP 访问规则 |
| | **告警通知** | SMTP、Telegram、Slack、Webhook 通道，提供免代码规则构建器 |
| | **加密备份与恢复** | 单文件 `.geb` 备份，AES-256 加密 |

👉 **[完整特性列表 →](#-highlights)**

---

## 🐳 快速开始

### Docker Compose

**第一步 —— 先生成加密密钥。** OwlGate 用它加密所有存储的凭据，首次启动前就必须存在：

```bash
# 生成一个全新的 64 位十六进制密钥并写入 .env
printf 'OWLGATE_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 32)" > .env
```

密钥统一放在密码管理器里管理？先 `openssl rand -hex 32` 生成一次，再把这串 64 位字符填到 `.env` 的 `OWLGATE_ENCRYPTION_KEY=`（`.env` 切勿提交到仓库）。`docker compose` 会自动读取该文件。

**第二步 —— 创建 `docker-compose.yml`：**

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
      - OWLGATE_ENCRYPTION_KEY=${OWLGATE_ENCRYPTION_KEY}   # 来自 .env
```

**第三步 —— 启动：**

```bash
docker compose up -d
```

### Docker Run

```bash
# 密钥只生成一次并保留文件 —— 每次重启必须用同一个值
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
> **务必备份这个密钥。** 它是解密 `./data` 中凭据的唯一手段 —— 丢失或改动后，所有已保存的密码与 SSH 密钥都将无法解密，只能重新录入。请单独存放在密码管理器等地方，不要与 `./data` 放在一起。
>
> 不设置也能启动：容器会自动生成 `/app/data/encryption.key` 并在日志里打一条红色的 `SECURITY WARNING — INSECURE KEY STORAGE`。此时密钥和密文同处一个卷，任何能读到 `./data` 的人都能解密全部内容 —— 只适合临时测试，不要用于生产。取值必须是 64 位十六进制（或 32 字节 base64），否则容器会以 `FATAL: Invalid OWLGATE_ENCRYPTION_KEY` 退出。

随后打开 **`https://<你的IP>:7443`**，首次启动时创建管理员账号。

> [!NOTE]
> 浏览器会提示自签名证书不安全，接受例外即可继续，也可以[使用自己的证书](#️-configuration)。

---

## ⚙️ 配置

### 核心参数

| 变量 | 默认值 | 说明 |
|---|---|---|
| `OWLGATE_ENCRYPTION_KEY` | *（自动生成文件）* | 用于加密存储凭据的 64 位十六进制 AES-256 密钥。**首次启动前就要生成**（`openssl rand -hex 32`）并妥善保管，每次重启都必须使用同一个值。详见[快速开始](#-快速开始)。 |
| `PORT` | `7443` | HTTPS 端口 |
| `DATA_DIR` | `/app/data` | 数据库、证书、录制文件与日志目录 |
| `TLS_CERT_PATH` / `TLS_KEY_PATH` | *（自动）* | 自定义 TLS 证书与私钥路径 |
| `BASE_PATH` | `/` *（根路径）* | 挂在反向代理后面时的 URL 路径前缀（例如 `/sys/ftp`）。仅支持普通路径片段（`A-Z a-z 0-9 . _ ~ -`），首尾斜杠会被归一化 |

### 认证

| 变量 | 默认值 | 说明 |
|---|---|---|
| `OIDC_TOKEN_AUTH_METHOD` | `client_secret_basic` | OIDC token 端点的客户端认证方式：`client_secret_basic`（或 `basic`）或 `client_secret_post`（或 `post`） |

> **说明：** 若未设置加密密钥，OwlGate 会自动在 `/app/data/encryption.key` 生成一个，并在界面显示警告横幅。自用实验环境可接受，生产环境不建议。

👉 **[完整配置参考 →](#️-configuration)**

---

## 🌙 可选：Moonlight / Sunshine

Moonlight **默认关闭**。它依赖的辅助组件 [moonlight-web-stream](https://github.com/MrCreativ3001/moonlight-web-stream) 采用 GPL-3.0 许可，未随项目打包 —— OwlGate 自身仍保持 MIT。

> [!TIP]
> 将 `ENABLE_MOONLIGHT` 设为 `1`、`true` 或 `yes` 即可启用。

```yaml
services:
  owlgate:
    environment:
      - ENABLE_MOONLIGHT=1
```

启动时，入口脚本会下载固定版本的发行包到 `/opt/moonlight-web`，随后 Moonlight 会出现在协议选择器中。PIN 配对通过 Sunshine 的 Web 界面完成。

未设置该变量时 Moonlight 隐藏；已保存的 Moonlight 连接仍然保留，之后启用时会恢复。

许可说明与固定版本见 [THIRD_PARTY.md](THIRD_PARTY.md)。

---

## 🔄 升级

```bash
docker compose pull && docker compose up -d
```

---

## 🛠️ 从源码构建

```bash
git clone https://github.com/aiuc-labs/owlgate && cd owlgate

# 使用 Docker
docker compose up --build -d

# 不使用 Docker（Node.js 20+）
npm install && npm run build && npm start
```

---

## 📄 许可证

[MIT](LICENSE)