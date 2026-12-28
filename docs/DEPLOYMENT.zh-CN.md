# 部署与发版流水线

OwlGate 的四个产物由同一个 Git tag 触发、在
[`.github/workflows/release.yml`](../.github/workflows/release.yml) 里一起构建：

| 产物 | 文件 | 运行时 |
|---|---|---|
| Docker 镜像（多架构） | `ghcr.io/<owner>/<repo>:<version>` | 镜像内 Node 22 |
| Linux 便携包 | `owlgate-<version>-linux-x64.tar.gz` | 内置 Node 22 |
| Windows 便携包 | `owlgate-<version>-windows-x64.zip` | 内置 `node.exe` |
| 飞牛 fnOS 应用 | `owlgate-<version>-fnos.fpk` | 平台运行时 `nodejs_v22` |

CI（[`ci.yml`](../.github/workflows/ci.yml)）在每次 push / PR 时跑：构建 + 两套测试 +
Docker 构建与 `/health` 冒烟测试。

## 上传 GitHub 前要改的地方

1. 仓库地址已统一为 `aiuc-labs/owlgate`（`README*.md`、`packages/server/src/routes/version.ts`、
   侧边栏 GitHub 链接）。更新检查可用 `OWLGATE_GITHUB_REPO=<owner>/<repo>` 在运行时覆盖。
2. 仓库 → Settings → Actions → General：允许 Actions 创建 release / 推送 package
   （工作流已声明 `contents: write` 与 `packages: write`）。
3. 打 tag 发版：
   ```bash
   git tag 1.3.0 && git push origin 1.3.0
   ```
   或在 **Actions → Release → Run workflow** 填版本号手动触发。
4. 首次发布后 GHCR 包默认私有：到 *Packages → owlgate → Package settings* 改为 public，
   别人才能免登录拉取。

## Docker

首次启动**之前**先生成加密密钥，再启动：

```bash
KEY=$(openssl rand -hex 32)                       # 64 位十六进制，务必留存
sed "s/^OWLGATE_ENCRYPTION_KEY=.*/OWLGATE_ENCRYPTION_KEY=$KEY/" \
  .env.example > .env                             # .env 中已写入密钥
docker compose up -d      # 拉取 OWLGATE_IMAGE；本地构建用 docker compose build
```

`OWLGATE_ENCRYPTION_KEY` 是 OwlGate 加密所有存储凭据的 AES-256 密钥，每次重启都必须
使用同一个值，所以要存在 `./data` 之外（丢了密钥，所有已存密码与 SSH 密钥都得重新录入）。
留空也能启动，但容器会回退到与密文同目录的 `/app/data/encryption.key`，并在日志里打
`SECURITY WARNING — INSECURE KEY STORAGE` —— 只适合临时测试，不要用于生产。

数据（SQLite、证书、录像、日志）在 `./data`。镜像默认在 7443 用自签名证书提供 HTTPS；
挂载自己的证书：

```yaml
    environment:
      TLS_CERT_PATH: /certs/fullchain.pem
      TLS_KEY_PATH: /certs/privkey.pem
    volumes:
      - ./certs:/certs:ro
```

## Linux 便携包

```bash
tar -xzf owlgate-1.3.0-linux-x64.tar.gz
cd owlgate-1.3.0-linux-x64
./start.sh                        # https://<主机>:7443，数据在 ./data
```

做系统服务：把目录放到 `/opt/owlgate`，然后

```bash
sudo cp owlgate.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now owlgate
```

## 国内网络

从国内直连 `ghcr.io` 拉取大层经常被限速（36 MB 的层可能一直重试）。用 GHCR 加速站拉取后再改 tag：

```bash
docker pull ghcr.dockerproxy.net/aiuc-labs/owlgate:1.3.0
docker tag  ghcr.dockerproxy.net/aiuc-labs/owlgate:1.3.0 ghcr.io/aiuc-labs/owlgate:1.3.0
```

实测（国内飞牛 NAS）：直连 `ghcr.io` 卡在 36 MB 那层无限重试；走 `ghcr.dockerproxy.net` 约 8 分钟拉完 319 MB 镜像。
同时可用：`ghcr.1ms.run`、`ghcr.chenby.cn`（把上面两条命令里的域名换掉即可）。
`ghcr.m.daocloud.io`（有白名单）、`docker.1panel.live` 会拒绝该镜像。

## Windows 便携包

解压后双击 `start.cmd`（或在 cmd 里运行）。包内自带 `node.exe`，目标机不需要装 Node.js。
数据在 `.\data`，界面是 `https://localhost:7443`。

要做开机自启，可用 NSSM 或任务计划程序（“计算机启动时”，以专用账号运行）。

## 飞牛 fnOS

飞牛上就用 `.fpk`，这是它的正式部署方式；Docker 镜像给其它机器用，在 NAS 上再跑一份只是重复。

`.fpk` 安装到 `/var/apps/owlgate`，复用平台运行时 `nodejs_v22`。

1. 应用中心 → 手动安装 → 选 `owlgate-<version>-fnos.fpk`。
2. 首次启动会创建 `@appdata/owlgate/data`；日志在 `@appdata/owlgate/app.log`。
3. 有两个入口：
   - 统一网关（默认）：`https://<NAS>:<端口>/app/owlgate`，局域网和 FN Connect 远程都能打开，复用 NAS 登录态；
   - 局域网直连：`http://<NAS>:<端口>/app/owlgate/`，默认 `18200`，范围 1024-65535，安装向导与
     「应用设置 → 访问端口」都能改（留空不改；被占用会拒绝并提示占用进程）。这条入口只走明文 HTTP、
     不经过 NAS 登录态，OwlGate 自己登录，建议只在局域网使用。
   应用本身只监听 `127.0.0.1:19080`（纯 HTTP、`BASE_PATH=/app/owlgate`）；`gateway/gateway.js`
   同时持有 `${TRIM_APPDEST}/app.sock`（网关入口）和可选的 `0.0.0.0:<局域网端口>`（直连入口），
   把 HTTP 与 WebSocket upgrade 反代进去。

本地打 fpk（需要 [fnpack](https://static2.fnnas.com/fnpack/fnpack-1.2.3-linux-amd64)）：

```bash
npm ci && npm run build
bash scripts/package-fnos.sh 1.3.1 dist-artifacts
```

### 密钥文件在哪、出问题怎么查

- 密钥本体：`@appdata/<app>/encryption.env`（0600，应用里看到的是环境变量 `OWLGATE_ENCRYPTION_KEY`）；
- 可直接下载的副本：**文件管理 → 应用文件 → owlgate → `OWLGATE-ENCRYPTION-KEY.txt`**，数据目录 `@appdata/owlgate/ENCRYPTION-KEY.txt` 也有一份；
- 每次启动都会刷新副本；`encryption.env` 或副本被删掉时，会从另一份副本把**同一把密钥**找回来，只有三份都不在了才会生成新密钥（等于旧凭据无法解密）；
- 排障：`bash /vol1/@appcenter/owlgate/scripts/fnos-doctor.sh` 会打印版本、密钥三处位置、监听、账号锁定状态和端口配置；重置口令/解锁用同目录的 `fnos-reset-admin.sh`。

### 登录与会话

登录页有「7 天内免登录（记住本设备）」开关（默认开）：

- 勾选：令牌与 cookie 有效期 7 天，并把令牌存到当前浏览器的 localStorage —— 飞牛 App / WebView 这类不保留 cookie 的环境也能 7 天内免登录；
- 不勾选：只发会话 cookie（关掉浏览器即失效），令牌只存在 sessionStorage；
- 管理员在安全设置里配置的「最长会话时长」仍是上限，且「记住」不会绕过它。

> 更新说明约定：更新说明只列用户能感知的要点（一两句/条目），不写内部实现细节；首个版本写「首个版本」+ 功能范围。

> 版本号唯一来源是 `manifest` 的 `version`：前端构建（vite）优先读它，服务端 `/api/v1/version` 优先用 `TRIM_APPVER`，Docker/便携版回落到 `package.json`。发版只需改 manifest。

## 发布签名（fnOS）

- 工具：`fnpack` 1.3.4+（`https://developer.fnnas.com/docs/cli/fnpack/`）；旧版本没有 `fnpack cert`，签名包打不出来。
- 私钥/证书放在本地隐藏目录 `~/Dev/.pki/`（`developer.key` 600、`developer.crt`、证书与私钥需配对），只在本地留存。
- 导入与构建：
  ```bash
  fnpack cert import -key ~/Dev/.pki/developer.key -crt ~/Dev/.pki/developer.crt
  fnpack cert status
  FNPACK_KEY=~/Dev/.pki/developer.key FNPACK_CERT=~/Dev/.pki/developer.crt \
    bash scripts/package-fnos.sh <version> dist-artifacts
  ```
- 签名包里有 `META-INF/signature.json`（RSA-SHA256 + 证书指纹）；`fnpack build --nosign` 只能本地调试，不能上架。
- 证书有效期一年，过期重新签发后只需 `fnpack cert import -crt <新证书>`。

## 反向代理（TLS 在代理层终止）

```yaml
environment:
  OWLGATE_TLS: "off"      # 纯 HTTP，Cookie 不再带 Secure
  BASE_PATH: /remote      # 可选子路径
```

代理指向 `http://owlgate:7443`，并转发 `Host`、`X-Forwarded-For`、`X-Forwarded-Proto`
（RDP/SSH/VNC/Telnet/Web 应用需要放行 WebSocket upgrade）。

## 打包脚本

| 脚本 | 作用 |
|---|---|
| `scripts/package-runtime.sh <dir>` | 汇总已构建的前端/后端 + 生产依赖 |
| `scripts/package-portable.sh linux\|windows <version> <dist>` | 生成内置 Node 的便携包 |
| `scripts/package-fnos.sh <version> <dist>` | 把运行时塞进 `fnos/` 并执行 `fnpack build` |
