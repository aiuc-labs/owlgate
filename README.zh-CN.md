<div align="center">

# Gatwy

**中文** | [English](README.md)

### ![alt text](https://github.com/kotoxie/Gatwy/blob/master/packages/client/public/favicon.png?raw=true)

### 一个 Docker 容器自托管整套远程访问能力 —— 10 种协议，一个界面：RDP、SSH、VNC、Telnet、SMB、SFTP、FTP、MySQL 与 PostgreSQL（可选 Moonlight）。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Image Size](https://img.shields.io/endpoint?url=https://gatwy-image-size.gatwy.dev)
[![Latest Release](https://img.shields.io/github/v/release/kotoxie/gatwy?label=release)](https://github.com/kotoxie/gatwy/releases/latest)
[![Docker Image](https://img.shields.io/badge/ghcr.io-kotoxie%2Fgatwy-blue?logo=docker)](https://ghcr.io/kotoxie/gatwy)

**无需中间件、无需 Java、无需服务端转码中继。WebAssembly 原生 RDP 直接在浏览器中运行 —— 所有协议零额外开销。**

[官网](https://gatwy.dev) · [文档](https://docs.gatwy.dev) · [Gatwy 与 Guacamole 对比](https://docs.gatwy.dev/comparison)

[快速开始](#-快速开始) · [配置](#️-配置)
</div>

---

## 🚀 为什么选 Gatwy？

大多数基于浏览器的远程访问工具，都要把画面经由服务端引擎中继，从而带来延迟与复杂度。Gatwy 的 RDP 客户端使用 WebAssembly **完全在浏览器内**运行 —— 像素级清晰、低延迟，且不需要中间件、Java 或额外的容器。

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

👉 **[完整特性列表 →](https://docs.gatwy.dev/features/overview)**

---

## 🐳 快速开始

### Docker Compose

```yaml
# docker-compose.yml
services:
  gatwy:
    image: ghcr.io/kotoxie/gatwy:latest
    container_name: gatwy
    restart: unless-stopped
    ports:
      - '7443:7443'
    volumes:
      - ./data:/app/data
    environment:
      - GATWY_ENCRYPTION_KEY=your-64-char-hex-key  # openssl rand -hex 32
```

```bash
docker compose up -d
```

### Docker Run

```bash
docker run -d \
  --name gatwy \
  --restart unless-stopped \
  -p 7443:7443 \
  -v ./data:/app/data \
  -e GATWY_ENCRYPTION_KEY=your-64-char-hex-key \
  ghcr.io/kotoxie/gatwy:latest
```

随后打开 **`https://<你的IP>:7443`**，首次启动时创建管理员账号。

> [!NOTE]
> 浏览器会提示自签名证书不安全，接受例外即可继续，也可以[使用自己的证书](https://docs.gatwy.dev/configuration#tls)。

---

## ⚙️ 配置

### 核心参数

| 变量 | 默认值 | 说明 |
|---|---|---|
| `GATWY_ENCRYPTION_KEY` | *（自动生成文件）* | 64 位十六进制的 AES-256 密钥。⚠️ **生产环境务必设置。** 用 `openssl rand -hex 32` 生成 |
| `PORT` | `7443` | HTTPS 端口 |
| `DATA_DIR` | `/app/data` | 数据库、证书、录制文件与日志目录 |
| `TLS_CERT_PATH` / `TLS_KEY_PATH` | *（自动）* | 自定义 TLS 证书与私钥路径 |
| `BASE_PATH` | `/` *（根路径）* | 挂在反向代理后面时的 URL 路径前缀（例如 `/sys/ftp`）。仅支持普通路径片段（`A-Z a-z 0-9 . _ ~ -`），首尾斜杠会被归一化 |

### 认证

| 变量 | 默认值 | 说明 |
|---|---|---|
| `OIDC_TOKEN_AUTH_METHOD` | `client_secret_basic` | OIDC token 端点的客户端认证方式：`client_secret_basic`（或 `basic`）或 `client_secret_post`（或 `post`） |

> **说明：** 若未设置加密密钥，Gatwy 会自动在 `/app/data/encryption.key` 生成一个，并在界面显示警告横幅。自用实验环境可接受，生产环境不建议。

👉 **[完整配置参考 →](https://docs.gatwy.dev)**

---

## 🌙 可选：Moonlight / Sunshine

Moonlight **默认关闭**。它依赖的辅助组件 [moonlight-web-stream](https://github.com/MrCreativ3001/moonlight-web-stream) 采用 GPL-3.0 许可，未随项目打包 —— Gatwy 自身仍保持 MIT。

> [!TIP]
> 将 `ENABLE_MOONLIGHT` 设为 `1`、`true` 或 `yes` 即可启用。

```yaml
services:
  gatwy:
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
git clone https://github.com/kotoxie/gatwy && cd gatwy

# 使用 Docker
docker compose up --build -d

# 不使用 Docker（Node.js 20+）
npm install && npm run build && npm start
```

---

## 📄 许可证

[MIT](LICENSE)