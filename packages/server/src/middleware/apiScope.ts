/**
 * Scope gate for the legacy UI routes.
 *
 * A personal access token is narrower than its owner: it was minted with explicit scopes, so it
 * must not reach endpoints the web UI uses just because the owner is an admin. The new public
 * namespaces (/assets, /ssh, /api-tokens) enforce their own scopes; everything under the old
 * `/api/v1` surface is mapped here, with `admin` as the default for anything not listed.
 */
import type { NextFunction, Request, Response } from 'express';
import { authRequired } from './auth.js';
import { needScope } from './apiAuth.js';
import type { ApiScope } from '../services/apiTokens.js';

/** Paths that manage themselves (they already apply needScope per route). */
const SELF_GUARDED = ['/assets', '/ssh', '/api-tokens'];

export function legacyScopeRequired(method: string, path: string): ApiScope | null {
  const p = path.split('?')[0];
  if (SELF_GUARDED.some((prefix) => p === prefix || p.startsWith(`${prefix}/`))) return null;

  const readOnly = method === 'GET' || method === 'HEAD';
  if (p === '/version' || p.startsWith('/auth')) return null;
  if (p === '/connections' || p.startsWith('/connections/')) return readOnly ? 'assets:read' : 'assets:write';
  if (p === '/credentials' || p.startsWith('/credentials/')) return readOnly ? 'assets:read' : 'assets:write';
  if (p === '/audit' || p.startsWith('/audit/')) return readOnly ? 'audit:read' : 'admin';
  return 'admin';
}

export function legacyApiScopeGuard(req: Request, res: Response, next: NextFunction): void {
  // Public surface: login/status/providers must stay reachable without a token, and /version
  // is already readable unauthenticated.
  const publicPath = req.path;
  if (publicPath.startsWith('/auth') || publicPath === '/version') {
    next();
    return;
  }
  authRequired(req, res, () => {
    if (!req.api) {
      next();
      return;
    }
    const required = legacyScopeRequired(req.method, req.path);
    if (!required) {
      next();
      return;
    }
    needScope(required)(req, res, next);
  });
}
