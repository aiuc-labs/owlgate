import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { WebSocketServer, WebSocket } from 'ws';

// config reads DATA_DIR at import time, so point it at a scratch dir first.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'owlgate-webproxy-test-'));
process.env.DATA_DIR = dataDir;
process.env.OWLGATE_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

const { initDb, closeDb } = await import('../src/db/index.js');
const { execute } = await import('../src/db/helpers.js');
const { initJwt, signToken, signWebTicket } = await import('../src/services/jwt.js');
const { setupWebProxy } = await import('../src/ws/webProxy.js');
const { default: express } = await import('express');
const { default: webAssetRoutes } = await import('../src/routes/webAssets.js');
const { createGlobalJsonParser } = await import('../src/middleware/bodyParsers.js');

const USER_ID = 'u-web';
const CONNECTION_ID = 'c-app';
const STRIP_CONNECTION_ID = 'c-strip';
const SLUG = 'test-app';
const STRIP_SLUG = 'test-strip';

const seen: { url: string; headers: http.IncomingHttpHeaders }[] = [];

let upstreamServer: http.Server;
let upstreamPort = 0;
let proxyServer: http.Server;
let proxyPort = 0;
let sessionHash = '';
let loginToken = '';

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
}

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function request(port: number, urlPath: string, headers: Record<string, string> = {}, body?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: urlPath,
      method: body ? 'POST' : 'GET',
      headers: body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers } : headers,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function firstCookie(res: Res): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list[0]?.split(';')[0] ?? '';
}

describe('web asset reverse proxy (HTTP + WebSocket)', () => {
  before(async () => {
    await initDb();
    initJwt();

    upstreamServer = http.createServer((req, res) => {
      const url = req.url ?? '';
      seen.push({ url, headers: req.headers });
      if (url === '/hello' || url === '/up/hello') {
        res.writeHead(200, {
          'content-type': 'text/plain',
          'set-cookie': 'upsess=abc; Path=/',
          'x-seen-host': String(req.headers.host),
        });
        res.end('hello');
        return;
      }
      if (url === '/redir') {
        res.writeHead(302, { location: '/next' });
        res.end();
        return;
      }
      if (url === '/big') {
        const buf = Buffer.alloc(1024 * 1024, 'a');
        res.writeHead(200, { 'content-length': String(buf.length) });
        res.end(buf);
        return;
      }
      if (url === '/echo') {
        const chunks: Buffer[] = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
          const body = Buffer.concat(chunks);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ length: body.length, body: body.toString() }));
        });
        return;
      }
      if (url === '/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: one\n\n');
        setTimeout(() => { res.write('data: two\n\n'); res.end(); }, 20);
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('nope');
    });
    const wss = new WebSocketServer({ server: upstreamServer, path: '/ws' });
    wss.on('connection', (socket) => {
      socket.send('ready');
      socket.on('message', (data) => socket.send(`echo:${data.toString()}`));
    });
    upstreamPort = await listen(upstreamServer);

    execute(
      'INSERT INTO users (id, username, password_hash, display_name, role) VALUES (?, ?, ?, ?, ?)',
      [USER_ID, 'webuser', 'x', 'Web User', 'admin'],
    );
    loginToken = signToken({ userId: USER_ID, username: 'webuser', role: 'admin' });
    sessionHash = crypto.createHash('sha256').update(loginToken).digest('hex');
    execute(
      'INSERT INTO login_sessions (id, user_id, token_hash) VALUES (?, ?, ?)',
      [crypto.randomUUID(), USER_ID, sessionHash],
    );

    execute(
      `INSERT INTO connections (id, user_id, name, protocol, host, port, extra_config_json)
       VALUES (?, ?, ?, 'web', ?, ?, ?)`,
      [CONNECTION_ID, USER_ID, 'Test App', '127.0.0.1', upstreamPort,
        JSON.stringify({ scheme: 'http', basePath: '/', slug: SLUG })],
    );
    execute(
      `INSERT INTO connections (id, user_id, name, protocol, host, port, extra_config_json)
       VALUES (?, ?, ?, 'web', ?, ?, ?)`,
      [STRIP_CONNECTION_ID, USER_ID, 'Strip App', '127.0.0.1', upstreamPort,
        JSON.stringify({ scheme: 'http', basePath: '/up/', stripPrefix: true, slug: STRIP_SLUG })],
    );

    const app = express();
    // Mirror index.ts wiring: the global bounded JSON parser is mounted before the proxy and
    // must exempt /r, otherwise it would drain an upstream-bound JSON body.
    app.use(createGlobalJsonParser(''));
    app.use('/api/v1/web', webAssetRoutes);
    proxyServer = http.createServer(app);
    setupWebProxy(proxyServer, app, '');
    proxyPort = await listen(proxyServer);
  });

  after(() => {
    proxyServer?.close();
    upstreamServer?.close();
    closeDb();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('rejects a request without a ticket', async () => {
    const res = await request(proxyPort, `/r/${SLUG}/hello`);
    assert.equal(res.status, 401);
  });

  it('rejects a ticket minted for a different asset', async () => {
    const ticket = signWebTicket({ userId: USER_ID, connectionId: CONNECTION_ID, sessionHash }, 120);
    const res = await request(proxyPort, `/r/${STRIP_SLUG}/?__gwt=${encodeURIComponent(ticket)}`);
    assert.equal(res.status, 401);
  });

  it('mints a ticket over the API and swaps it for a path-scoped cookie', async () => {
    const ticketRes = await request(
      proxyPort,
      '/api/v1/web/ticket',
      { authorization: `Bearer ${loginToken}` },
      JSON.stringify({ connectionId: CONNECTION_ID }),
    );
    assert.equal(ticketRes.status, 200);
    const payload = JSON.parse(ticketRes.body.toString()) as { url: string; expiresIn: number };
    assert.match(payload.url, new RegExp(`^/r/${SLUG}/\\?__gwt=`));
    assert.equal(payload.expiresIn, 120);

    const handoff = await request(proxyPort, payload.url);
    assert.equal(handoff.status, 302);
    assert.equal(handoff.headers.location, `/r/${SLUG}/`);
    const rawCookie = String(handoff.headers['set-cookie']);
    assert.match(rawCookie, new RegExp(`Path=/r/${SLUG}/`));
    assert.match(rawCookie, /HttpOnly/);
    assert.match(rawCookie, /SameSite=Lax/);
  });

  it('proxies HTTP, scopes upstream cookies, and hides OwlGate credentials', async () => {
    const ticket = signWebTicket({ userId: USER_ID, connectionId: CONNECTION_ID, sessionHash }, 120);
    const handoff = await request(proxyPort, `/r/${SLUG}/?__gwt=${encodeURIComponent(ticket)}`);
    const cookie = firstCookie(handoff);
    assert.ok(cookie);

    const res = await request(proxyPort, `/r/${SLUG}/hello`, {
      cookie: `${cookie}; upsess=abc; owlgate_token=${loginToken}`,
      'user-agent': 'web-proxy-test',
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.toString(), 'hello');
    assert.equal(res.headers['x-seen-host'], `127.0.0.1:${upstreamPort}`);

    // Upstream Set-Cookie must be re-scoped so it cannot leak across assets.
    const setCookie = String(res.headers['set-cookie']);
    assert.match(setCookie, new RegExp(`Path=/r/${SLUG}/`));

    // OwlGate's own session cookie never reaches the upstream.
    const forwarded = seen[seen.length - 1].headers.cookie ?? '';
    assert.match(forwarded, /upsess=abc/);
    assert.doesNotMatch(forwarded, /owlgate_token/);
  });

  it('streams large bodies and event streams without buffering them', async () => {
    const ticket = signWebTicket({ userId: USER_ID, connectionId: CONNECTION_ID, sessionHash }, 120);
    const handoff = await request(proxyPort, `/r/${SLUG}/?__gwt=${encodeURIComponent(ticket)}`);
    const cookie = firstCookie(handoff);

    const big = await request(proxyPort, `/r/${SLUG}/big`, { cookie });
    assert.equal(big.status, 200);
    assert.equal(big.body.length, 1024 * 1024);

    const stream = await request(proxyPort, `/r/${SLUG}/stream`, { cookie });
    assert.equal(stream.status, 200);
    assert.equal(stream.body.toString(), 'data: one\n\ndata: two\n\n');
  });

  it('forwards a JSON POST body untouched past the global body parser', async () => {
    const ticket = signWebTicket({ userId: USER_ID, connectionId: CONNECTION_ID, sessionHash }, 120);
    const handoff = await request(proxyPort, `/r/${SLUG}/?__gwt=${encodeURIComponent(ticket)}`);
    const cookie = firstCookie(handoff);
    const payload = JSON.stringify({ hello: 'world', nested: { n: 42 } });

    const res = await request(proxyPort, `/r/${SLUG}/echo`, {
      cookie,
      'content-type': 'application/json',
    }, payload);
    assert.equal(res.status, 200);
    const echoed = JSON.parse(res.body.toString()) as { length: number; body: string };
    assert.equal(echoed.length, Buffer.byteLength(payload));
    assert.deepEqual(JSON.parse(echoed.body), JSON.parse(payload));
  });

  it('strips the upstream prefix and rewrites Location for such targets', async () => {
    const ticket = signWebTicket({ userId: USER_ID, connectionId: STRIP_CONNECTION_ID, sessionHash }, 120);
    const handoff = await request(proxyPort, `/r/${STRIP_SLUG}/?__gwt=${encodeURIComponent(ticket)}`);
    const cookie = firstCookie(handoff);

    const res = await request(proxyPort, `/r/${STRIP_SLUG}/hello`, { cookie });
    assert.equal(res.status, 200);
    assert.equal(seen[seen.length - 1].url, '/hello');

    const redirect = await request(proxyPort, `/r/${STRIP_SLUG}/redir`, { cookie });
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.location, `/r/${STRIP_SLUG}/next`);
  });

  it('carries a WebSocket upgrade through to the upstream and back', async () => {
    const ticket = signWebTicket({ userId: USER_ID, connectionId: CONNECTION_ID, sessionHash }, 120);
    const handoff = await request(proxyPort, `/r/${SLUG}/?__gwt=${encodeURIComponent(ticket)}`);
    const cookie = firstCookie(handoff);

    const ws = new WebSocket(`ws://127.0.0.1:${proxyPort}/r/${SLUG}/ws`, { headers: { cookie } });
    const messages = await new Promise<string[]>((resolve, reject) => {
      const received: string[] = [];
      const timer = setTimeout(() => reject(new Error('websocket timeout')), 4000);
      ws.on('message', (data) => {
        received.push(data.toString());
        if (received.length === 1) ws.send('hi');
        if (received.length === 2) { clearTimeout(timer); resolve(received); }
      });
      ws.on('error', (err) => { clearTimeout(timer); reject(err); });
    });
    ws.close();
    assert.deepEqual(messages, ['ready', 'echo:hi']);
  });

  it('refuses an upgrade without a ticket cookie', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${proxyPort}/r/${SLUG}/ws`);
    const error = await new Promise<Error>((resolve) => {
      ws.on('error', (err) => resolve(err));
      ws.on('open', () => resolve(new Error('unexpectedly opened')));
    });
    assert.match(error.message, /401|Unexpected server response/i);
  });
});