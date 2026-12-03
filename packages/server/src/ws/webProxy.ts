import http from 'http';
import https from 'https';
import net from 'net';
import tls from 'tls';
import type { Server, IncomingMessage } from 'http';
import type { Duplex } from 'stream';
import type { Express, Request, Response } from 'express';
import { config } from '../config.js';
import { queryAll, queryOne } from '../db/helpers.js';
import { connectionAccessWhere, userHasPermission } from '../services/permissions.js';
import { checkAndTouchSession } from '../services/loginSession.js';
import { signWebTicket, verifyWebTicket } from '../services/jwt.js';
import { logAudit } from '../services/audit.js';
import { resolveClientIp } from '../services/ip.js';
import {
  WEB_TICKET_PARAM,
  outgoingRequestHeaders,
  outgoingResponseHeaders,
  outgoingUpgradeHeaders,
  publicBasePath,
  readWebConfig,
  splitAssetPath,
  upstreamPath,
  webCookieName,
} from '../services/webTargets.js';
import { parseCookie } from './moonlightAuth.js';

/** Handoff ticket lifetime — only spans the redirect that sets the cookie. */
const HANDOFF_TICKET_TTL_SECONDS = 120;
/** Cookie ticket lifetime — how long an opened asset keeps working without re-opening it. */
const COOKIE_TICKET_TTL_SECONDS = 8 * 60 * 60;

interface WebAssetRow {
  id: string;
  user_id: string;
  name: string;
  host: string;
  port: number;
  extra_config_json: string | null;
}

/** Public slug stored at create time in `extra_config_json.slug`; derived for legacy rows. */
export function assetSlug(asset: Pick<WebAssetRow, 'id' | 'name' | 'extra_config_json'>): string {
  if (asset.extra_config_json) {
    try {
      const parsed = JSON.parse(asset.extra_config_json) as { slug?: unknown };
      if (typeof parsed.slug === 'string' && parsed.slug) return parsed.slug;
    } catch {
      // fall through to derivation
    }
  }
  const base = asset.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const suffix = asset.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toLowerCase();
  return `${base || 'web'}-${suffix}`;
}

export function listWebAssets(): WebAssetRow[] {
  return queryAll<WebAssetRow>(
    'SELECT id, user_id, name, host, port, extra_config_json FROM connections WHERE protocol = ? ORDER BY sort_order, name COLLATE NOCASE ASC',
    ['web'],
  );
}

export function findWebAssetBySlug(slug: string): WebAssetRow | null {
  if (!slug) return null;
  const match = listWebAssets().find((asset) => assetSlug(asset) === slug);
  return match ?? null;
}

type AssetAuthOk = { ok: true; userId: string; sessionHash: string };
type AssetAuthFail = { ok: false; status: 400 | 401 | 403; error: string };

/**
 * Validate an asset ticket: signature + expiry, the asset it was issued for, the login
 * session behind it, the `protocols.web` permission, and current access to the connection
 * (shares and folder grants are re-evaluated on every request, not just when opened).
 */
export function authorizeAssetTicket(asset: WebAssetRow, token: string): AssetAuthOk | AssetAuthFail {
  let payload;
  try {
    payload = verifyWebTicket(token);
  } catch {
    return { ok: false, status: 401, error: 'Invalid or expired asset ticket' };
  }

  if (payload.connectionId !== asset.id) {
    return { ok: false, status: 401, error: 'Asset ticket does not match this asset' };
  }

  const session = checkAndTouchSession(payload.sessionHash, false);
  if (session === 'revoked') return { ok: false, status: 401, error: 'Session has been revoked' };
  if (session === 'idle_expired') return { ok: false, status: 401, error: 'Session expired due to inactivity' };

  const user = queryOne<{ role: string }>('SELECT role FROM users WHERE id = ?', [payload.userId]);
  if (!user) return { ok: false, status: 401, error: 'User no longer exists' };

  if (!userHasPermission(payload.userId, 'protocols.web')) {
    return { ok: false, status: 403, error: 'Web protocol not permitted' };
  }

  const access = connectionAccessWhere('connections', payload.userId, user.role);
  const reachable = queryOne(
    `SELECT 1 FROM connections WHERE connections.id = ? AND ${access.where}`,
    [asset.id, ...access.params],
  );
  if (!reachable) return { ok: false, status: 403, error: 'Asset not accessible' };

  return { ok: true, userId: payload.userId, sessionHash: payload.sessionHash };
}

function writeUpgradeError(socket: Duplex, status: number, reason: string): void {
  socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 64 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64 });

/** Upstream path for a request/upgrade URL, or null when it is outside this asset. */
function resolveUpstreamPath(rawUrl: string, assetBase: string, config: ReturnType<typeof readWebConfig>): string | null {
  const split = splitAssetPath(rawUrl, assetBase);
  if (!split) return null;
  return `${upstreamPath(config, split.rest)}${split.search}`;
}

/**
 * Reverse-proxy web assets at `${basePathPrefix}/r/<slug>`.
 *
 * Authentication is a ticket, not a header: a browser navigation or a WebSocket handshake
 * cannot carry `Authorization`. `POST /api/v1/web/ticket` mints a short handoff ticket, the
 * proxy swaps it for a path-scoped HttpOnly cookie, and every later request — subresources,
 * XHR, SSE, WebSocket — authenticates with that cookie. The target itself never comes from
 * the request, so this cannot be used as an open proxy.
 */
export function setupWebProxy(server: Server, app: Express, basePathPrefix = ''): void {
  const mountBase = `${basePathPrefix}/r`;

  app.use(mountBase, (req: Request, res: Response) => {
    // req.originalUrl keeps the mount prefix, so this handler does not depend on how Express
    // rewrites req.url inside a mount.
    const original = req.originalUrl || req.url || '';
    const below = original.startsWith(mountBase) ? original.slice(mountBase.length) : original;
    const queryIndex = below.indexOf('?');
    const pathBelow = queryIndex === -1 ? below : below.slice(0, queryIndex);
    const search = queryIndex === -1 ? '' : below.slice(queryIndex);

    const slug = pathBelow.replace(/^\//, '').split('/')[0] ?? '';
    if (!slug) {
      res.status(404).json({ error: 'Unknown asset' });
      return;
    }

    const asset = findWebAssetBySlug(slug);
    if (!asset) {
      res.status(404).json({ error: 'Unknown asset' });
      return;
    }

    const base = publicBasePath(basePathPrefix, slug);

    // Canonical trailing slash: the cookie Path is `${base}/`, so the bare base must redirect
    // or the first navigation would arrive without its ticket.
    if (pathBelow === `/${slug}`) {
      res.redirect(302, `${base}/${search.startsWith('?') ? search : ''}`);
      return;
    }

    const cfg = readWebConfig(asset.extra_config_json, asset.host, asset.port, config.port);
    const cookieName = webCookieName(slug);
    const assetBase = `/${slug}`;

    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const handoff = params.get(WEB_TICKET_PARAM);
    const cookieToken = parseCookie(req.headers.cookie, cookieName);
    const token = handoff || cookieToken;

    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    const auth = authorizeAssetTicket(asset, token);
    if (!auth.ok) {
      logAudit({
        eventType: 'web.asset.denied',
        target: base,
        details: { reason: auth.error },
        ipAddress: resolveClientIp(req),
      });
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    if (handoff) {
      // Swap the one-shot handoff ticket for a path-scoped cookie, then redirect so the
      // ticket never survives in history, Referer headers, or the address bar.
      const nextCookie = signWebTicket(
        { userId: auth.userId, connectionId: asset.id, sessionHash: auth.sessionHash },
        COOKIE_TICKET_TTL_SECONDS,
      );
      params.delete(WEB_TICKET_PARAM);
      const rest = params.toString();
      logAudit({
        userId: auth.userId,
        eventType: 'web.asset.opened',
        target: base,
        details: { connectionId: asset.id, name: asset.name },
        ipAddress: resolveClientIp(req),
      });
      const secureFlag = config.tlsEnabled || req.protocol === 'https' ? '; Secure' : '';
      res.setHeader(
        'set-cookie',
        `${cookieName}=${nextCookie}; Path=${base}/; HttpOnly${secureFlag}; SameSite=Lax; Max-Age=${COOKIE_TICKET_TTL_SECONDS}`,
      );
      res.setHeader('cache-control', 'no-store');
      res.redirect(302, `${base}/${rest ? `?${rest}` : ''}`);
      return;
    }

    const upstreamTarget = resolveUpstreamPath(below, assetBase, cfg);
    if (!upstreamTarget) {
      res.status(404).json({ error: 'Not found' });
      return;
    }

    // The helmet policy mounted globally would break every proxied app (no inline scripts,
    // no cross-origin assets). The upstream's own policy is forwarded instead.
    res.removeHeader('content-security-policy');
    res.removeHeader('cross-origin-opener-policy');
    res.removeHeader('cross-origin-embedder-policy');
    res.removeHeader('cross-origin-resource-policy');
    res.removeHeader('x-frame-options');
    // Keep streaming responses (SSE, long polls) unbuffered.
    res.setHeader('x-accel-buffering', 'no');

    const headers = outgoingRequestHeaders(req.headers, {
      host: asset.host,
      port: asset.port,
      clientIp: resolveClientIp(req),
    });

    const isTls = cfg.scheme === 'https';
    const requestOptions: https.RequestOptions = {
      host: asset.host,
      port: asset.port,
      path: upstreamTarget,
      method: req.method,
      headers,
      agent: isTls ? httpsAgent : httpAgent,
    };
    if (isTls) {
      requestOptions.rejectUnauthorized = !cfg.skipTlsVerify;
      if (!net.isIP(asset.host)) requestOptions.servername = asset.host;
    }

    const proxyReq = (isTls ? https : http).request(requestOptions, (proxyRes) => {
      res.writeHead(proxyRes.statusCode ?? 502, outgoingResponseHeaders(proxyRes.headers, base, cfg));
      res.flushHeaders();
      proxyRes.pipe(res);
      proxyRes.on('error', () => res.destroy());
    });

    proxyReq.setTimeout(0);
    res.setTimeout(0);
    // The browser tab was closed or navigated away: drop the upstream request instead of
    // leaving it to finish against the target on its own.
    res.on('close', () => {
      if (!res.writableEnded) proxyReq.destroy();
    });
    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        res.status(502).json({ error: `Upstream error: ${err.message}` });
      } else {
        res.destroy();
      }
    });

    req.pipe(proxyReq);
  });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const clientSocket = socket as net.Socket;
    const rawUrl = req.url ?? '';
    const queryIndex = rawUrl.indexOf('?');
    const pathOnly = queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex);
    if (!pathOnly.startsWith(`${mountBase}/`)) return;

    const slug = pathOnly.slice(mountBase.length + 1).split('/')[0] ?? '';
    const asset = findWebAssetBySlug(slug);
    if (!asset) {
      writeUpgradeError(clientSocket, 404, 'Not Found');
      return;
    }

    const base = publicBasePath(basePathPrefix, slug);
    const cfg = readWebConfig(asset.extra_config_json, asset.host, asset.port, config.port);
    if (!cfg.allowUpgrade) {
      writeUpgradeError(clientSocket, 403, 'Forbidden');
      return;
    }

    const token = parseCookie(req.headers.cookie, webCookieName(slug));
    if (!token) {
      writeUpgradeError(clientSocket, 401, 'Unauthorized');
      return;
    }

    const auth = authorizeAssetTicket(asset, token);
    if (!auth.ok) {
      logAudit({
        eventType: 'web.asset.denied',
        target: base,
        details: { reason: auth.error, upgrade: true },
        ipAddress: resolveClientIp(req),
      });
      writeUpgradeError(clientSocket, auth.status === 403 ? 403 : 401, 'Unauthorized');
      return;
    }

    const upstreamTarget = resolveUpstreamPath(rawUrl, base, cfg);
    if (!upstreamTarget) {
      writeUpgradeError(clientSocket, 404, 'Not Found');
      return;
    }

    const isTls = cfg.scheme === 'https';
    const upstream = isTls
      ? tls.connect({
        host: asset.host,
        port: asset.port,
        rejectUnauthorized: !cfg.skipTlsVerify,
        servername: net.isIP(asset.host) ? undefined : asset.host,
      })
      : net.connect({ host: asset.host, port: asset.port });

    upstream.setNoDelay(true);
    clientSocket.setNoDelay(true);
    upstream.setTimeout(0);
    clientSocket.setTimeout(0);

    let handshakeSent = false;
    upstream.once(isTls ? 'secureConnect' : 'connect', () => {
      handshakeSent = true;
      const outHeaders = outgoingUpgradeHeaders(req.headers, {
        host: asset.host,
        port: asset.port,
        clientIp: resolveClientIp(req),
      });
      const lines = [`${req.method ?? 'GET'} ${upstreamTarget} HTTP/1.1`];
      for (const [name, value] of Object.entries(outHeaders)) {
        const values = Array.isArray(value) ? value : [value];
        for (const item of values) lines.push(`${name}: ${item}`);
      }
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });

    const teardown = () => {
      upstream.destroy();
      clientSocket.destroy();
    };
    upstream.on('error', () => {
      if (!handshakeSent) writeUpgradeError(clientSocket, 502, 'Bad Gateway');
      else teardown();
    });
    upstream.on('close', teardown);
    clientSocket.on('error', teardown);
    clientSocket.on('close', teardown);
  });
}