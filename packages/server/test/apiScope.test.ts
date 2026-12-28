import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const { legacyScopeRequired } = await import('../src/middleware/apiScope.js');

describe('legacy route scope map', () => {
  it('maps asset endpoints by method', () => {
    assert.equal(legacyScopeRequired('GET', '/connections'), 'assets:read');
    assert.equal(legacyScopeRequired('GET', '/connections/abc'), 'assets:read');
    assert.equal(legacyScopeRequired('POST', '/connections'), 'assets:write');
    assert.equal(legacyScopeRequired('DELETE', '/connections/abc'), 'assets:write');
    assert.equal(legacyScopeRequired('GET', '/credentials'), 'assets:read');
    assert.equal(legacyScopeRequired('PUT', '/credentials/abc'), 'assets:write');
  });

  it('maps audit reads and keeps writes for admins', () => {
    assert.equal(legacyScopeRequired('GET', '/audit'), 'audit:read');
    assert.equal(legacyScopeRequired('DELETE', '/audit'), 'admin');
  });

  it('defaults everything else to admin', () => {
    for (const path of ['/settings', '/users', '/roles', '/backup', '/notifications', '/sessions', '/sftp/list', '/db/query', '/moonlight/status']) {
      assert.equal(legacyScopeRequired('GET', path), 'admin', path);
    }
  });

  it('leaves login/version alone and lets self-guarded namespaces through', () => {
    assert.equal(legacyScopeRequired('POST', '/auth/login'), null);
    assert.equal(legacyScopeRequired('GET', '/version'), null);
    for (const path of ['/assets/abc', '/ssh/exec', '/api-tokens', '/api-tokens/abc']) {
      assert.equal(legacyScopeRequired('POST', path), null, path);
    }
  });
});
