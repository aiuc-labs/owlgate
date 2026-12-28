/**
 * Personal access tokens for the external REST API.
 *
 * A token is a random `ogp_`-prefixed secret shown exactly once; only its SHA-256 hash is
 * stored. Scopes are a comma-separated subset of API_SCOPES, `admin` implies all of them.
 */
import crypto from 'crypto';
import { execute, queryAll, queryOne } from '../db/helpers.js';

export const API_SCOPES = ['assets:read', 'assets:write', 'ssh:exec', 'ssh:session', 'audit:read', 'admin'] as const;
export type ApiScope = typeof API_SCOPES[number];

export interface ApiTokenRow {
  id: string;
  user_id: string;
  name: string;
  token_hash: string;
  scopes: string;
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

export const TOKEN_PREFIX = 'ogp_';

export function hashApiToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function parseScopes(raw: string): ApiScope[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is ApiScope => (API_SCOPES as readonly string[]).includes(s));
}

export function sanitizeScopes(input: unknown): ApiScope[] {
  if (!Array.isArray(input)) return [];
  const wanted = new Set(input.map(String));
  return API_SCOPES.filter((s) => wanted.has(s));
}

export function tokenHasScope(row: ApiTokenRow, scope: ApiScope): boolean {
  const scopes = parseScopes(row.scopes);
  return scopes.includes('admin') || scopes.includes(scope);
}

export interface CreatedApiToken {
  token: string;
  row: ApiTokenRow;
}

export function createApiToken(
  userId: string,
  name: string,
  scopes: ApiScope[],
  expiresAt: string | null,
): CreatedApiToken {
  const id = crypto.randomUUID();
  const secret = `${TOKEN_PREFIX}${crypto.randomBytes(24).toString('hex')}`;
  const row: ApiTokenRow = {
    id,
    user_id: userId,
    name,
    token_hash: hashApiToken(secret),
    scopes: scopes.join(','),
    expires_at: expiresAt,
    last_used_at: null,
    created_at: new Date().toISOString(),
  };
  execute(
    `INSERT INTO api_tokens (id, user_id, name, token_hash, scopes, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
    [id, userId, name, row.token_hash, row.scopes, expiresAt],
  );
  return { token: secret, row };
}

export function listApiTokens(userId: string): ApiTokenRow[] {
  return queryAll<ApiTokenRow>(
    'SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC',
    [userId],
  );
}

export function findApiTokenById(userId: string, id: string): ApiTokenRow | undefined {
  return queryOne<ApiTokenRow>('SELECT * FROM api_tokens WHERE id = ? AND user_id = ?', [id, userId]);
}

export function revokeApiToken(userId: string, id: string): boolean {
  const row = findApiTokenById(userId, id);
  if (!row) return false;
  execute('DELETE FROM api_tokens WHERE id = ?', [id]);
  return true;
}

export function findApiTokenBySecret(secret: string): ApiTokenRow | undefined {
  if (!secret.startsWith(TOKEN_PREFIX)) return undefined;
  return queryOne<ApiTokenRow>('SELECT * FROM api_tokens WHERE token_hash = ?', [hashApiToken(secret)]);
}

export function isTokenExpired(row: ApiTokenRow): boolean {
  if (!row.expires_at) return false;
  const ts = Date.parse(row.expires_at.replace(' ', 'T'));
  return Number.isFinite(ts) ? ts <= Date.now() : false;
}

/** Cheap write-behind: last_used_at is only refreshed once a minute per token. */
export function touchApiToken(row: ApiTokenRow): void {
  const last = row.last_used_at ? Date.parse(row.last_used_at.replace(' ', 'T')) : 0;
  if (Number.isFinite(last) && Date.now() - last < 60_000) return;
  execute("UPDATE api_tokens SET last_used_at = datetime('now') WHERE id = ?", [row.id]);
}
