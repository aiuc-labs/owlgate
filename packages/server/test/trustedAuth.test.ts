// Trusted-proxy auth (`owlgate-trusted-auth@1`): loopback-only header identity, fail-closed on
// a bad/mismatched header, no regression for the normal JWT login path.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';

// config reads the environment at import time, so the scratch dirs must exist first.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'owlgate-trusted-auth-test-'));
const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'owlgate-trusted-key-test-'));
const keyPath = path.join(keyDir, 'trusted.key');
const keyBytes = crypto.randomBytes(32);
fs.writeFileSync(keyPath, keyBytes, { mode: 0o600 });

process.env.DATA_DIR = dataDir;
process.env.OWLGATE_TLS = 'off';
process.env.OWLGATE_TRUSTED_AUTH = '1';
process.env.OWLGATE_TRUSTED_USER = 'roost-admin';

const express = (await import('express')).default;
const { config } = await import('../src/config.js');
const { initDb, closeDb } = await import('../src/db/index.js');
const { queryOne } = await import('../src/db/helpers.js');
const { authRequired } = await import('../src/middleware/auth.js');
const authRoutes = (await import('../src/routes/auth.js')).default;
const {
  initTrustedAuth,
  loadTrustedSecret,
  isLoopbackAddress,
  resolveTrustedIdentity,
  trustedSessionHash,
} = await import('../src/services/trustedAuth.js');

function req(remoteAddress: string, headers: Record<string, string>) {
  return { socket: { remoteAddress }, headers, method: 'GET', originalUrl: '/api/v1/auth/me' };
}

function sign(method: string, url: string, userB64: string, role: string, timestamp: string): string {
  const canonical = ['v1', timestamp, method.toUpperCase(), url, userB64, role].join('\n');
  return `v1=${crypto.createHmac('sha256', keyBytes).update(canonical).digest('hex')}`;
}

async function listen(app: ReturnType<typeof express>): Promise<Server> {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

before(async () => {
  await initDb();
  initTrustedAuth();
});

after(() => {
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(keyDir, { recursive: true, force: true });
});

describe('loopback detection', () => {
  it('accepts only the addresses a local reverse proxy can have', () => {
    for (const addr of ['127.0.0.1', '::1', '::ffff:127.0.0.1', ' ::1 ']) {
      assert.equal(isLoopbackAddress(addr), true, addr);
    }
    for (const addr of [undefined, '', '10.0.0.5', '192.168.1.2', '::ffff:10.0.0.5', '127.0.0.1.evil.com']) {
      assert.equal(isLoopbackAddress(addr), false, String(addr));
    }
  });
});

describe('trusted auth: plain X-Roost-User variant', () => {
  it('provisions the configured account as an admin that cannot log in with a password', () => {
    const row = queryOne<{ username: string; role: string; auth_provider: string }>(
      'SELECT username, role, auth_provider FROM users WHERE username = ?',
      ['roost-admin'],
    );
    assert.ok(row);
    assert.equal(row.role, 'admin');
    assert.equal(row.auth_provider, 'trusted');
  });

  it('resolves the identity from a loopback request with the exact header value', () => {
    const result = resolveTrustedIdentity(req('127.0.0.1', { 'x-roost-user': 'roost-admin' }));
    assert.equal(result.kind, 'identity');
    if (result.kind !== 'identity') return;
    assert.equal(result.identity.username, 'roost-admin');
    assert.equal(result.identity.role, 'admin');
    assert.equal(result.identity.tokenHash, trustedSessionHash(result.identity.userId));
  });

  it('accepts ::1 and the IPv4-mapped loopback form', () => {
    for (const addr of ['::1', '::ffff:127.0.0.1']) {
      assert.equal(resolveTrustedIdentity(req(addr, { 'x-roost-user': 'roost-admin' })).kind, 'identity', addr);
    }
  });

  it('rejects a non-loopback peer even with the right header (and never trusts X-Forwarded-For)', () => {
    const result = resolveTrustedIdentity({
      socket: { remoteAddress: '10.1.2.3' },
      headers: { 'x-roost-user': 'roost-admin', 'x-forwarded-for': '127.0.0.1' },
      method: 'GET',
      originalUrl: '/api/v1/auth/me',
    });
    assert.equal(result.kind, 'rejected');
  });

  it('rejects a wrong user name instead of falling back', () => {
    const result = resolveTrustedIdentity(req('127.0.0.1', { 'x-roost-user': 'someone-else' }));
    assert.equal(result.kind, 'rejected');
  });

  it('reports "absent" when no trusted header is sent, so JWT handling stays in charge', () => {
    assert.equal(resolveTrustedIdentity(req('127.0.0.1', {})).kind, 'absent');
  });

  it('stays disabled unless OWLGATE_TRUSTED_AUTH is set (default off)', () => {
    const prev = config.trustedAuthEnabled;
    try {
      config.trustedAuthEnabled = false;
      assert.equal(resolveTrustedIdentity(req('127.0.0.1', { 'x-roost-user': 'roost-admin' })).kind, 'absent');
    } finally {
      config.trustedAuthEnabled = prev;
    }
  });
});

describe('trusted auth: signed X-Roost-Trusted variant', () => {
  const userB64 = Buffer.from('roost-admin', 'utf8').toString('base64url');

  before(() => {
    config.trustedSecretFile = keyPath;
    loadTrustedSecret();
  });

  after(() => {
    config.trustedSecretFile = '';
    loadTrustedSecret();
  });

  it('accepts a correctly signed, fresh request', () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const result = resolveTrustedIdentity({
      socket: { remoteAddress: '127.0.0.1' },
      headers: {
        'x-roost-trusted': '1',
        'x-roost-user': userB64,
        'x-roost-role': 'admin',
        'x-roost-timestamp': timestamp,
        'x-roost-signature': sign('GET', '/api/v1/auth/me', userB64, 'admin', timestamp),
      },
      method: 'GET',
      originalUrl: '/api/v1/auth/me',
    });
    assert.equal(result.kind, 'identity');
  });

  it('rejects a tampered signature, a stale timestamp and a bad role', () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const base = {
      socket: { remoteAddress: '127.0.0.1' },
      method: 'GET',
      originalUrl: '/api/v1/auth/me',
    };
    const good = sign('GET', '/api/v1/auth/me', userB64, 'admin', timestamp);
    const tampered = `v1=${good.slice(3, -1)}${good.endsWith('0') ? '1' : '0'}`;

    assert.equal(resolveTrustedIdentity({
      ...base,
      headers: {
        'x-roost-trusted': '1', 'x-roost-user': userB64, 'x-roost-role': 'admin',
        'x-roost-timestamp': timestamp, 'x-roost-signature': tampered,
      },
    }).kind, 'rejected');

    const stale = String(Math.floor(Date.now() / 1000) - 120);
    assert.equal(resolveTrustedIdentity({
      ...base,
      headers: {
        'x-roost-trusted': '1', 'x-roost-user': userB64, 'x-roost-role': 'admin',
        'x-roost-timestamp': stale, 'x-roost-signature': sign('GET', '/api/v1/auth/me', userB64, 'admin', stale),
      },
    }).kind, 'rejected');

    assert.equal(resolveTrustedIdentity({
      ...base,
      headers: {
        'x-roost-trusted': '1', 'x-roost-user': userB64, 'x-roost-role': 'superuser',
        'x-roost-timestamp': timestamp, 'x-roost-signature': good,
      },
    }).kind, 'rejected');
  });

  it('fails closed when the signed header is present but no secret file is configured', () => {
    config.trustedSecretFile = '';
    loadTrustedSecret();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const result = resolveTrustedIdentity({
      socket: { remoteAddress: '127.0.0.1' },
      headers: {
        'x-roost-trusted': '1', 'x-roost-user': userB64, 'x-roost-role': 'admin',
        'x-roost-timestamp': timestamp,
        'x-roost-signature': sign('GET', '/api/v1/auth/me', userB64, 'admin', timestamp),
      },
      method: 'GET',
      originalUrl: '/api/v1/auth/me',
    });
    assert.equal(result.kind, 'rejected');

    config.trustedSecretFile = keyPath;
    loadTrustedSecret();
  });
});

describe('HTTP surface while embedded', () => {
  let server: Server;
  let port: number;

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1/auth', authRoutes);
    app.get('/api/v1/ping', authRequired, (r, res) => res.json({ user: r.user!.username, role: r.user!.role }));
    server = await listen(app);
    port = (server.address() as AddressInfo).port;
  });

  after(() => {
    server.close();
  });

  const url = (p: string) => `http://127.0.0.1:${port}${p}`;

  it('reports needsSetup=false and embedded=true', async () => {
    const res = await fetch(url('/api/v1/auth/status'));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { needsSetup: false, embedded: true });
  });

  it('returns the provisioned user from /auth/me with the trusted header', async () => {
    const res = await fetch(url('/api/v1/auth/me'), { headers: { 'x-roost-user': 'roost-admin' } });
    assert.equal(res.status, 200);
    const body = await res.json() as { user: { username: string; role: string; permissions: string[] }; features: { embedded: boolean } };
    assert.equal(body.user.username, 'roost-admin');
    assert.equal(body.user.role, 'admin');
    assert.ok(body.user.permissions.includes('users.manage'));
    assert.equal(body.features.embedded, true);
  });

  it('returns 401 without the header and with the wrong user', async () => {
    assert.equal((await fetch(url('/api/v1/auth/me'))).status, 401);
    assert.equal((await fetch(url('/api/v1/auth/me'), { headers: { 'x-roost-user': 'nobody' } })).status, 401);
  });

  it('keeps auth middleware working through the trusted identity', async () => {
    const ok = await fetch(url('/api/v1/ping'), { headers: { 'x-roost-user': 'roost-admin' } });
    assert.equal(ok.status, 200);
    assert.equal((await fetch(url('/api/v1/ping'))).status, 401);
  });

  it('disables every credential login endpoint', async () => {
    for (const p of ['/api/v1/auth/login', '/api/v1/auth/login/mfa', '/api/v1/auth/login/ldap', '/api/v1/auth/setup']) {
      const res = await fetch(url(p), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'roost-admin', password: 'x'.repeat(12), mfaToken: 'x', code: '123456' }),
      });
      assert.equal(res.status, 403, p);
      const body = await res.json() as { error?: string };
      assert.equal(body.error, 'LOGIN_DISABLED', p);
    }
  });

  it('rejects a bearer token when no trusted header is present', async () => {
    const res = await fetch(url('/api/v1/auth/me'), { headers: { authorization: 'Bearer not-a-jwt' } });
    assert.equal(res.status, 401);
  });
});
