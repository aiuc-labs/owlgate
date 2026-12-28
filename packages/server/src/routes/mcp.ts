/**
 * MCP endpoint: Streamable HTTP, stateless JSON-RPC at `${BASE_PATH}/mcp`.
 *
 * Only personal access tokens are accepted — an MCP host is an unattended client, so the
 * browser session cookie would blur who is acting. Tools are filtered by the token's scopes
 * and by the `mcp.ssh.exec_enabled` switch; every call is audited.
 */
import { Router, type Request, type Response } from 'express';
import { getSetting } from '../services/settings.js';
import { allowApiRequest } from '../services/apiRateLimit.js';
import { logAudit } from '../services/audit.js';
import { resolveClientIp } from '../services/ip.js';
import {
  MCP_TOOL_MAP,
  ToolError,
  filterToolsForScopes,
  sshExecEnabled,
  toolAllowedByScopes,
  type McpContext,
  type ToolDef,
} from '../services/mcpTools.js';
import { queryAll, queryOne } from '../db/helpers.js';

const PROTOCOL_VERSION = '2025-06-18';

const router = Router();

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function rpcResult(id: JsonRpcRequest['id'], result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function rpcError(id: JsonRpcRequest['id'], code: number, message: string, data?: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } };
}

function toolsForRequest(req: Request): ToolDef[] {
  return filterToolsForScopes(req.api?.scopes ?? []);
}

function toolDescriptor(tool: ToolDef): Record<string, unknown> {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: {
      title: tool.title,
      readOnlyHint: tool.readOnly,
      destructiveHint: tool.destructive,
      idempotentHint: tool.idempotent,
      openWorldHint: tool.openWorld,
    },
  };
}

function resolveUri(uri: string, ctx: McpContext): { mimeType: string; text: string } | null {
  if (uri === 'owlgate://folders') {
    const rows = queryAll<{ id: string; name: string; parent_id: string | null }>(
      'SELECT id, name, parent_id FROM connection_groups WHERE user_id = ? ORDER BY sort_order, name COLLATE NOCASE ASC',
      [ctx.userId],
    );
    return { mimeType: 'application/json', text: JSON.stringify({ items: rows.map((r) => ({ id: r.id, name: r.name, parent_id: r.parent_id })) }) };
  }
  const asset = uri.match(/^owlgate:\/\/assets\/([A-Za-z0-9-]+)$/);
  if (asset) {
    const row = queryOne<Record<string, unknown>>(
      `SELECT id, name, protocol, host, port, username, group_id, tags,
              CASE WHEN encrypted_password IS NULL THEN 0 ELSE 1 END AS has_password,
              CASE WHEN private_key IS NULL THEN 0 ELSE 1 END AS has_private_key,
              extra_config_json, updated_at
       FROM connections WHERE id = ? AND user_id = ?`,
      [asset[1], ctx.userId],
    );
    if (!row) return null;
    return { mimeType: 'application/json', text: JSON.stringify(row) };
  }
  return null;
}

async function callTool(req: Request, name: string, args: Record<string, unknown>): Promise<{ text: string; data: unknown }> {
  const tool = MCP_TOOL_MAP.get(name);
  if (!tool) throw new ToolError('not_found', `Unknown tool: ${name}`);
  if (!toolAllowedByScopes(tool, req.api?.scopes ?? [])) throw new ToolError('insufficient_scope', `Missing scope: ${tool.scopes.join(', ')}`);
  if (!sshExecEnabled() && name.startsWith('ssh_')) throw new ToolError('policy_disabled', 'SSH execution over MCP is disabled (mcp.ssh.exec_enabled=false)');
  const ctx: McpContext = {
    userId: req.user!.userId,
    role: req.user!.role,
    tokenName: req.api?.tokenName ?? '',
    ip: resolveClientIp(req),
  };
  return tool.handler(args, ctx);
}

router.post('/', async (req: Request, res: Response) => {
  if (getSetting('mcp.enabled') === 'false') {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  if (!req.api) {
    res.status(401).json({ error: 'MCP requires a personal access token (Authorization: Bearer ogp_…)' });
    return;
  }
  if (!allowApiRequest(`mcp:${req.api.tokenId}`)) {
    res.status(429).json({ error: 'Too many requests' });
    return;
  }

  const body = req.body as JsonRpcRequest;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    res.status(400).json(rpcError(null, -32600, 'Invalid Request'));
    return;
  }
  if (body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
    res.status(400).json(rpcError(body.id ?? null, -32600, 'Invalid Request'));
    return;
  }

  const method = body.method;
  const params = (body.params ?? {}) as Record<string, unknown>;

  try {
    switch (method) {
      case 'initialize': {
        const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION;
        logAudit({
          userId: req.user!.userId,
          eventType: 'mcp.client.initialize',
          target: req.api.tokenName,
          details: {
            clientName: (params.clientInfo as { name?: string } | undefined)?.name ?? null,
            clientVersion: (params.clientInfo as { version?: string } | undefined)?.version ?? null,
            protocolVersion: requested,
          },
          ipAddress: resolveClientIp(req),
        });
        res.json(rpcResult(body.id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: { name: 'owlgate', version: process.env.TRIM_APPVER || 'dev' },
        }));
        return;
      }
      case 'notifications/initialized': {
        res.status(202).end();
        return;
      }
      case 'ping': {
        res.json(rpcResult(body.id, {}));
        return;
      }
      case 'tools/list': {
        const tools = toolsForRequest(req).map(toolDescriptor);
        res.json(rpcResult(body.id, { tools }));
        return;
      }
      case 'tools/call': {
        const name = typeof params.name === 'string' ? params.name : '';
        const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
        const started = Date.now();
        try {
          const result = await callTool(req, name, args);
          logAudit({
            userId: req.user!.userId,
            eventType: 'mcp.tool.call',
            target: name,
            details: { token: req.api.tokenName, argKeys: Object.keys(args), durationMs: Date.now() - started, ok: true },
            ipAddress: resolveClientIp(req),
          });
          res.json(rpcResult(body.id, {
            content: [{ type: 'text', text: result.text }],
            structuredContent: result.data,
            isError: false,
          }));
        } catch (err) {
          const code = err instanceof ToolError ? err.code : 'internal_error';
          const message = (err as Error).message;
          logAudit({
            userId: req.user!.userId,
            eventType: 'mcp.tool.error',
            target: name,
            details: { token: req.api.tokenName, code, message: message.slice(0, 300), durationMs: Date.now() - started },
            ipAddress: resolveClientIp(req),
          });
          res.json(rpcResult(body.id, {
            content: [{ type: 'text', text: `${code}: ${message}` }],
            structuredContent: { error: { code, message } },
            isError: true,
          }));
        }
        return;
      }
      case 'resources/list': {
        const folders = queryAll<{ id: string; name: string }>(
          'SELECT id, name FROM connection_groups WHERE user_id = ? ORDER BY sort_order, name COLLATE NOCASE ASC',
          [req.user!.userId],
        );
        const assets = queryAll<{ id: string; name: string }>(
          'SELECT id, name FROM connections WHERE user_id = ? ORDER BY name COLLATE NOCASE ASC LIMIT 200',
          [req.user!.userId],
        );
        res.json(rpcResult(body.id, {
          resources: [
            { uri: 'owlgate://folders', name: 'Folders', mimeType: 'application/json', description: 'Your folder list' },
            ...assets.map((a) => ({
              uri: `owlgate://assets/${a.id}`,
              name: a.name,
              mimeType: 'application/json',
              description: `Connection ${a.name}`,
            })),
          ],
          resourceTemplates: [
            { uriTemplate: 'owlgate://assets/{id}', name: 'Asset', mimeType: 'application/json' },
          ],
          _folderCount: folders.length,
        }));
        return;
      }
      case 'resources/read': {
        const uri = typeof params.uri === 'string' ? params.uri : '';
        const ctx: McpContext = { userId: req.user!.userId, role: req.user!.role, tokenName: req.api.tokenName };
        const found = resolveUri(uri, ctx);
        if (!found) {
          res.json(rpcError(body.id, -32602, `Unknown resource: ${uri}`));
          return;
        }
        logAudit({ userId: ctx.userId, eventType: 'mcp.resource.read', target: uri, details: { token: req.api.tokenName }, ipAddress: resolveClientIp(req) });
        res.json(rpcResult(body.id, { contents: [{ uri, mimeType: found.mimeType, text: found.text }] }));
        return;
      }
      default:
        res.json(rpcError(body.id, -32601, `Method not found: ${method}`));
    }
  } catch (err) {
    console.error('[mcp] unhandled error:', err);
    res.status(500).json(rpcError(body.id, -32603, 'Internal error'));
  }
});

// Stateless transport: no server-initiated SSE stream.
router.get('/', (_req: Request, res: Response) => {
  res.status(405).set('Allow', 'POST').json({ error: 'Method not allowed (stateless MCP endpoint)' });
});

export default router;
