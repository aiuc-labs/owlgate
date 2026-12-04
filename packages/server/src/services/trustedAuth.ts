import crypto from 'crypto';
import fs from 'fs';
import bcrypt from 'bcryptjs';
import { v4 as uuid } from 'uuid';
import { config } from '../config.js';
import { execute, queryOne } from '../db/helpers.js';
import type { JwtPayload } from './jwt.js';

/**
 * Trusted-proxy authentication (`owlgate-trusted-auth@1`).
 *
 * OwlGate is embedded behind a same-host reverse proxy (Roost) that has already authenticated
 * the user. Two variants are accepted, both bound to loopback peers only:
 *
 * 1. Plain (default): `X-Roost-User: <OWLGATE_TRUSTED_USER>` — the proxy injects the configured
 *    local account name. Used by the portable bundle that Roost starts on 127.0.0.1.
 * 2. Signed (optional, `OWLGATE_TRUSTED_SECRET_FILE`): `X-Roost-Trusted: 1` plus
 *    `X-Roost-User: base64url(username)`, `X-Roost-Role`, `X-Roost-Timestamp` and
 *    `X-Roost-Signature: v1=<hex hmac-sha256>` over the canonical string below.
 *
 * The signature string (`\n` separated) is:
 *
 *     v1
 *     <timestamp>
 *     <METHOD>
 *     <path_with_query>
 *     <user_b64>
 *     <role>
 *
 * Fail-closed: a request that carries any trusted header but does not verify returns 401 — it
 * never falls back to the JWT/cookie path, so a downgrade attack cannot succeed. Requests with
 * no trusted header at all keep the existing JWT behaviour, which keeps the normal login mode
 * untouched when OWLGATE_TRUSTED_AUTH is off (the default).
 */

const TRUSTED_SESSION_PREFIX = 'owlgate:trusted:';
const CLOCK_SKEW_SECONDS = 60;

export interface TrustedRequestLike {
  socket?: { remoteAddress?: string };
  headers: Record<string, string | string[] | undefined>;
  method?: string;
  url?: string;
  originalUrl?: string;
}

export interface TrustedIdentity extends JwtPayload {
  tokenHash: string;
}

export type TrustedLookup =
  | { kind: 'identity'; identity: TrustedIdentity }
  | { kind: 'absent' }
  | { kind: 'rejected'; reason: 'not_loopback' | 'user_mismatch' | 'bad_signature' | 'identity_conflict'; error: string };

/** True for the IPv4/IPv6 loopback addresses Node reports for a local peer. */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const addr = address.trim().toLowerCase();
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/** Loopback bind targets — used at startup to warn when trusted auth is exposed beyond localhost. */
export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false;
  const h = host.trim().toLowerCase();
  return h === 'localhost' || h === '::1' || h === '::ffff:127.0.0.1' || h.startsWith('127.');
}

/**
 * Stable pseudo session hash for trusted identities, so features that expect
 * `req.user.tokenHash` (WebSocket tickets, ws registry keying) keep working. No row exists in
 * login_sessions, so `isSessionRevoked` treats it as a pre-login_sessions token and lets it pass.
 */
export function trustedSessionHash(userId: string): string {
  return crypto.createHash('sha256').update(`${TRUSTED_SESSION_PREFIX}${userId}`).digest('hex');
}

let trustedSecret: Buffer | null = null;

/**
 * Read the optional HMAC key (0600 file, 32+ random bytes). Absence disables the signed variant
 * but not the plain header variant, which is what the portable bundle uses.
 */
export function loadTrustedSecret(): Buffer | null {
  if (!config.trustedSecretFile) {
    trustedSecret = null;
    return null;
  }
  try {
    const key = fs.readFileSync(config.trustedSecretFile);
    if (key.length < 32) {
      console.error('[OwlGate] trusted auth: secret file is shorter than 32 bytes; ignoring it');
      trustedSecret = null;
      return null;
    }
    trustedSecret = key;
    return key;
  } catch (err) {
    console.error('[OwlGate] trusted auth: cannot read secret file:', err instanceof Error ? err.message : err);
    trustedSecret = null;
    return null;
  }
}

interface TrustedUserRow {
  id: string;
  username: string;
  role: string;
  auth_provider: string;
}

function findTrustedUser(username: string): TrustedUserRow | undefined {
  return queryOne<TrustedUserRow>(
    'SELECT id, username, role, auth_provider FROM users WHERE username = ?',
    [username],
  );
}

function identityFromRow(row: TrustedUserRow): TrustedIdentity {
  return {
    userId: row.id,
    username: row.username,
    role: row.role,
    tokenHash: trustedSessionHash(row.id),
  };
}

/**
 * Create the local account the trusted header maps to, if it is missing. The password is random
 * and never logged; password login for this account is disabled by its `auth_provider`.
 */
export function ensureTrustedUser(): void {
  if (!config.trustedAuthEnabled) return;
  const username = config.trustedUser;
  if (!username) {
    console.error('[OwlGate] trusted auth: OWLGATE_TRUSTED_USER is empty; trusted login stays disabled');
    return;
  }

  const existing = findTrustedUser(username);
  if (existing) {
    if (existing.auth_provider !== 'trusted' && existing.auth_provider !== 'roost') {
      console.error(
        `[OwlGate] trusted auth: local account "${username}" (auth_provider=${existing.auth_provider}) exists; refusing to take it over`,
      );
      return;
    }
    if (existing.role !== 'admin') {
      execute("UPDATE users SET role = 'admin', updated_at = datetime('now') WHERE id = ?", [existing.id]);
      console.warn(`[OwlGate] trusted auth: promoted "${username}" to admin`);
    }
    return;
  }

  const passwordHash = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 12);
  execute(
    `INSERT INTO users (id, username, password_hash, display_name, role, auth_provider)
     VALUES (?, ?, ?, ?, 'admin', 'trusted')`,
    [uuid(), username, passwordHash, username],
  );
  console.log(`[OwlGate] trusted auth: provisioned admin account "${username}"`);
}

/** Startup hook: load the optional key and make sure the mapped account exists. */
export function initTrustedAuth(): void {
  if (!config.trustedAuthEnabled) return;
  loadTrustedSecret();
  ensureTrustedUser();
  console.log(
    `[OwlGate] trusted auth enabled for "${config.trustedUser}" (signed variant: ${trustedSecret ? 'on' : 'off'})`,
  );
}

function headerValue(req: TrustedRequestLike, name: string): string | undefined {
  const raw = req.headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' ? value : undefined;
}

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function rejected(reason: 'not_loopback' | 'user_mismatch' | 'bad_signature' | 'identity_conflict', error: string): TrustedLookup {
  return { kind: 'rejected', reason, error };
}

/** Constant-time HMAC check of the signed header variant. */
export function verifyTrustedSignature(input: {
  method: string;
  pathWithQuery: string;
  userB64: string;
  role: string;
  timestamp: string;
  signature: string;
  secret: Buffer;
}): boolean {
  const canonical = ['v1', input.timestamp, input.method.toUpperCase(), input.pathWithQuery, input.userB64, input.role].join('\n');
  const expected = crypto.createHmac('sha256', input.secret).update(canonical).digest('hex');
  const given = input.signature.replace(/^v1=/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(given, 'hex'));
}

/**
 * Resolve the trusted identity for a request.
 *
 * - `absent`   — no trusted header at all: caller must use the existing JWT logic.
 * - `identity` — verified loopback request for the configured account.
 * - `rejected` — trusted header present but invalid: caller must answer 401 (fail closed).
 */
export function resolveTrustedIdentity(req: TrustedRequestLike): TrustedLookup {
  if (!config.trustedAuthEnabled) return { kind: 'absent' };

  const signedHeader = headerValue(req, 'x-roost-trusted');
  const userHeader = headerValue(req, 'x-roost-user');

  if (signedHeader !== undefined) {
    if (signedHeader.trim() !== '1') return rejected('bad_signature', 'Invalid trusted auth header');
    if (!isLoopbackAddress(req.socket?.remoteAddress)) {
      return rejected('not_loopback', 'Trusted auth is only accepted from loopback');
    }
    if (!trustedSecret) return rejected('bad_signature', 'Trusted auth signature required');

    const timestamp = headerValue(req, 'x-roost-timestamp') ?? '';
    // The canonical string carries the role exactly as sent (admin|member); the mapping to a
    // local role happens after verification and the DB row stays authoritative.
    const signedRole = (headerValue(req, 'x-roost-role') ?? 'admin').trim().toLowerCase();
    const signature = headerValue(req, 'x-roost-signature') ?? '';
    if (!userHeader || !signature) return rejected('bad_signature', 'Invalid trusted auth headers');
    if (!['admin', 'member'].includes(signedRole)) return rejected('bad_signature', 'Invalid trusted auth role');

    const ts = Number.parseInt(timestamp, 10);
    if (!Number.isInteger(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > CLOCK_SKEW_SECONDS) {
      return rejected('bad_signature', 'Trusted auth timestamp outside the allowed window');
    }

    const pathWithQuery = req.originalUrl || req.url || '/';
    if (!verifyTrustedSignature({
      method: req.method ?? 'GET',
      pathWithQuery,
      userB64: userHeader,
      role: signedRole,
      timestamp,
      signature,
      secret: trustedSecret,
    })) {
      return rejected('bad_signature', 'Invalid trusted auth signature');
    }

    let username: string;
    try {
      username = Buffer.from(userHeader, 'base64url').toString('utf8');
    } catch {
      return rejected('bad_signature', 'Invalid trusted user encoding');
    }
    if (!username || username.includes('\0')) return rejected('bad_signature', 'Invalid trusted user encoding');

    const row = findTrustedUser(username);
    if (!row) return rejected('user_mismatch', 'Unknown trusted user');
    if (row.auth_provider !== 'trusted' && row.auth_provider !== 'roost') {
      return rejected('identity_conflict', 'Trusted identity conflicts with a local account');
    }
    // The local role is authoritative: a forged/leaked role header must not grant more.
    return { kind: 'identity', identity: identityFromRow(row) };
  }

  if (userHeader !== undefined) {
    if (!isLoopbackAddress(req.socket?.remoteAddress)) {
      return rejected('not_loopback', 'Trusted auth is only accepted from loopback');
    }
    if (!config.trustedUser || !safeEqual(userHeader.trim(), config.trustedUser)) {
      return rejected('user_mismatch', 'Invalid trusted user');
    }
    const row = findTrustedUser(config.trustedUser);
    if (!row) return rejected('user_mismatch', 'Unknown trusted user');
    if (row.auth_provider !== 'trusted' && row.auth_provider !== 'roost') {
      return rejected('identity_conflict', 'Trusted identity conflicts with a local account');
    }
    return { kind: 'identity', identity: identityFromRow(row) };
  }

  return { kind: 'absent' };
}
