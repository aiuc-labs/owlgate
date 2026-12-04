import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Normalizes a reverse-proxy path prefix (e.g. for Traefik `PathPrefix('/sys/ftp')` routing):
 * always starts with a single leading `/`, never ends with a trailing `/`. Defaults to `'/'`
 * (root) when BASE_PATH is unset — `'/'` is the explicit "no prefix" sentinel; use
 * `config.basePathPrefix` (below) when concatenating onto a sub-path, which treats `'/'` the
 * same as `''` so you never get a doubled leading `/`.
 */
export function normalizeBasePath(raw: string | undefined): string {
  if (!raw) return '/';
  let p = raw.trim();
  if (!p || p === '/') return '/';
  if (!p.startsWith('/')) p = `/${p}`;
  while (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  // The prefix is injected into HTML and Express route patterns, so only plain path segments are safe.
  if (!/^(\/[A-Za-z0-9._~-]+)+$/.test(p) || p.split('/').some((s) => s === '.' || s === '..')) {
    throw new Error(`Invalid BASE_PATH "${raw}": use plain path segments such as /sys/ftp`);
  }
  return p;
}

const tlsDisabled = ['0', 'false', 'off', 'no'].includes((process.env.OWLGATE_TLS ?? process.env.TLS ?? 'on').trim().toLowerCase());

function envFlag(raw: string | undefined): boolean {
  return ['1', 'true', 'on', 'yes'].includes((raw ?? '').trim().toLowerCase());
}

/**
 * Trusted-proxy auth (`owlgate-trusted-auth@1`): the embedding host (Roost) authenticates the
 * user and forwards it in a header. Only loopback peers are accepted, so the listener defaults
 * to loopback in this mode instead of 0.0.0.0 — set HOST explicitly to override.
 */
const trustedAuthEnabled = envFlag(process.env.OWLGATE_TRUSTED_AUTH);

export const config = {
  port: parseInt(process.env.PORT || '7443', 10),
  /** Listen address. Defaults to loopback when trusted auth is on (the proxy is local). */
  host: process.env.HOST || (trustedAuthEnabled ? '127.0.0.1' : '0.0.0.0'),
  /** `OWLGATE_TRUSTED_AUTH=1`: accept loopback requests carrying the host's identity header. */
  trustedAuthEnabled,
  /** Local account the trusted header maps to. Provisioned at startup (admin, random password). */
  trustedUser: (process.env.OWLGATE_TRUSTED_USER || 'roost-admin').trim(),
  /** Optional HMAC key file for the signed `X-Roost-Trusted` variant (see services/trustedAuth.ts). */
  trustedSecretFile: process.env.OWLGATE_TRUSTED_SECRET_FILE || '',
  /** True when the UI is served inside another app and must not render its own login page. */
  embedded: trustedAuthEnabled || envFlag(process.env.OWLGATE_EMBEDDED),
  /**
   * Serve plain HTTP instead of HTTPS. Only for deployments where TLS is terminated in
   * front of OwlGate (reverse proxy, NAS app platform) or on a trusted LAN.
   * Set `OWLGATE_TLS=off`.
   */
  tlsEnabled: !tlsDisabled,
  dataDir: process.env.DATA_DIR || path.resolve(__dirname, '../../..', 'data'),
  tlsCertPath: process.env.TLS_CERT_PATH || '',
  tlsKeyPath: process.env.TLS_KEY_PATH || '',
  jwtSecret: process.env.JWT_SECRET || '',
  sessionTimeout: process.env.SESSION_TIMEOUT || '90d',
  // Reverse-proxy path prefix OwlGate is served under, e.g. '/sys/ftp'. Defaults to '/' (root),
  basePath: normalizeBasePath(process.env.BASE_PATH),

  get dbPath() {
    return path.join(this.dataDir, 'owlgate.db');
  },
  get certsDir() {
    return path.join(this.dataDir, 'certs');
  },
  get recordingsDir() {
    return path.join(this.dataDir, 'recordings');
  },
  get logsDir() {
    return path.join(this.dataDir, 'logs');
  },
  get jwtSecretPath() {
    return path.join(this.dataDir, 'jwt.secret');
  },
  get clientDir() {
    return path.resolve(__dirname, '../../client/dist');
  },
  // `basePath` with the root sentinel ('/') converted to '' — safe to concatenate directly
  // onto a sub-path (`${config.basePathPrefix}/api/v1/...`) without a doubled leading '/'.
  get basePathPrefix() {
    return this.basePath === '/' ? '' : this.basePath;
  },
};
