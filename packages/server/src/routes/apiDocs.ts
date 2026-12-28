/**
 * OpenAPI 3.1 description of the public API plus a Swagger UI page at /api/docs.
 *
 * The document is hand-written (no codegen step) — keep it in sync when endpoints change;
 * the request/response shapes below mirror the handlers in apiTokens.ts / apiSsh.ts and the
 * flat listing in routes/connections.ts.
 */
import express, { Router, type Request, type Response } from 'express';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
import { getSetting } from '../services/settings.js';
import { config } from '../config.js';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

function appVersion(): string {
  if (process.env.TRIM_APPVER) return process.env.TRIM_APPVER.trim();
  try {
    const pkg = require(path.resolve(__dirname, '../../../../package.json')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function spec() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'OwlGate API',
      version: appVersion(),
      description:
        'Remote access portal API. Authenticate with a personal access token (`Authorization: Bearer ogp_…`, see /api/v1/api-tokens) or the browser session. Token scopes: assets:read, assets:write, ssh:exec, ssh:session, audit:read, admin.',
    },
    servers: [{ url: '/' }],
    tags: [
      { name: 'Tokens', description: 'Personal access tokens' },
      { name: 'Assets', description: 'Connections and folders' },
      { name: 'SSH', description: 'Command execution and persistent sessions' },
      { name: 'Meta', description: 'Health and version' },
    ],
    security: [{ bearerAuth: [] }, { cookieAuth: [] }],
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', description: 'Personal access token (ogp_…)' },
        cookieAuth: { type: 'apiKey', in: 'cookie', name: 'owlgate_token' },
      },
      schemas: {
        Error: {
          type: 'object',
          properties: { error: { type: 'string' }, code: { type: 'string' } },
          required: ['error'],
        },
        ApiToken: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            scopes: { type: 'array', items: { type: 'string' } },
            expiresAt: { type: ['string', 'null'], format: 'date-time' },
            lastUsedAt: { type: ['string', 'null'] },
            createdAt: { type: 'string' },
            token: { type: 'string', description: 'Only returned once, at creation time' },
          },
        },
        Asset: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            protocol: { type: 'string', enum: ['ssh', 'rdp', 'vnc', 'telnet', 'smb', 'sftp', 'ftp', 'postgres', 'mysql', 'web'] },
            host: { type: 'string' },
            port: { type: 'integer' },
            username: { type: ['string', 'null'] },
            groupId: { type: ['string', 'null'] },
            groupName: { type: ['string', 'null'] },
            tags: { type: 'array', items: { type: 'string' } },
            hasPassword: { type: 'boolean' },
            hasPrivateKey: { type: 'boolean' },
            credentialId: { type: ['string', 'null'] },
            extraConfig: { type: ['object', 'null'] },
            updatedAt: { type: ['string', 'null'] },
          },
        },
        Folder: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            parentId: { type: ['string', 'null'] },
            sortOrder: { type: 'integer' },
          },
        },
        ExecResult: {
          type: 'object',
          properties: {
            stdout: { type: 'string' },
            stderr: { type: 'string' },
            exitCode: { type: ['integer', 'null'] },
            signal: { type: ['string', 'null'] },
            durationMs: { type: 'integer' },
            truncated: { type: 'boolean' },
            timedOut: { type: 'boolean' },
            host: { type: 'string' },
            port: { type: 'integer' },
            username: { type: 'string' },
            hostFingerprint: { type: 'string' },
          },
        },
        SshSession: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            host: { type: 'string' },
            port: { type: 'integer' },
            username: { type: 'string' },
            hostFingerprint: { type: 'string' },
            createdAt: { type: 'string' },
            lastUsedAt: { type: 'string' },
            idleTimeoutSec: { type: 'integer' },
          },
        },
        SshTargetInput: {
          type: 'object',
          properties: {
            connectionId: { type: 'string', description: 'Existing SSH asset; host/port/credentials come from it unless overridden' },
            host: { type: 'string', description: 'Ad-hoc target (required when connectionId is absent)' },
            port: { type: 'integer', default: 22 },
            username: { type: 'string' },
            password: { type: 'string' },
            privateKey: { type: 'string', description: 'PEM/OpenSSH private key' },
            passphrase: { type: 'string' },
            hostFingerprint: { type: 'string', description: 'Expected SHA-256 host key; omit to trust on first use' },
          },
        },
      },
    },
    paths: {
      '/api/v1/api-tokens': {
        get: { tags: ['Tokens'], summary: 'List my API tokens', responses: { 200: { description: 'Token list' } } },
        post: {
          tags: ['Tokens'],
          summary: 'Create an API token',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name'],
                  properties: {
                    name: { type: 'string' },
                    scopes: { type: 'array', items: { type: 'string' } },
                    expiresInDays: { type: 'integer', minimum: 1, maximum: 365 },
                  },
                },
              },
            },
          },
          responses: { 201: { description: 'Token created (plaintext returned once)' }, 403: { description: 'Admin scope requires an admin' } },
        },
      },
      '/api/v1/api-tokens/{id}': {
        delete: {
          tags: ['Tokens'],
          summary: 'Revoke a token',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 204: { description: 'Revoked' }, 404: { description: 'Not found' } },
        },
      },
      '/api/v1/assets': {
        get: {
          tags: ['Assets'],
          summary: 'List connections',
          description: 'With any query parameter the response is a flat page; without parameters it is the UI tree.',
          parameters: [
            { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
            { name: 'pageSize', in: 'query', schema: { type: 'integer', default: 50, maximum: 200 } },
            { name: 'protocol', in: 'query', schema: { type: 'string' } },
            { name: 'groupId', in: 'query', schema: { type: 'string' } },
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'tag', in: 'query', schema: { type: 'string' } },
          ],
          responses: { 200: { description: 'Connection page', content: { 'application/json': { schema: { type: 'object', properties: { items: { type: 'array', items: { $ref: '#/components/schemas/Asset' } }, total: { type: 'integer' }, page: { type: 'integer' }, pageSize: { type: 'integer' } } } } } } },
        },
        post: { tags: ['Assets'], summary: 'Create a connection', responses: { 201: { description: 'Created' }, 400: { description: 'Validation error' } } },
      },
      '/api/v1/assets/{id}': {
        get: { tags: ['Assets'], summary: 'Get a connection (no secrets)', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Connection' }, 404: { description: 'Not found' } } },
        put: { tags: ['Assets'], summary: 'Update a connection', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Updated' } } },
        delete: { tags: ['Assets'], summary: 'Delete a connection', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 204: { description: 'Deleted' } } },
      },
      '/api/v1/assets/groups': {
        get: { tags: ['Assets'], summary: 'List folders', responses: { 200: { description: 'Folders', content: { 'application/json': { schema: { type: 'object', properties: { items: { type: 'array', items: { $ref: '#/components/schemas/Folder' } } } } } } } } },
        post: { tags: ['Assets'], summary: 'Create a folder', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, parentId: { type: ['string', 'null'] } } } } } }, responses: { 201: { description: 'Created' } } },
      },
      '/api/v1/assets/groups/{id}': {
        put: { tags: ['Assets'], summary: 'Update a folder', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Updated' } } },
        delete: { tags: ['Assets'], summary: 'Delete a folder', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 204: { description: 'Deleted' } } },
      },
      '/api/v1/ssh/exec': {
        post: {
          tags: ['SSH'],
          summary: 'Run one command (new connection, closed afterwards)',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  allOf: [
                    { $ref: '#/components/schemas/SshTargetInput' },
                    {
                      type: 'object',
                      required: ['command'],
                      properties: {
                        command: { type: 'string' },
                        workdir: { type: 'string' },
                        timeoutSec: { type: 'integer', default: 30, maximum: 300 },
                        maxBytes: { type: 'integer', default: 1048576, maximum: 8388608 },
                      },
                    },
                  ],
                },
              },
            },
          },
          responses: {
            200: { description: 'Command finished', content: { 'application/json': { schema: { $ref: '#/components/schemas/ExecResult' } } } },
            400: { description: 'Command blocked or bad request' },
            502: { description: 'SSH connection failed' },
          },
        },
      },
      '/api/v1/ssh/sessions': {
        post: { tags: ['SSH'], summary: 'Open a persistent session', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SshTargetInput' } } } }, responses: { 201: { description: 'Session', content: { 'application/json': { schema: { $ref: '#/components/schemas/SshSession' } } } } } },
        get: { tags: ['SSH'], summary: 'List my sessions', responses: { 200: { description: 'Sessions' } } },
      },
      '/api/v1/ssh/sessions/{id}/exec': {
        post: {
          tags: ['SSH'],
          summary: 'Run a command on an open session',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['command'], properties: { command: { type: 'string' }, workdir: { type: 'string' }, timeoutSec: { type: 'integer' }, maxBytes: { type: 'integer' } } } } } },
          responses: { 200: { description: 'Result', content: { 'application/json': { schema: { $ref: '#/components/schemas/ExecResult' } } } }, 404: { description: 'Session gone' }, 409: { description: 'Session busy' } },
        },
      },
      '/api/v1/ssh/sessions/{id}': {
        delete: { tags: ['SSH'], summary: 'Close a session', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 204: { description: 'Closed' } } },
      },
      '/api/v1/version': { get: { tags: ['Meta'], summary: 'Version and update status', responses: { 200: { description: 'Version' } } } },
      '/api/v1/health': { get: { tags: ['Meta'], summary: 'Liveness probe', responses: { 200: { description: 'OK' } } } },
    },
  };
}

const router = Router();
// The public API lives under the app's BASE_PATH when it runs behind the fnOS gateway.
const bp = config.basePathPrefix;

router.get('/openapi.json', (_req: Request, res: Response) => {
  if (getSetting('api.docs_enabled') === 'false') {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  res.json(spec());
});

const swaggerDir = (() => {
  try {
    return path.dirname(require.resolve('swagger-ui-dist/package.json'));
  } catch {
    return null;
  }
})();

if (swaggerDir) {
  router.use('/docs/assets', express.static(swaggerDir, { index: false, maxAge: '1h' }));
}

router.get('/docs/init.js', (_req: Request, res: Response) => {
  res.type('application/javascript').send(`window.ui = SwaggerUIBundle({
  url: '${bp}/api/openapi.json',
  dom_id: '#swagger-ui',
  deepLinking: true,
  persistAuthorization: true,
  tryItOutEnabled: true,
  presets: [SwaggerUIBundle.presets.apis],
});`);
});

router.get('/docs', (_req: Request, res: Response) => {
  if (getSetting('api.docs_enabled') === 'false') {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  res.type('html').send(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>OwlGate API</title>
<link rel="stylesheet" href="${bp}/api/docs/assets/swagger-ui.css" />
<style>body{margin:0}.topbar{display:none}</style>
</head>
<body>
<div id="swagger-ui"></div>
<script src="${bp}/api/docs/assets/swagger-ui-bundle.js"></script>
<script src="${bp}/api/docs/init.js"></script>
</body>
</html>`);
});

export default router;
