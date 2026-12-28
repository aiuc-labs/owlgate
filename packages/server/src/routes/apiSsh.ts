import { Router, type Request, type Response } from 'express';
import { authRequired } from '../middleware/auth.js';
import { needScope } from '../middleware/apiAuth.js';
import { logAudit } from '../services/audit.js';
import { resolveClientIp } from '../services/ip.js';
import { checkCommand } from '../services/commandPolicy.js';
import {
  boundMaxBytes,
  boundTimeoutSec,
  closeSession,
  connectTarget,
  createSession,
  execOnConnection,
  getSession,
  listSessions,
  resolveTarget,
  sessionCount,
  touchSession,
  type SshExecInput,
  type TargetError,
} from '../services/apiSsh.js';

const router = Router();
router.use(authRequired);

function isTargetError(value: unknown): value is TargetError {
  return typeof value === 'object' && value !== null && 'error' in value && 'status' in value;
}

function auditExec(req: Request, target: { name: string; host: string; port: number; connectionId?: string }, command: string, result: { exitCode: number | null; timedOut: boolean; truncated: boolean; durationMs: number }) {
  logAudit({
    userId: req.user!.userId,
    eventType: 'api.ssh.exec',
    target: `${target.host}:${target.port}`,
    details: {
      via: req.api ? 'token' : 'session',
      tokenId: req.api?.tokenId ?? null,
      connectionId: target.connectionId ?? null,
      command: command.length > 300 ? `${command.slice(0, 300)}…` : command,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      truncated: result.truncated,
      durationMs: result.durationMs,
    },
    ipAddress: resolveClientIp(req),
  });
}

/**
 * POST /api/v1/ssh/exec
 * One-shot command. Runs over a fresh connection that is closed when the command finishes.
 */
router.post('/exec', needScope('ssh:exec'), async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as SshExecInput;
  const policy = checkCommand(body.command);
  if (!policy.ok) {
    res.status(400).json({ error: policy.reason, code: 'command_blocked' });
    return;
  }

  const target = resolveTarget(req.user!.userId, req.user!.role, body);
  if (isTargetError(target)) {
    res.status(target.status).json({ error: target.error });
    return;
  }

  const started = Date.now();
  try {
    const { client, fingerprint } = await connectTarget(target);
    try {
      const result = await execOnConnection(client, body.command, {
        workdir: body.workdir,
        timeoutSec: body.timeoutSec,
        maxBytes: body.maxBytes,
      });
      auditExec(req, target, body.command, result);
      res.json({
        ...result,
        connectionId: target.connectionId ?? null,
        host: target.host,
        port: target.port,
        username: target.username,
        hostFingerprint: fingerprint,
        limits: { timeoutSec: boundTimeoutSec(body.timeoutSec), maxBytes: boundMaxBytes(body.maxBytes) },
      });
    } finally {
      try { client.end(); } catch { /* ignore */ }
    }
  } catch (err) {
    logAudit({
      userId: req.user!.userId,
      eventType: 'api.ssh.exec_failed',
      target: `${target.host}:${target.port}`,
      details: { connectionId: target.connectionId ?? null, error: (err as Error).message, durationMs: Date.now() - started },
      ipAddress: resolveClientIp(req),
    });
    res.status(502).json({ error: (err as Error).message });
  }
});

/**
 * POST /api/v1/ssh/sessions
 * Opens a persistent SSH connection. Subsequent execs reuse it (one channel per command).
 */
router.post('/sessions', needScope('ssh:session'), async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as SshExecInput;
  const target = resolveTarget(req.user!.userId, req.user!.role, body);
  if (isTargetError(target)) {
    res.status(target.status).json({ error: target.error });
    return;
  }
  try {
    const connectResult = await connectTarget(target);
    const info = createSession(req.user!.userId, req.api?.tokenId, target, connectResult);
    logAudit({
      userId: req.user!.userId,
      eventType: 'api.ssh.session_opened',
      target: `${target.host}:${target.port}`,
      details: { sessionId: info.id, connectionId: target.connectionId ?? null, via: req.api ? 'token' : 'session' },
      ipAddress: resolveClientIp(req),
    });
    res.status(201).json(info);
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

/** GET /api/v1/ssh/sessions — the caller's open sessions. */
router.get('/sessions', needScope('ssh:session'), (req: Request, res: Response) => {
  res.json({ items: listSessions(req.user!.userId), totalSessions: sessionCount() });
});

/**
 * POST /api/v1/ssh/sessions/:id/exec
 * body: { command, workdir?, timeoutSec?, maxBytes? } — reuses the session's connection.
 */
router.post('/sessions/:id/exec', needScope('ssh:session'), async (req: Request, res: Response) => {
  const session = getSession(req.user!.userId, req.params.id as string);
  if (!session) {
    res.status(404).json({ error: 'Session not found or expired' });
    return;
  }
  if (session.busy) {
    res.status(409).json({ error: 'Session is busy with another command' });
    return;
  }
  const body = (req.body ?? {}) as { command?: string; workdir?: string; timeoutSec?: number; maxBytes?: number };
  const policy = checkCommand(body.command ?? '');
  if (!policy.ok) {
    res.status(400).json({ error: policy.reason, code: 'command_blocked' });
    return;
  }

  session.busy = true;
  touchSession(session);
  try {
    const result = await execOnConnection(session.client, body.command!, {
      workdir: body.workdir,
      timeoutSec: body.timeoutSec,
      maxBytes: body.maxBytes,
    });
    auditExec(req, { name: session.info.name, host: session.info.host, port: session.info.port }, body.command!, result);
    res.json({
      ...result,
      sessionId: session.info.id,
      hostFingerprint: session.info.hostFingerprint,
      limits: { timeoutSec: boundTimeoutSec(body.timeoutSec), maxBytes: boundMaxBytes(body.maxBytes) },
    });
  } catch (err) {
    res.status(502).json({ error: (err as Error).message, sessionId: session.info.id });
  } finally {
    session.busy = false;
    touchSession(session);
  }
});

/** DELETE /api/v1/ssh/sessions/:id */
router.delete('/sessions/:id', needScope('ssh:session'), (req: Request, res: Response) => {
  const id = req.params.id as string;
  const session = getSession(req.user!.userId, id);
  if (!session) {
    res.status(404).json({ error: 'Session not found or expired' });
    return;
  }
  const meta = session.info;
  closeSession(id);
  logAudit({
    userId: req.user!.userId,
    eventType: 'api.ssh.session_closed',
    target: `${meta.host}:${meta.port}`,
    details: { sessionId: id, via: req.api ? 'token' : 'session' },
    ipAddress: resolveClientIp(req),
  });
  res.status(204).end();
});

export default router;
