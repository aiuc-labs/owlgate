import { Router, type Request, type Response } from 'express';
import { authRequired, userCan } from '../middleware/auth.js';
import { queryOne } from '../db/helpers.js';
import { connectionAccessWhere } from '../services/permissions.js';
import { signWebTicket } from '../services/jwt.js';
import { config } from '../config.js';
import { WEB_TICKET_PARAM, publicBasePath } from '../services/webTargets.js';
import { assetSlug } from '../ws/webProxy.js';

const router = Router();
router.use(authRequired);

/** Handoff ticket lifetime (seconds). The proxy immediately swaps it for a scoped cookie. */
const HANDOFF_TTL_SECONDS = 120;

/**
 * Mint a one-shot ticket that opens a web asset in a new tab.
 *
 * The browser navigation that follows cannot carry an Authorization header, so the ticket
 * travels in the URL once, is validated by the proxy, and is then replaced by a path-scoped
 * HttpOnly cookie (see ws/webProxy.ts). Access is checked here against the connection's
 * current shares, and again on every proxied request.
 */
router.post('/ticket', (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const role = req.user!.role;

  if (!userCan(req, 'protocols.web')) {
    res.status(403).json({ error: 'Web protocol not permitted' });
    return;
  }

  const connectionId = typeof req.body?.connectionId === 'string' ? req.body.connectionId : '';
  if (!connectionId) {
    res.status(400).json({ error: 'connectionId is required' });
    return;
  }

  const sessionHash = req.user!.tokenHash;
  if (!sessionHash) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const access = connectionAccessWhere('connections', userId, role);
  const asset = queryOne<{ id: string; name: string; extra_config_json: string | null }>(
    `SELECT connections.id, connections.name, connections.extra_config_json
     FROM connections
     WHERE connections.id = ? AND connections.protocol = 'web' AND ${access.where}`,
    [connectionId, ...access.params],
  );
  if (!asset) {
    res.status(404).json({ error: 'Web asset not found' });
    return;
  }

  const slug = assetSlug(asset);
  const ticket = signWebTicket({ userId, connectionId: asset.id, sessionHash }, HANDOFF_TTL_SECONDS);
  const url = `${publicBasePath(config.basePathPrefix, slug)}/?${WEB_TICKET_PARAM}=${encodeURIComponent(ticket)}`;

  res.setHeader('cache-control', 'no-store');
  res.json({ url, expiresIn: HANDOFF_TTL_SECONDS });
});

export default router;