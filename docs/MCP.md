# OwlGate MCP 服务端

OwlGate 进程内提供一个 MCP（Model Context Protocol）端点，任何 MCP 宿主都能接。设计细节见同目录的
`MCP-design`（会话产出），这里是使用说明。

- 端点：`<访问前缀>/mcp`（飞牛网关 `https://<NAS>:5667/app/owlgate/mcp`；局域网 `http://<NAS>:18200/app/owlgate/mcp`）
- 传输：Streamable HTTP，**无状态**（无 `Mcp-Session-Id`），只接受 `POST`
- 鉴权：**只接受 Personal Access Token**（`Authorization: Bearer ogp_…`），不接受浏览器 cookie
- 协议版本：`2025-06-18`

## 工具

| 工具 | scope | 说明 |
| --- | --- | --- |
| `list_assets` | assets:read | 分页/过滤列资产（无密钥字段） |
| `get_asset` | assets:read | 单个资产详情 |
| `create_asset` / `update_asset` / `delete_asset` / `move_asset` | assets:write | 资产增删改与移动 |
| `list_folders` / `create_folder` / `update_folder` / `delete_folder` | assets:read / assets:write | 文件夹；删除要求为空文件夹 |
| `ssh_exec` | ssh:exec | 一次性执行（`asset_id` 或 ad-hoc，支持密码/私钥覆盖） |
| `ssh_session_open` / `ssh_session_exec` / `ssh_session_list` / `ssh_session_close` | ssh:session | 持久会话，一条命令一个 channel |
| `search_audit` | audit:read | 审计查询（非管理员只看自己） |

资源：`owlgate://folders`、`owlgate://assets/{id}`。

## 开关

| 设置键 | 默认 | 作用 |
| --- | --- | --- |
| `mcp.enabled` | `true` | 关闭后 `/mcp` 返回 404 |
| `mcp.ssh.exec_enabled` | **`false`** | 关闭时所有 `ssh_*` 工具不出现在 `tools/list`，直接调用返回 `policy_disabled` |
| `api.ssh.denylist_enabled` | `true` | 命令黑名单（与 REST 共用） |

管理员可通过 `PUT /api/v1/settings` 打开执行能力：

```bash
curl -X PUT -H "Authorization: Bearer $SESSION_JWT" -H 'Content-Type: application/json' \
     -d '{"mcp.ssh.exec_enabled":"true"}' https://<NAS>:5667/app/owlgate/api/v1/settings
```

## 客户端配置

Claude Desktop（HTTP）：

```json
{
  "mcpServers": {
    "owlgate": {
      "type": "http",
      "url": "https://<NAS>:5667/app/owlgate/mcp",
      "headers": { "Authorization": "Bearer ogp_xxx" }
    }
  }
}
```

自检：

```bash
npx @modelcontextprotocol/inspector
# transport: Streamable HTTP, url: http://<NAS>:18200/app/owlgate/mcp, header Authorization: Bearer ogp_xxx
```

## 安全

- 工具返回的远端输出按**不可信内容**处理（`<<<REMOTE OUTPUT>>>` 包裹），不要直接执行。
- `ssh_exec` / `ssh_session_exec` 标注 `destructiveHint`/`openWorldHint`，宿主会弹确认。
- 审计：`mcp.client.initialize`、`mcp.tool.call`、`mcp.tool.error`、`mcp.resource.read`；参数只记键名，不记值。
- 限流沿用 PAT 的滑动窗口；持久会话 15 分钟空闲过期，每用户 10 个。
