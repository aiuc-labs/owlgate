#!/usr/bin/env node
'use strict';

/**
 * fnOS entry front end for OwlGate.
 *
 * Two listeners share one proxy core:
 *   - the unified gateway socket (${TRIM_APPDEST}/app.sock): fnOS nginx serves
 *     https://<host>:<port>/app/<appname>/ and forwards here with the prefix intact;
 *   - an optional plain-HTTP LAN port (OWLGATE_GATEWAY_PORT): the "non-gateway" entry, for
 *     direct access without the NAS session. Requests there are redirected to the prefix the
 *     app is built for (BASE_PATH=/app/cc.aiuc.owlgate) so its router and asset paths line up.
 *
 * HTTP and WebSocket upgrades are proxied verbatim to the loopback service, keeping the
 * browser's Host so the app's same-origin CSRF check still sees the real origin.
 */

const fs = require('fs');
const http = require('http');
const net = require('net');

const SOCKET = process.env.OWLGATE_GATEWAY_SOCKET || '';
const PORT = Number(process.env.OWLGATE_GATEWAY_PORT || 0);
const HOST = process.env.OWLGATE_GATEWAY_HOST || '0.0.0.0';
const PREFIX = (process.env.OWLGATE_GATEWAY_PREFIX || '/app/cc.aiuc.owlgate').replace(/\/+$/, '');
const UPSTREAM = process.env.OWLGATE_GATEWAY_UPSTREAM || '127.0.0.1:19080';

if (!SOCKET && !(Number.isInteger(PORT) && PORT > 0)) {
  console.error('[gateway] neither OWLGATE_GATEWAY_SOCKET nor OWLGATE_GATEWAY_PORT is set');
  process.exit(1);
}

const sep = UPSTREAM.lastIndexOf(':');
const UP_HOST = UPSTREAM.slice(0, sep) || '127.0.0.1';
const UP_PORT = Number(UPSTREAM.slice(sep + 1));
if (!Number.isInteger(UP_PORT) || UP_PORT <= 0) {
  console.error(`[gateway] invalid OWLGATE_GATEWAY_UPSTREAM: ${UPSTREAM}`);
  process.exit(1);
}

function log(msg) {
  console.log(`${new Date().toISOString()} [gateway] ${msg}`);
}

function hasPrefix(path) {
  return path === PREFIX || path.startsWith(`${PREFIX}/`);
}

/** The app runs with BASE_PATH set, so every request must carry the prefix. */
function withPrefix(url) {
  const i = url.indexOf('?');
  const path = i === -1 ? url : url.slice(0, i);
  if (hasPrefix(path)) return url;
  return `${PREFIX}${url.startsWith('/') ? '' : '/'}${url}`;
}

function forwardHeaders(incoming) {
  const headers = { ...incoming.headers };
  headers['x-forwarded-host'] = headers['x-forwarded-host'] || headers.host || '';
  headers['x-forwarded-proto'] = headers['x-forwarded-proto'] || 'https';
  headers['x-forwarded-prefix'] = PREFIX;
  return headers;
}

function handleRequest(req, res) {
  const target = withPrefix(req.url || '/');
  const upstream = http.request(
    {
      host: UP_HOST,
      port: UP_PORT,
      method: req.method,
      path: target,
      headers: forwardHeaders(req),
    },
    (upRes) => {
      res.writeHead(upRes.statusCode || 502, upRes.headers);
      upRes.pipe(res);
    },
  );
  upstream.on('error', (err) => {
    log(`upstream error ${req.method} ${target}: ${err.message}`);
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`OwlGate upstream unavailable: ${err.message}`);
  });
  req.pipe(upstream);
}

function handleUpgrade(req, socket, head) {
  const target = withPrefix(req.url || '/');
  const upstream = net.connect(UP_PORT, UP_HOST, () => {
    const headers = forwardHeaders(req);
    let raw = `${req.method || 'GET'} ${target} HTTP/1.1\r\n`;
    for (const [name, value] of Object.entries(headers)) {
      if (Array.isArray(value)) {
        for (const item of value) raw += `${name}: ${item}\r\n`;
      } else if (value !== undefined) {
        raw += `${name}: ${value}\r\n`;
      }
    }
    raw += '\r\n';
    upstream.write(raw);
    if (head && head.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
  upstream.on('error', (err) => {
    log(`upgrade error ${target}: ${err.message}`);
    socket.destroy();
  });
}

/** Direct LAN port: send the browser to the prefix the SPA is built for. */
function handleDirectRequest(req, res) {
  const url = req.url || '/';
  const i = url.indexOf('?');
  const path = i === -1 ? url : url.slice(0, i);
  if (!hasPrefix(path)) {
    const query = i === -1 ? '' : url.slice(i);
    const location = `${PREFIX}${path === '/' ? '/' : path}${query}`;
    res.writeHead(302, { location });
    res.end();
    return;
  }
  handleRequest(req, res);
}

function attach(server, requestHandler) {
  server.on('request', requestHandler);
  server.on('upgrade', handleUpgrade);
  server.on('error', (err) => {
    log(`server error: ${err.message}`);
    process.exit(1);
  });
}

function startSocket() {
  if (!SOCKET) return null;
  try {
    fs.unlinkSync(SOCKET);
  } catch (err) {
    if (err.code !== 'ENOENT') log(`cannot remove stale socket: ${err.message}`);
  }
  const server = http.createServer();
  attach(server, handleRequest);
  server.listen(SOCKET, () => {
    try {
      fs.chmodSync(SOCKET, 0o666);
    } catch (err) {
      log(`chmod socket failed: ${err.message}`);
    }
    log(`socket ${SOCKET} -> http://${UP_HOST}:${UP_PORT}${PREFIX}`);
  });
  return server;
}

function startPort() {
  if (!(Number.isInteger(PORT) && PORT > 0)) return null;
  const server = http.createServer();
  attach(server, handleDirectRequest);
  server.listen(PORT, HOST, () => {
    log(`lan port ${HOST}:${PORT} -> http://${UP_HOST}:${UP_PORT}${PREFIX}`);
  });
  return server;
}

const servers = [startSocket(), startPort()].filter(Boolean);

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    log(`received ${signal}, shutting down`);
    let open = servers.length;
    const done = () => {
      open -= 1;
      if (open <= 0) process.exit(0);
    };
    for (const server of servers) server.close(done);
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
