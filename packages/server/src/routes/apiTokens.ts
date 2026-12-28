import { Router, type Request, type Response } from 'express';
import { authRequired } from '../middleware/auth.js';
import { needScope } from '../middleware/apiAuth.js';
import { logAudit } from '../services/audit.js';
import {
  API_SCOPES,
  createApiToken,
  listApiTokens,
  parseScopes,
  revokeApiToken,
  sanitizeScopes,
  type ApiScope,
} from '../services/apiTokens.js';
import { resolveClientIp } from '../services/ip.js';

const router = Router();
router.use(authRequired);
// Minting tokens is a privilege escalation path: require the admin scope on PAT callers.
router.use(needScope('admin'));

function toDto(row: ReturnType<typeof listApiTokens>[number]) {
  return {
    id: row.id,
    name: row.name,
    scopes: parseScopes(row.scopes),
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
  };
}

/** GET /api/v1/api-tokens — the caller's own tokens (never the secret). */
router.get('/', (req: Request, res: Response) => {
  res.json({ items: listApiTokens(req.user!.userId).map(toDto), availableScopes: API_SCOPES });
});

/**
 * POST /api/v1/api-tokens
 * body: { name, scopes?: string[], expiresInDays?: number }
 * The plaintext token is returned exactly once.
 */
router.post('/', (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const role = req.user!.role;
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name) {
    res.status(400).json({ error: 'name is required' });
    return;
  }
  if (name.length > 64) {
    res.status(400).json({ error: 'name is too long (max 64 characters)' });
    return;
  }

  let scopes: ApiScope[] = sanitizeScopes(req.body?.scopes);
  if (scopes.length === 0) scopes = ['assets:read'];
  // Only admins may mint an admin-scoped token (and a token cannot escalate beyond its owner).
  if (scopes.includes('admin') && role !== 'admin') {
    res.status(403).json({ error: 'Only administrators can create admin-scoped tokens' });
    return;
  }

  const rawDays = Number(req.body?.expiresInDays);
  let expiresAt: string | null = null;
  if (Number.isFinite(rawDays) && rawDays > 0) {
    const days = Math.min(Math.max(Math.floor(rawDays), 1), 365);
    expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
  }

  const { token, row } = createApiToken(userId, name, scopes, expiresAt);
  logAudit({
    userId,
    eventType: 'api.token.created',
    target: name,
    details: { tokenId: row.id, scopes },
    ipAddress: resolveClientIp(req),
  });
  res.status(201).json({ ...toDto(row), token });
});

/** DELETE /api/v1/api-tokens/:id */
router.delete('/:id', (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const id = req.params.id as string;
  const ok = revokeApiToken(userId, id);
  if (!ok) {
    res.status(404).json({ error: 'Token not found' });
    return;
  }
  logAudit({
    userId,
    eventType: 'api.token.revoked',
    target: id,
    ipAddress: resolveClientIp(req),
  });
  res.status(204).end();
});

export default router;
