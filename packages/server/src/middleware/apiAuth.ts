/**
 * Scope checks for personal access tokens.
 *
 * Authentication itself lives in middleware/auth.ts (it also accepts `ogp_…` tokens); this
 * module only answers "may this token use this scope". Session callers have no `req.api`, so
 * they pass through and the handler's normal RBAC checks apply.
 */
import type { NextFunction, Request, Response } from 'express';
import { queryOne } from '../db/helpers.js';
import { tokenHasScope, type ApiScope, type ApiTokenRow } from '../services/apiTokens.js';

export function needScope(...scopes: ApiScope[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.api) {
      next();
      return;
    }
    const row = queryOne<ApiTokenRow>('SELECT * FROM api_tokens WHERE id = ?', [req.api.tokenId]);
    if (!row) {
      res.status(401).json({ error: 'API token revoked' });
      return;
    }
    for (const scope of scopes) {
      if (tokenHasScope(row, scope)) {
        next();
        return;
      }
    }
    res.status(403).json({ error: `Missing scope: ${scopes.join(' or ')}`, code: 'insufficient_scope' });
  };
}

/** Token management is admin-only unless the token itself carries the `admin` scope. */
export function apiAdminOnly(req: Request, res: Response, next: NextFunction): void {
  if (req.api) {
    const row = queryOne<ApiTokenRow>('SELECT * FROM api_tokens WHERE id = ?', [req.api.tokenId]);
    if (row && tokenHasScope(row, 'admin')) {
      next();
      return;
    }
    res.status(403).json({ error: 'Missing scope: admin', code: 'insufficient_scope' });
    return;
  }
  if (req.user?.role === 'admin') {
    next();
    return;
  }
  res.status(403).json({ error: 'Admin access required' });
}
