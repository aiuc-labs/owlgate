/**
 * Web asset targets: the reverse-proxy side of OwlGate.
 *
 * A target is an ordinary `connections` row with `protocol = 'web'`. Its upstream scheme,
 * self-hosted path prefix and header-rewriting switches live in `extra_config_json`, so no
 * extra columns are needed beyond the v28 protocol CHECK.
 *
 * Everything in this module is a pure function over strings/objects: the proxy handler, the
 * ticket route and the tests all share the same path/header rewriting rules.
 */
import crypto from 'crypto';

export interface WebTargetConfig {
  /** Upstream scheme. Defaults to `http`. */
  scheme: 'http' | 'https';
  /** Path prefix the upstream already serves itself under, e.g. `/chromium/`. `'/'` when none. */
  basePath: string;
  /**
   * Strip `basePath` before forwarding. Needed only for upstreams that cannot be told about
   * a prefix from the outside (they emit root-relative links); the proxy then re-adds the
   * public prefix to `Location` and cookie paths.
   */
  stripPrefix: boolean;
  /** Accept self-signed upstream certificates (typical for container UIs). */
  skipTlsVerify: boolean;
  /** Forward WebSocket upgrades (`Connection: Upgrade`). On by default. */
  allowUpgrade: boolean;
  /** Rewrite `Set-Cookie` paths so upstream cookies stay scoped to the asset's public path. */
  rewriteCookies: boolean;
  /** Rewrite root-relative `Location` headers when `stripPrefix` is on. */
  rewriteLocation: boolean;
}

export const DEFAULT_WEB_CONFIG: WebTargetConfig = {
  scheme: 'http',
  basePath: '/',
  stripPrefix: false,
  skipTlsVerify: true,
  allowUpgrade: true,
  rewriteCookies: true,
  rewriteLocation: true,
};

/** Query parameter that carries the short-lived handoff ticket. */
export const WEB_TICKET_PARAM = '__gwt';

/**
 * Cookie that carries an asset's access ticket. One cookie per asset: browsers send every
 * cookie whose Path matches, so a single shared name would produce ambiguous duplicates the
 * moment two assets are open in the same browser.
 */
export function webCookieName(slug: string): string {
  return `owlgate_web_${crypto.createHash('sha256').update(slug).digest('hex').slice(0, 10)}`;
}

/** Link-local / metadata ranges that must never be reachable through an asset. */
const BLOCKED_HOSTS = new Set([
  'metadata.google.internal',
  'metadata',
  'instance-data',
  '169.254.169.254',
  'fd00:ec2::254',
]);

export type WebConfigResult =
  | { ok: true; config: WebTargetConfig }
  | { ok: false; error: string };

function normalizeBasePath(raw: unknown): string | { error: string } {
  if (raw === undefined || raw === null || raw === '') return '/';
  if (typeof raw !== 'string') return { error: 'basePath must be a string' };
  let p = raw.trim();
  if (!p.startsWith('/')) p = `/${p}`;
  if (!p.endsWith('/')) p = `${p}/`;
  if (p.includes('..') || p.includes('//') || /[?#\s]/.test(p)) {
    return { error: 'Invalid basePath: use plain segments such as /chromium/' };
  }
  return p === '/' ? '/' : p;
}

function normalizeHost(raw: unknown): string | { error: string } {
  if (typeof raw !== 'string') return { error: 'Host is required' };
  const host = raw.trim();
  if (!host) return { error: 'Host is required' };
  // Reject anything that is clearly a URL: the create form supplies scheme and port
  // separately, and silently parsing a pasted URL would hide a mistake.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(host) || /[/?#@\s]/.test(host)) {
    return { error: 'Host must be a hostname or IP address, without scheme or path' };
  }
  if (host.length > 253) return { error: 'Host is too long' };
  return host;
}

function isBlockedHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (BLOCKED_HOSTS.has(h)) return true;
  // 169.254.0.0/16 (IPv4 link-local, covers cloud metadata endpoints).
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  // fe80::/10 IPv6 link-local.
  if (/^fe[89ab][0-9a-f]:/.test(h)) return true;
  return false;
}

/**
 * Validate a target config coming from a connection create/update request.
 *
 * `selfPort` is this OwlGate instance's own listening port; an asset pointing back at it is
 * rejected so a typo cannot turn into a proxy loop that pins a worker.
 */
export function normalizeWebConfig(raw: unknown, selfPort: number): WebConfigResult {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;

  const host = normalizeHost(input.host ?? input.upstreamHost);
  if (typeof host !== 'string') return { ok: false, error: host.error };
  if (isBlockedHost(host)) {
    return { ok: false, error: 'This host is not allowed as a web asset target' };
  }

  const schemeRaw = typeof input.scheme === 'string' ? input.scheme.trim().toLowerCase() : 'http';
  if (schemeRaw !== 'http' && schemeRaw !== 'https') {
    return { ok: false, error: 'scheme must be http or https' };
  }

  const basePath = normalizeBasePath(input.basePath);
  if (typeof basePath !== 'string') return { ok: false, error: basePath.error };

  const port = Number(input.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'Port must be between 1 and 65535' };
  }
  const loopbackHost = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  if (loopbackHost && port === selfPort) {
    return { ok: false, error: 'A web asset cannot target OwlGate itself' };
  }

  const bool = (value: unknown, fallback: boolean): boolean =>
    typeof value === 'boolean' ? value : fallback;

  return {
    ok: true,
    config: {
      scheme: schemeRaw,
      basePath,
      stripPrefix: bool(input.stripPrefix, DEFAULT_WEB_CONFIG.stripPrefix),
      skipTlsVerify: bool(input.skipTlsVerify, DEFAULT_WEB_CONFIG.skipTlsVerify),
      allowUpgrade: bool(input.allowUpgrade, DEFAULT_WEB_CONFIG.allowUpgrade),
      rewriteCookies: bool(input.rewriteCookies, DEFAULT_WEB_CONFIG.rewriteCookies),
      rewriteLocation: bool(input.rewriteLocation, DEFAULT_WEB_CONFIG.rewriteLocation),
    },
  };
}

/**
 * Read the stored config back out of `extra_config_json` (already validated on write).
 * Host and port live in their own columns, so they are supplied by the caller and merged in —
 * otherwise revalidation would reject every stored row for a missing host.
 */
export function readWebConfig(
  extraConfigJson: string | null | undefined,
  host: string,
  port: number,
  selfPort: number,
): WebTargetConfig {
  let parsed: Record<string, unknown> = {};
  if (extraConfigJson) {
    try {
      const value = JSON.parse(extraConfigJson) as unknown;
      if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value as Record<string, unknown>;
    } catch {
      parsed = {};
    }
  }
  const result = normalizeWebConfig({ ...parsed, host, port }, selfPort);
  if (!result.ok) return { ...DEFAULT_WEB_CONFIG };
  return result.config;
}

/**
 * Stable, readable public slug. Derived from the display name plus a slice of the connection
 * id, so it survives renames (the URL is stable) and cannot collide between assets.
 */
export function buildSlug(name: string, connectionId: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const suffix = connectionId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toLowerCase();
  return `${base || 'web'}-${suffix}`;
}

/** Public path (without origin) an asset is reachable at, e.g. `/r/nas-3f9a1c`. */
export function publicBasePath(basePathPrefix: string, slug: string): string {
  return `${basePathPrefix}/r/${slug}`;
}

/**
 * Map a request path (already stripped of the public base) to the upstream path.
 * `rest` starts with `/` or is empty; the query string is preserved by the caller.
 */
export function upstreamPath(config: WebTargetConfig, rest: string): string {
  const suffix = rest && rest !== '/' ? (rest.startsWith('/') ? rest : `/${rest}`) : '/';
  if (config.stripPrefix) return suffix;
  if (config.basePath === '/') return suffix;
  const base = config.basePath.replace(/\/$/, '');
  return suffix === '/' ? `${base}/` : `${base}${suffix}`;
}

/**
 * Rewrite a `Location` header so the browser stays under the asset's public path.
 * Only root-relative targets are touched, and only when the upstream cannot know the prefix
 * itself (`stripPrefix`). Absolute URLs and paths already carrying the prefix pass through.
 */
export function rewriteLocation(
  location: string,
  publicBase: string,
  config: WebTargetConfig,
): string {
  if (!config.rewriteLocation || !config.stripPrefix) return location;
  if (!location.startsWith('/') || location.startsWith('//')) return location;
  if (location === publicBase || location.startsWith(`${publicBase}/`)) return location;
  return location === '/' ? `${publicBase}/` : `${publicBase}${location}`;
}

/**
 * Rewrite the `Path` attribute of a `Set-Cookie` header so cookies set by the upstream stay
 * scoped to the asset prefix. Cookies without a Path default to the request directory, which
 * under `/r/<slug>/...` is already correct, so they are left alone.
 */
export function rewriteSetCookie(cookie: string, publicBase: string, config: WebTargetConfig): string {
  if (!config.rewriteCookies) return cookie;
  const scope = `${publicBase}/`;
  const pathMatch = /;\s*path\s*=\s*([^;]*)/i.exec(cookie);

  if (!pathMatch) {
    // No Path attribute: apply the asset scope explicitly so sibling assets never share it.
    return `${cookie}; Path=${scope}`;
  }

  const rawPath = pathMatch[1].trim();
  if (!rawPath) return `${cookie}; Path=${scope}`;
  if (rawPath === publicBase || rawPath.startsWith(scope)) return cookie;

  let next: string;
  if (rawPath === '/') {
    next = scope;
  } else if (config.stripPrefix && rawPath.startsWith('/')) {
    next = `${publicBase}${rawPath}`;
  } else {
    // The upstream already knows its own prefix (SUBFOLDER-style) — leave it as-is.
    return cookie;
  }
  return cookie.replace(pathMatch[0], `; Path=${next}`);
}

/** Hop-by-hop headers that must never be forwarded (RFC 9110 §7.6.1). */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** Request headers the proxy sets itself. */
const PROXY_OWNED = new Set(['host', 'content-length', 'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host']);

/**
 * Build the upstream request headers: drop hop-by-hop and proxy-owned headers, swap in the
 * upstream `Host`, append `X-Forwarded-*`, and remove OwlGate's own session cookies so they
 * never leak to a third-party service.
 */
export function outgoingRequestHeaders(
  incoming: Record<string, string | string[] | undefined>,
  opts: { host: string; port: number; clientIp?: string },
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(incoming)) {
    const lower = name.toLowerCase();
    if (value === undefined) continue;
    if (HOP_BY_HOP.has(lower) || PROXY_OWNED.has(lower)) continue;
    if (lower === 'cookie') continue;
    out[lower] = value;
  }

  out.host = opts.port === 80 || opts.port === 443 ? opts.host : `${opts.host}:${opts.port}`;

  const previous = typeof incoming['x-forwarded-for'] === 'string' ? incoming['x-forwarded-for'] : '';
  if (opts.clientIp) out['x-forwarded-for'] = previous ? `${previous}, ${opts.clientIp}` : opts.clientIp;
  if (incoming['x-forwarded-proto']) out['x-forwarded-proto'] = String(incoming['x-forwarded-proto']);
  const via = incoming['x-forwarded-host'] ?? incoming.host;
  if (via) out['x-forwarded-host'] = String(via);

  const cookie = filterCookies(incoming.cookie);
  if (cookie) out.cookie = cookie;
  return out;
}

/**
 * Headers for an upstream WebSocket handshake. Unlike the HTTP path this must KEEP
 * `Connection: Upgrade` and `Upgrade: websocket` — they are the handshake itself — so only
 * the proxy-owned headers (Host, our cookies, proxy-connection) are replaced.
 */
export function outgoingUpgradeHeaders(
  incoming: Record<string, string | string[] | undefined>,
  opts: { host: string; port: number; clientIp?: string },
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(incoming)) {
    const lower = name.toLowerCase();
    if (value === undefined) continue;
    if (lower === 'host' || lower === 'cookie' || lower === 'proxy-connection') continue;
    out[lower] = value;
  }

  out.host = opts.port === 80 || opts.port === 443 ? opts.host : `${opts.host}:${opts.port}`;

  const cookie = filterCookies(incoming.cookie);
  if (cookie) out.cookie = cookie;

  const previous = typeof incoming['x-forwarded-for'] === 'string' ? incoming['x-forwarded-for'] : '';
  if (opts.clientIp) out['x-forwarded-for'] = previous ? `${previous}, ${opts.clientIp}` : opts.clientIp;
  const via = incoming['x-forwarded-host'] ?? incoming.host;
  if (via) out['x-forwarded-host'] = String(via);
  return out;
}

/**
 * Strip OwlGate's own cookies from a Cookie header. Everything else belongs to the upstream
 * site and must survive (upstream sessions live in the same browser jar, on our origin).
 */
export function filterCookies(header: string | string[] | undefined): string {
  if (!header) return '';
  const raw = Array.isArray(header) ? header.join('; ') : header;
  return raw
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      const name = part.split('=')[0].trim();
      if (name === 'owlgate_token') return false;
      if (/^owlgate_web_/.test(name)) return false;
      return true;
    })
    .join('; ');
}

/**
 * Response headers to send back to the browser. `set-cookie` is rewritten per value, and the
 * upstream's own CSP is preserved (the proxy handler drops OwlGate's helmet policy first, or
 * a proxied SPA would fail every inline script).
 */
export function outgoingResponseHeaders(
  incoming: Record<string, string | string[] | undefined>,
  publicBase: string,
  config: WebTargetConfig,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(incoming)) {
    const lower = name.toLowerCase();
    if (value === undefined) continue;
    if (HOP_BY_HOP.has(lower)) continue;
    if (lower === 'content-length') continue;
    if (lower === 'location' && typeof value === 'string') {
      out.location = rewriteLocation(value, publicBase, config);
      continue;
    }
    if (lower === 'set-cookie') {
      const list = Array.isArray(value) ? value : [value];
      out['set-cookie'] = list.map((cookie) => rewriteSetCookie(cookie, publicBase, config));
      continue;
    }
    out[lower] = value;
  }
  return out;
}

/** Split a raw request URL into the path below the asset base and its query string. */
export function splitAssetPath(rawUrl: string, publicBase: string): { rest: string; search: string } | null {
  const qIndex = rawUrl.indexOf('?');
  const path = qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex);
  const search = qIndex === -1 ? '' : rawUrl.slice(qIndex);
  if (path === publicBase) return { rest: '/', search };
  if (!path.startsWith(`${publicBase}/`)) return null;
  return { rest: path.slice(publicBase.length), search };
}