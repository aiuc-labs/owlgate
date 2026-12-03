import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import fs from 'fs';
import { config } from '../config.js';

let secret: string;

export function initJwt(): void {
  if (config.jwtSecret) {
    secret = config.jwtSecret;
    return;
  }

  // Load or generate JWT secret
  fs.mkdirSync(config.dataDir, { recursive: true });
  if (fs.existsSync(config.jwtSecretPath)) {
    secret = fs.readFileSync(config.jwtSecretPath, 'utf-8').trim();
  } else {
    secret = crypto.randomBytes(64).toString('hex');
    fs.writeFileSync(config.jwtSecretPath, secret, { mode: 0o600 });
  }
}

export interface JwtPayload {
  userId: string;
  username: string;
  role: string;
  type?: string;
}

export function signToken(payload: JwtPayload, maxMinutes?: number): string {
  let expiresInSeconds = 90 * 24 * 60 * 60; // default 90d
  if (maxMinutes && maxMinutes > 0) {
    expiresInSeconds = maxMinutes * 60;
  } else {
    const timeout = config.sessionTimeout;
    const match = timeout.match(/^(\d+)(h|m|s|d)?$/);
    if (match) {
      const num = parseInt(match[1], 10);
      const unit = match[2] || 's';
      const multipliers: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
      expiresInSeconds = num * (multipliers[unit] || 1);
    }
  }
  // jwtid makes every token unique. Without it, two logins of the same user within the same
  // second produced byte-identical tokens and login_sessions.token_hash (UNIQUE) rejected the
  // second one with a 500, after createLoginSession had already revoked the first session.
  return jwt.sign(payload, secret, { expiresIn: expiresInSeconds, jwtid: crypto.randomUUID() });
}

export function verifyToken(token: string): JwtPayload {
  const payload = jwt.verify(token, secret) as JwtPayload;
  // Session tokens from signToken() never carry a `type` claim — only special-purpose
  // tokens (e.g. the pre-2FA `mfa` token from signMfaToken) do. Reject any of those here:
  // they have no row in login_sessions, which authRequired's fail-open on 'not_found'
  // would otherwise accept as a fully authenticated session, skipping the second factor.
  if (payload.type) {
    throw new Error('Invalid token type');
  }
  return payload;
}

export function signMfaToken(userId: string): string {
  return jwt.sign({ userId, type: 'mfa' }, secret, { expiresIn: 300 }); // 5 minutes
}

export function verifyMfaToken(token: string): { userId: string; type: string } {
  const payload = jwt.verify(token, secret) as { userId: string; type: string };
  if (payload.type !== 'mfa') throw new Error('Invalid MFA token type');
  return payload;
}

export interface WebTicketPayload {
  userId: string;
  connectionId: string;
  /** sha256 of the login token that authorized the ticket — revalidated on every request. */
  sessionHash: string;
  type: 'web';
}

/**
 * Ticket for opening a web asset. Two lifetimes share one shape:
 * - the handoff ticket (seconds) that travels in `?__gwt=`, minted by POST /api/v1/web/ticket;
 * - the cookie ticket (hours) the proxy sets at `/r/<slug>/`, so subresource and WebSocket
 *   requests authenticate without a header (a browser navigation cannot carry a Bearer).
 */
export function signWebTicket(payload: Omit<WebTicketPayload, 'type'>, ttlSeconds: number): string {
  return jwt.sign({ ...payload, type: 'web' }, secret, { expiresIn: Math.max(1, Math.floor(ttlSeconds)) });
}

export function verifyWebTicket(token: string): WebTicketPayload {
  const payload = jwt.verify(token, secret) as WebTicketPayload & { type?: string };
  if (payload.type !== 'web') throw new Error('Invalid web ticket');
  if (!payload.userId || !payload.connectionId || !payload.sessionHash) {
    throw new Error('Incomplete web ticket');
  }
  return payload;
}
