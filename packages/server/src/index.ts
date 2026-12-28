import http from 'http';
import https from 'https';
import fs from 'fs';
import path from 'path';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { initDb, persistDb } from './db/index.js';
import { initJwt } from './services/jwt.js';
import { initTrustedAuth, isLoopbackHost } from './services/trustedAuth.js';
import { initEncryption } from './services/encryption.js';
import { ensureTlsCerts } from './services/tls.js';
import { setupRdpProxy } from './ws/rdpProxy.js';
import { setupSshProxy } from './ws/sshProxy.js';
import { setupVncProxy } from './ws/vncProxy.js';
import { setupTelnetProxy } from './ws/telnetProxy.js';
import { setupMoonlightProxy } from './ws/moonlightProxy.js';
import { ensureMoonlightWeb, isMoonlightWebAvailable, stopMoonlightWeb } from './services/moonlightWeb.js';
import { startAutoBackupScheduler } from './services/autoBackup.js';
import authRoutes from './routes/auth.js';
import connectionRoutes from './routes/connections.js';
import credentialRoutes from './routes/credentials.js';
import healthRoutes from './routes/health.js';
import settingsRoutes from './routes/settings.js';
import profileRoutes from './routes/profile.js';
import loginSessionsRoutes from './routes/loginSessions.js';
import usersRoutes from './routes/users.js';
import auditRoutes from './routes/audit.js';
import versionRoutes from './routes/version.js';
import sessionsRoutes from './routes/sessions.js';
import backupRoutes from './routes/backup.js';
import smbRoutes from './routes/smb.js';
import sftpRoutes from './routes/sftp.js';
import ftpRoutes from './routes/ftp.js';
import fileSessionsRoutes from './routes/file-sessions.js';
import rolesRoutes from './routes/roles.js';
import notificationsRoutes from './routes/notifications.js';
import databaseRoutes from './routes/database.js';
import moonlightRoutes from './routes/moonlight.js';
import apiTokenRoutes from './routes/apiTokens.js';
import apiSshRoutes from './routes/apiSsh.js';
import apiDocRoutes from './routes/apiDocs.js';
import mcpRoutes from './routes/mcp.js';
import { needScope } from './middleware/apiAuth.js';
import { legacyApiScopeGuard } from './middleware/apiScope.js';
import { closeAllSessions } from './services/apiSsh.js';
import { authRequired } from './middleware/auth.js';
import webAssetRoutes from './routes/webAssets.js';
import { setupWebProxy } from './ws/webProxy.js';
import { ipRulesMiddleware, guardUpgradesByIpRules } from './middleware/ipRules.js';
import { createGlobalJsonParser } from './middleware/bodyParsers.js';
import { isTrustedProxyAddress } from './services/ip.js';
import { renderIndexHtml, renderManifest } from './services/indexHtml.js';

async function main() {
  // Ensure data directories
  for (const dir of [config.dataDir, config.certsDir, config.recordingsDir, config.logsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // Initialize services
  console.log('[OwlGate] Initializing...');
  await initDb();
  initJwt();
  // Trusted-proxy mode needs the DB (it provisions the mapped account), and must run before
  // the listener accepts requests. No-op unless OWLGATE_TRUSTED_AUTH is on.
  initTrustedAuth();
  initEncryption();
  startAutoBackupScheduler();

  // Encrypt any plaintext recording files left from crashed sessions
  if (fs.existsSync(config.recordingsDir)) {
    const { encryptRecordingFileInPlace, isEncryptedRecording } = await import('./services/encryption.js');
    for (const fname of fs.readdirSync(config.recordingsDir)) {
      if (!fname.endsWith('.webm') && !fname.endsWith('.cast')) continue;
      const fp = path.join(config.recordingsDir, fname);
      try {
        const buf = fs.readFileSync(fp);
        if (!isEncryptedRecording(buf)) encryptRecordingFileInPlace(fp);
      } catch { /* skip */ }
    }
  }

  // TLS is optional: behind a reverse proxy or a NAS app gateway the front end already
  // terminates TLS, and a self-signed cert inside the LAN only gets in the way.
  const tls = config.tlsEnabled ? ensureTlsCerts() : null;

  // Reverse-proxy path prefix (e.g. '/sys/ftp'), '' at root. See config.ts#basePathPrefix.
  const bp = config.basePathPrefix;

  // Express app
  const app = express();

  // Trust proxy — dynamically evaluated per request so UI changes take effect
  // without a container restart.
  // The predicate lives in services/ip.ts so WebSocket upgrades resolve the client IP the same way.
  app.set('trust proxy', (ip: string) => isTrustedProxyAddress(ip));
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
        connectSrc: ["'self'", "wss:", "ws:", "data:"],
        imgSrc: ["'self'", "data:", "blob:"],
        mediaSrc: ["'self'", "blob:"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        fontSrc: ["'self'"],
        // Only meaningful over HTTPS. With OWLGATE_TLS=off the page is served over plain HTTP
        // (TLS terminated in front, or embedded in a same-host app), where this directive would
        // rewrite the SPA's own asset requests to https:// and break them.
        upgradeInsecureRequests: tls ? [] : null,
      },
    },
  }));
  // Before any body parser: a blocked IP must not get its body buffered.
  app.use(`${bp}/api/v1`, ipRulesMiddleware);
  // Small global limit; the settings (logo) and connections-import routes mount a larger
  // parser themselves, after auth — see middleware/bodyParsers.ts. The exemption paths
  // include the reverse-proxy prefix.
  app.use(createGlobalJsonParser(bp));
  app.use(cookieParser());

  // CSRF protection: for state-changing API requests that carry a session cookie, validate the
  // Origin/Referer host against the request host. This satisfies the double-submit / origin-check
  // CSRF mitigation pattern. Behind the fnOS app gateway the browser's origin host arrives in
  // X-Forwarded-Host (or is identical to Host), and additional hosts can be allowed through
  // OWLGATE_TRUSTED_ORIGINS; cross-site origins are still rejected.
  app.use(`${bp}/api/v1`, (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      return next();
    }
    // Only apply to cookie-carrying requests
    if (!req.cookies?.owlgate_token) return next();

    const origin = req.headers.origin;
    const referer = req.headers.referer;
    const source = origin ?? (typeof referer === 'string' ? referer : undefined);
    if (!source) return next();

    let sourceHost: string;
    try {
      sourceHost = new URL(source).hostname.toLowerCase();
    } catch {
      return next(); // malformed Origin/Referer — nothing to compare against
    }

    const allowed = new Set<string>();
    for (const header of [req.headers.host, req.headers['x-forwarded-host']]) {
      if (typeof header !== 'string') continue;
      for (const part of header.split(',')) {
        const host = part.trim().toLowerCase();
        if (!host) continue;
        allowed.add(host);
        allowed.add(host.replace(/:\d+$/, ''));
      }
    }
    for (const entry of (process.env.OWLGATE_TRUSTED_ORIGINS || '').split(',')) {
      const raw = entry.trim();
      if (!raw) continue;
      try {
        allowed.add(new URL(raw.includes('://') ? raw : `https://${raw}`).hostname.toLowerCase());
      } catch {
        // ignore malformed entries
      }
    }

    if (allowed.size > 0 && !allowed.has(sourceHost)) {
      res.status(403).json({ error: 'CSRF check failed' });
      return;
    }
    next();
  });

  // API routes
  // Personal access tokens only reach what their scopes allow; browser sessions pass through.
  app.use(`${bp}/api/v1`, legacyApiScopeGuard);
  app.use(`${bp}/api/v1/auth`, authRoutes);
  app.use(`${bp}/api/v1/connections`, connectionRoutes);
  app.use(`${bp}/api/v1/credentials`, credentialRoutes);
  app.use(`${bp}/api/v1/settings`, settingsRoutes);
  app.use(`${bp}/api/v1/profile/login-sessions`, loginSessionsRoutes);
  app.use(`${bp}/api/v1/profile`, profileRoutes);
  app.use(`${bp}/api/v1/users`, usersRoutes);
  app.use(`${bp}/api/v1/audit`, auditRoutes);
  app.use(`${bp}/api/v1/version`, versionRoutes);
  app.use(`${bp}/api/v1/sessions`, sessionsRoutes);
  app.use(`${bp}/api/v1/backup`, backupRoutes);
  app.use(`${bp}/api/v1/smb`, smbRoutes);
  app.use(`${bp}/api/v1/sftp`, sftpRoutes);
  app.use(`${bp}/api/v1/ftp`, ftpRoutes);
  app.use(`${bp}/api/v1/file-sessions`, fileSessionsRoutes);
  app.use(`${bp}/api/v1/roles`, rolesRoutes);
  app.use(`${bp}/api/v1/notifications`, notificationsRoutes);
  app.use(`${bp}/api/v1/db`, databaseRoutes);
  app.use(`${bp}/api/v1/moonlight`, moonlightRoutes);
  app.use(`${bp}/api/v1/web`, webAssetRoutes);
  app.use(`${bp}/health`, healthRoutes);

  // Public API: PAT (ogp_…) or the browser session, plus the generated OpenAPI docs.
  // Asset CRUD reuses the UI router so validation, RBAC and share rules stay identical.
  const assetScope = (req: express.Request, res: express.Response, next: express.NextFunction): void => {
    if (req.method === 'GET' || req.method === 'HEAD') {
      needScope('assets:read')(req, res, next);
      return;
    }
    needScope('assets:write')(req, res, next);
  };
  app.use(`${bp}/api/v1/assets`, authRequired, assetScope, connectionRoutes);
  app.use(`${bp}/api/v1/ssh`, apiSshRoutes);
  app.use(`${bp}/api/v1/api-tokens`, apiTokenRoutes);
  app.use(`${bp}/api`, apiDocRoutes);
  // MCP (Streamable HTTP, stateless). PAT only; see routes/mcp.ts.
  app.use(`${bp}/mcp`, authRequired, mcpRoutes);

  // Global JSON error handler — prevents Express from returning HTML 500 pages
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    // body-parser errors (413 too large, 400 malformed JSON) carry a 4xx status; keep it
    if (err.status && err.status >= 400 && err.status < 500) {
      if (!res.headersSent) res.status(err.status).json({ error: err.status === 413 ? 'Request body too large' : 'Bad request' });
      return;
    }
    console.error('[OwlGate] Unhandled error:', err.message);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // HTTPS server (created before /mlw so the WS upgrade handler can attach)
  const server = tls
    ? https.createServer({ cert: tls.cert, key: tls.key }, app)
    : http.createServer(app);

  // IP rules also apply to every WebSocket upgrade (ssh/rdp/vnc/telnet//mlw) and to /mlw HTTP:
  // /api/v1 is the only Express mount covered by ipRulesMiddleware. Must come before the
  // proxies below register their own 'upgrade' listeners.
  guardUpgradesByIpRules(server);
  app.use(`${bp}/mlw`, ipRulesMiddleware);
  // Web assets obey the same IP rules as the API: a blocked source must not reach an
  // internal system through the proxy either.
  app.use(`${bp}/r`, ipRulesMiddleware);

  // /mlw HTTP + WS: JWT cookie + protocols.moonlight (same authorizeMoonlightAccess)
  // Must be registered before the SPA catch-all.
  setupMoonlightProxy(server, app, bp);

  // /r/<slug> HTTP + WS: ticket cookie (see routes/webAssets.ts). Registered before the SPA
  // catch-all so an asset path is never answered with the frontend index.html.
  setupWebProxy(server, app, bp);

  // Serve frontend static files
  const clientDir = config.clientDir;
  if (fs.existsSync(clientDir)) {
    if (bp) {
      const manifest = renderManifest(clientDir, bp);
      app.get(`${bp}/manifest.webmanifest`, (_req, res) => {
        res.type('application/manifest+json').send(manifest);
      });
    }
    app.use(bp || '/', express.static(clientDir, { index: false }));
    const indexHtml = renderIndexHtml(clientDir, bp);
    app.get(`${bp}/{*splat}`, (_req, res) => {
      res.type('html').send(indexHtml);
    });
  } else {
    app.get(bp || '/', (_req, res) => {
      res.json({ message: 'OwlGate API is running. Frontend not built yet.' });
    });
  }

  // WebSocket proxies
  setupRdpProxy(server, bp);
  setupSshProxy(server, bp);
  setupVncProxy(server, bp);
  setupTelnetProxy(server, bp);

  // Graceful shutdown
  function shutdown() {
    console.log('\n[OwlGate] Shutting down gracefully...');
    stopMoonlightWeb();
    closeAllSessions();
    persistDb();
    server.close(() => {
      console.log('[OwlGate] Server closed.');
      process.exit(0);
    });
    // Keep-alive sockets from a reverse proxy would otherwise hold the close callback for the
    // full 10s timeout, delaying a supervisor restart (and the port being reusable).
    server.closeIdleConnections();
    setTimeout(() => process.exit(1), 10000);
  }

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  // Start
  server.listen(config.port, config.host, () => {
    console.log(`[OwlGate] Running on ${tls ? 'https' : 'http'}://${config.host}:${config.port}`);
    if (config.trustedAuthEnabled && !isLoopbackHost(config.host)) {
      console.warn(
        `[OwlGate] trusted auth is enabled but the listener is bound to ${config.host}; only loopback peers can authenticate`,
      );
    }
    if (isMoonlightWebAvailable()) {
      ensureMoonlightWeb().catch((err) => {
        console.error('[Moonlight] Failed to start:', err instanceof Error ? err.message : err);
      });
    }
  });
}

main().catch((err) => {
  console.error('[OwlGate] Fatal error:', err);
  process.exit(1);
});
