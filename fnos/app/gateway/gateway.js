#!/usr/bin/env node
'use strict';

/**
 * fnOS unified-gateway front end for OwlGate.
 *
 * fnOS nginx serves every app under https://<host>:<port>/app/<appname>/ and forwards to
 * ${TRIM_APPDEST}/app.sock. This process owns that socket and proxies it to the OwlGate node
 * service on loopback, which runs with BASE_PATH=/app/owlgate and therefore expects the
 * prefix to still be present (no stripping here).
 *
 * Plain HTTP + WebSocket upgrade are both proxied verbatim; the original Host header is kept
 * so the app's same-origin CSRF check still sees the browser's origin host.
 */

const fs = require('fs');
const http = require('http');
const net = require('net');

const SOCKET = process.env.OWLGATE_GATEWAY_SOCKET || '';
const PREFIX = (process.env.OWLGATE_GATEWAY_PREFIX || '/app/owlgate').replace(/\/+$/, '');
const UPSTREAM = process.env.OWLGATE_GATEWAY_UPSTREAM || '127.0.0.1:19080';

if (!SOCKET) {
  console.error('[gateway] OWLGATE_GATEWAY_SOCKET is required');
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

/** The app runs with BASE_PATH set, so every request must carry the prefix. */
function withPrefix(url) {
  const i = url.indexOf('?');
  const path = i === -1 ? url : url.slice(0, i);
  if (path === PREFIX || path.startsWith(`${PREFIX}/`)) return url;
  return `${PREFIX}${url.startsWith('/') ? '' : '/'}${url}`;
}

function forwardHeaders(incoming) {
  const headers = { ...incoming.headers };
  headers['x-forwarded-host'] = headers['x-forwarded-host'] || headers.host || '';
  headers['x-forwarded-proto'] = headers['x-forwarded-proto'] || 'https';
  headers['x-forwarded-prefix'] = PREFIX;
  return headers;
}

const server = http.createServer((req, res) => {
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
});

server.on('upgrade', (req, socket, head) => {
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
});

function start() {
  try {
    fs.unlinkSync(SOCKET);
  } catch (err) {
    if (err.code !== 'ENOENT') log(`cannot remove stale socket: ${err.message}`);
  }
  server.listen(SOCKET, () => {
    try {
      fs.chmodSync(SOCKET, 0o666);
    } catch (err) {
      log(`chmod socket failed: ${err.message}`);
    }
    log(`listening on ${SOCKET} -> http://${UP_HOST}:${UP_PORT}${PREFIX}`);
  });
}

server.on('error', (err) => {
  log(`server error: ${err.message}`);
  process.exit(1);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    log(`received ${signal}, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}

start();
