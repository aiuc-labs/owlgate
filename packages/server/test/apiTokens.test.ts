import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'owlgate-apitoken-'));
process.env.DATA_DIR = dataDir;
process.env.OWLGATE_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

const { initDb, closeDb } = await import('../src/db/index.js');
const { execute } = await import('../src/db/helpers.js');
const {
  API_SCOPES, createApiToken, findApiTokenBySecret, isTokenExpired, listApiTokens,
  revokeApiToken, sanitizeScopes, tokenHasScope,
} = await import('../src/services/apiTokens.js');

const USER = 'user-token-test';

before(async () => {
  await initDb();
  execute("INSERT INTO users (id, username, password_hash, display_name, role) VALUES (?, 'alice', 'x', 'Alice', 'admin')", [USER]);
});
after(async () => { await closeDb(); fs.rmSync(dataDir, { recursive: true, force: true }); });

describe('api tokens', () => {
  it('creates a secret with the ogp_ prefix and stores only its hash', () => {
    const { token, row } = createApiToken(USER, 'ci', ['assets:read'], null);
    assert.match(token, /^ogp_[0-9a-f]{48}$/);
    assert.notEqual(row.token_hash, token);
    assert.equal(findApiTokenBySecret(token)?.id, row.id);
    assert.equal(findApiTokenBySecret('ogp_' + '0'.repeat(48)), undefined);
    assert.equal(findApiTokenBySecret(token.replace('ogp_', 'xxx_')), undefined);
  });

  it('enforces scopes with admin as a superset', () => {
    const read = createApiToken(USER, 'read', ['assets:read'], null).row;
    assert.equal(tokenHasScope(read, 'assets:read'), true);
    assert.equal(tokenHasScope(read, 'assets:write'), false);

    const admin = createApiToken(USER, 'admin', ['admin'], null).row;
    for (const scope of API_SCOPES) assert.equal(tokenHasScope(admin, scope), true, scope);
  });

  it('sanitises unknown scopes', () => {
    assert.deepEqual(sanitizeScopes(['assets:read', 'nope', 42]), ['assets:read']);
    assert.deepEqual(sanitizeScopes('assets:read'), []);
  });

  it('honours expiry', () => {
    const live = createApiToken(USER, 'live', ['assets:read'], new Date(Date.now() + 60_000).toISOString()).row;
    const dead = createApiToken(USER, 'dead', ['assets:read'], new Date(Date.now() - 60_000).toISOString()).row;
    assert.equal(isTokenExpired(live), false);
    assert.equal(isTokenExpired(dead), true);
  });

  it('lists and revokes only the owner\'s tokens', () => {
    const { row } = createApiToken(USER, 'revoke-me', ['assets:read'], null);
    const before = listApiTokens(USER).length;
    assert.equal(revokeApiToken('someone-else', row.id), false);
    assert.equal(revokeApiToken(USER, row.id), true);
    assert.equal(listApiTokens(USER).length, before - 1);
  });
});
