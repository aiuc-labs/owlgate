import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import type { Request, Response, NextFunction } from 'express';
import { verifyToken, type JwtPayload } from '../services/jwt.js';
import { checkAndTouchSession, revokeSessionByHash } from '../services/loginSession.js';
import { roleHasPermission, type PermissionKey } from '../services/permissions.js';
import { queryOne } from '../db/helpers.js';
import { config } from '../config.js';
import { resolveTrustedIdentity } from '../services/trustedAuth.js';
import { findApiTokenBySecret, isTokenExpired, touchApiToken, type ApiScope } from '../services/apiTokens.js';
import { allowApiRequest } from '../services/apiRateLimit.js';

declare global {
  namespace Express {
    interface Request {
      user?: JwtPayload & { tokenHash?: string };
      /** Set when the request authenticated with a personal access token. */
      api?: { tokenId: string; tokenName: string; scopes: ApiScope[]; userId: string };
    }
  }
}

export function authRequired(req: Request, res: Response, next: NextFunction): void {
  // Embedded mode: the local reverse proxy has already authenticated the user. A trusted header
  // that does not verify is answered with 401 here and never falls back to JWT (fail closed).
  if (config.trustedAuthEnabled) {
    const trusted = resolveTrustedIdentity(req);
    if (trusted.kind === 'identity') {
      req.user = trusted.identity;
      next();
      return;
    }
    if (trusted.kind === 'rejected') {
      res.status(401).json({ error: trusted.error });
      return;
    }
  }

  const header = req.headers.authorization;
  const bearerToken = header?.startsWith('Bearer ') ? header.slice(7) : null;

  // Personal access tokens (`ogp_…`) are not JWTs: resolve them against api_tokens instead.
  if (bearerToken?.startsWith('ogp_')) {
    const row = findApiTokenBySecret(bearerToken);
    if (!row) {
      res.status(401).json({ error: 'Invalid API token' });
      return;
    }
    if (isTokenExpired(row)) {
      res.status(401).json({ error: 'API token expired' });
      return;
    }
    if (!allowApiRequest(`token:${row.id}`)) {
      res.status(429).json({ error: 'Too many requests' });
      return;
    }
    const owner = queryOne<{ username: string; role: string }>('SELECT username, role FROM users WHERE id = ?', [row.user_id]);
    if (!owner) {
      res.status(401).json({ error: 'Token owner no longer exists' });
      return;
    }
    touchApiToken(row);
    req.user = {
      userId: row.user_id,
      username: owner.username,
      role: owner.role,
      tokenHash: crypto.createHash('sha256').update(bearerToken).digest('hex'),
    };
    req.api = {
      tokenId: row.id,
      tokenName: row.name,
      scopes: row.scopes.split(',').filter(Boolean) as ApiScope[],
      userId: row.user_id,
    };
    next();
    return;
  }

  const cookieToken = req.cookies?.['owlgate_token'] as string | undefined;
  const token = bearerToken ?? cookieToken ?? null;

  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    const payload = verifyToken(token);
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    // A JWT outlives its user. Its session row can't be relied on to say so: it is gone
    // once the user is deleted (FK cascade), and a missing row is 'not_found', which the
    // pre-login_sessions compat path below lets through. A token for a user that no
    // longer exists is never legitimate, so reject it independently of the session row.
    if (!queryOne('SELECT 1 FROM users WHERE id = ?', [payload.userId])) {
      res.status(401).json({ error: 'User no longer exists' });
      return;
    }

    const isHeartbeat = req.query['heartbeat'] === '1';
    const sessionStatus = checkAndTouchSession(tokenHash, isHeartbeat);
    if (sessionStatus === 'revoked') {
      res.status(401).json({ error: 'Session has been revoked' });
      return;
    }
    if (sessionStatus === 'idle_expired') {
      res.status(401).json({ error: 'Session expired due to inactivity' });
      return;
    }

    req.user = { ...payload, tokenHash };
    next();
  } catch (err) {
    // If the JWT is merely expired (not tampered), auto-revoke its DB session so it
    // no longer appears as "active" on the profile page.
    if (err instanceof jwt.TokenExpiredError) {
      try {
        const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
        revokeSessionByHash(tokenHash);
      } catch {
        // Best-effort cleanup; do not block the 401 response.
      }
    }
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function adminRequired(req: Request, res: Response, next: NextFunction): void {
  authRequired(req, res, () => {
    if (req.user?.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    next();
  });
}

/**
 * Middleware factory: require that the authenticated user's role includes
 * the given permission key(s). Accepts a single key or an array (any match → pass).
 */
export function requirePermission(...perms: PermissionKey[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    authRequired(req, res, () => {
      const role = req.user?.role;
      if (!role) { res.status(403).json({ error: 'Forbidden' }); return; }
      const has = perms.some(p => roleHasPermission(role, p));
      if (!has) {
        res.status(403).json({ error: 'Insufficient permissions' });
        return;
      }
      next();
    });
  };
}

/**
 * Inline permission check — useful inside handlers where middleware isn't enough.
 * Returns true if the user's role has the permission.
 */
export function userCan(req: Request, perm: PermissionKey): boolean {
  return !!req.user && roleHasPermission(req.user.role, perm);
}
