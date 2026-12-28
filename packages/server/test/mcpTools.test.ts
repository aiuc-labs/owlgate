import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'owlgate-mcptools-'));
process.env.DATA_DIR = dataDir;
process.env.OWLGATE_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

const { initDb, closeDb } = await import('../src/db/index.js');
const { execute } = await import('../src/db/helpers.js');
const { initEncryption } = await import('../src/services/encryption.js');
const { filterToolsForScopes, toolAllowedByScopes, MCP_TOOL_MAP, ToolError } = await import('../src/services/mcpTools.js');

const USER = 'user-mcp-test';
const ctx = { userId: USER, role: 'admin', tokenName: 'test-token' };

before(async () => {
  await initDb();
  initEncryption();
  execute("INSERT INTO users (id, username, password_hash, display_name, role) VALUES (?, 'alice', 'x', 'Alice', 'admin')", [USER]);
});
after(async () => { await closeDb(); fs.rmSync(dataDir, { recursive: true, force: true }); });

function setSetting(key: string, value: string): void {
  execute(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value],
  );
}

describe('mcp tool registry', () => {
  it('hides write tools from a read-only token', () => {
    const names = filterToolsForScopes(['assets:read']).map((t) => t.name);
    assert.deepEqual(names.sort(), ['get_asset', 'list_assets', 'list_folders'].sort());
    assert.equal(toolAllowedByScopes(MCP_TOOL_MAP.get('delete_asset')!, ['assets:read']), false);
    assert.equal(toolAllowedByScopes(MCP_TOOL_MAP.get('delete_asset')!, ['assets:write']), true);
  });

  it('treats admin as a superset of every scope', () => {
    assert.equal(toolAllowedByScopes(MCP_TOOL_MAP.get('ssh_exec')!, ['admin']), true);
  });

  it('hides ssh tools while mcp.ssh.exec_enabled is false', () => {
    setSetting('mcp.ssh.exec_enabled', 'false');
    const off = filterToolsForScopes(['admin']).map((t) => t.name);
    assert.ok(!off.some((n) => n.startsWith('ssh_')), off.join(','));
    setSetting('mcp.ssh.exec_enabled', 'true');
    const on = filterToolsForScopes(['admin']).map((t) => t.name);
    assert.ok(on.includes('ssh_exec'));
    assert.ok(on.includes('ssh_session_open'));
  });

  it('creates folders/assets and refuses to move a folder into its own child', async () => {
    const root = await MCP_TOOL_MAP.get('create_folder')!.handler({ name: 'root' }, ctx);
    const rootId = (root.data as { id: string }).id;
    const child = await MCP_TOOL_MAP.get('create_folder')!.handler({ name: 'child', parent_id: rootId }, ctx);
    const childId = (child.data as { id: string }).id;

    await assert.rejects(
      MCP_TOOL_MAP.get('update_folder')!.handler({ folder_id: rootId, parent_id: childId }, ctx),
      (err: unknown) => err instanceof ToolError && err.code === 'validation_error',
    );

    const asset = await MCP_TOOL_MAP.get('create_asset')!.handler(
      { name: 'box', protocol: 'ssh', host: '10.0.0.5', port: 22, username: 'root', password: 'pw', folder_id: rootId },
      ctx,
    );
    const assetId = (asset.data as { id: string }).id;

    const list = await MCP_TOOL_MAP.get('list_assets')!.handler({ folder_id: rootId }, ctx);
    const items = (list.data as { items: { id: string; has_password: boolean }[] }).items;
    assert.equal(items.length, 1);
    assert.equal(items[0].has_password, true);

    const detail = await MCP_TOOL_MAP.get('get_asset')!.handler({ asset_id: assetId }, ctx);
    const dto = detail.data as Record<string, unknown>;
    assert.equal(dto.has_password, true);
    assert.equal('password' in dto, false);

    await assert.rejects(
      MCP_TOOL_MAP.get('delete_folder')!.handler({ folder_id: rootId }, ctx),
      (err: unknown) => err instanceof ToolError && err.code === 'validation_error',
      'non-empty folder must be refused',
    );
  });

  it('blocks destructive commands before connecting', async () => {
    await assert.rejects(
      MCP_TOOL_MAP.get('ssh_exec')!.handler({ host: '127.0.0.1', port: 1, username: 'x', password: 'y', command: 'rm -rf /' }, ctx),
      (err: unknown) => err instanceof ToolError && err.code === 'command_blocked',
    );
  });
});
