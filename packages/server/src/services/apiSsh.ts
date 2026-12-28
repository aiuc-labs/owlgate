/**
 * SSH execution for the external API: one-shot commands and short-lived persistent sessions.
 *
 * Sessions keep a single ssh2 client per session and open one channel per command, so several
 * commands reuse the same TCP connection without a PTY. They live in memory only (secrets are
 * never persisted), expire after an idle period and are dropped on process exit.
 */
import crypto from 'crypto';
import { Client as SshClient } from 'ssh2';
import { execute, queryOne } from '../db/helpers.js';
import { decrypt } from './encryption.js';
import { applyCredential } from './credentials.js';
import { connectionAccessWhere } from './permissions.js';
import { friendlyKeyError, prepareKey } from './sshKeys.js';

const DEFAULT_TIMEOUT_SEC = 30;
const MAX_TIMEOUT_SEC = 300;
const DEFAULT_MAX_BYTES = 1_048_576; // 1 MiB
const MAX_MAX_BYTES = 8 * 1024 * 1024;
const SESSION_IDLE_MS = 15 * 60 * 1000;
const MAX_SESSIONS_TOTAL = 100;
const MAX_SESSIONS_PER_USER = 10;

/** Hosts that must never be reached through the API (cloud metadata endpoints). */
const BLOCKED_HOSTS = new Set(['metadata.google.internal', 'metadata', 'instance-data', '169.254.169.254', 'fd00:ec2::254']);

export interface SshExecInput {
  connectionId?: string;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  hostFingerprint?: string;
  command: string;
  workdir?: string;
  timeoutSec?: number;
  maxBytes?: number;
}

interface ConnectionRow {
  id: string;
  host: string;
  port: number;
  username: string | null;
  encrypted_password: string | null;
  private_key: string | null;
  encrypted_passphrase: string | null;
  host_fingerprint: string | null;
  credential_id: string | null;
  name: string;
}

export interface ResolvedTarget {
  connectionId?: string;
  name: string;
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string | Buffer;
  passphrase?: string;
  hostFingerprint?: string | null;
}

export interface TargetError {
  error: string;
  status: number;
}

function decodeStored(cipher: string | null): string | undefined {
  if (!cipher) return undefined;
  try {
    return decrypt(cipher);
  } catch {
    return undefined;
  }
}

function isBlockedHost(host: string): boolean {
  return BLOCKED_HOSTS.has(host.trim().toLowerCase());
}

/**
 * Turn the request into connection parameters. A connectionId borrows host/port/credentials
 * from that asset (the caller must be able to access it); explicit host/credentials are used
 * as overrides, so an existing asset can be executed against with a different account.
 */
export function resolveTarget(userId: string, role: string, input: SshExecInput): ResolvedTarget | TargetError {
  if (input.connectionId) {
    const access = connectionAccessWhere('connections', userId, role);
    const row = queryOne<ConnectionRow>(
      `SELECT id, host, port, username, encrypted_password, private_key, encrypted_passphrase,
              host_fingerprint, credential_id, name
       FROM connections
       WHERE id = ? AND ${access.where} AND protocol = 'ssh'`,
      [input.connectionId, ...access.params],
    );
    if (!row) return { error: 'SSH asset not found', status: 404 };
    const withCreds = applyCredential(row as ConnectionRow & { credential_id: string | null }, userId);
    if (isBlockedHost(row.host)) return { error: 'Target host is not allowed', status: 400 };

    let privateKey: string | Buffer | undefined;
    let passphrase: string | undefined;
    const inlineKey = input.privateKey?.trim();
    if (inlineKey) {
      const prepared = prepareKey(inlineKey, input.passphrase);
      if ('error' in prepared) return { error: prepared.error, status: 400 };
      privateKey = prepared.key.privateKey;
      passphrase = prepared.key.passphrase;
    } else {
      const storedKey = decodeStored((withCreds as ConnectionRow).private_key);
      if (storedKey) {
        const prepared = prepareKey(storedKey, decodeStored((withCreds as ConnectionRow).encrypted_passphrase));
        if ('error' in prepared) return { error: prepared.error, status: 400 };
        privateKey = prepared.key.privateKey;
        passphrase = prepared.key.passphrase;
      }
    }

    const password = input.password ?? decodeStored((withCreds as ConnectionRow).encrypted_password);
    if (!password && !privateKey) return { error: 'No credentials: pass password/privateKey or store them on the asset', status: 400 };

    return {
      connectionId: row.id,
      name: row.name,
      host: row.host,
      port: Number(input.port) || row.port || 22,
      username: input.username?.trim() || row.username || 'root',
      password,
      privateKey,
      passphrase,
      hostFingerprint: input.hostFingerprint?.trim() || row.host_fingerprint,
    };
  }

  // Ad-hoc target
  const host = input.host?.trim();
  if (!host) return { error: 'connectionId or host is required', status: 400 };
  if (isBlockedHost(host)) return { error: 'Target host is not allowed', status: 400 };

  let privateKey: string | Buffer | undefined;
  let passphrase: string | undefined;
  if (input.privateKey?.trim()) {
    const prepared = prepareKey(input.privateKey.trim(), input.passphrase);
    if ('error' in prepared) return { error: prepared.error, status: 400 };
    privateKey = prepared.key.privateKey;
    passphrase = prepared.key.passphrase;
  }
  if (!input.password && !privateKey) {
    return { error: 'password or privateKey is required for an ad-hoc target', status: 400 };
  }
  return {
    name: `${input.username || 'root'}@${host}`,
    host,
    port: Number(input.port) || 22,
    username: input.username?.trim() || 'root',
    password: input.password,
    privateKey,
    passphrase,
    hostFingerprint: input.hostFingerprint?.trim() || null,
  };
}

export interface ConnectResult {
  client: SshClient;
  fingerprint: string;
}

export function connectTarget(target: ResolvedTarget, allowUnknownHost = true): Promise<ConnectResult> {
  return new Promise((resolve, reject) => {
    const ssh = new SshClient();
    let fingerprint = '';
    let mismatch: { expected: string; actual: string } | null = null;

    ssh.on('ready', () => resolve({ client: ssh, fingerprint }));
    ssh.on('error', (err: Error) => {
      if (mismatch) {
        reject(new Error(`Host key changed (expected ${mismatch.expected.slice(0, 16)}…, got ${mismatch.actual.slice(0, 16)}…)`));
        return;
      }
      const keyErr = err.message.match(/^Cannot parse privateKey: (.*)$/);
      reject(new Error(keyErr ? friendlyKeyError(keyErr[1]) : err.message));
    });

    try {
      ssh.connect({
        host: target.host,
        port: target.port,
        username: target.username,
        ...(target.privateKey ? { privateKey: target.privateKey, passphrase: target.passphrase } : { password: target.password }),
        readyTimeout: 15000,
        keepaliveInterval: 15000,
        hostVerifier: (key: Buffer) => {
          fingerprint = crypto.createHash('sha256').update(key).digest('hex');
          if (target.hostFingerprint) {
            if (target.hostFingerprint === fingerprint) return true;
            mismatch = { expected: target.hostFingerprint, actual: fingerprint };
            return false;
          }
          if (!allowUnknownHost) {
            mismatch = { expected: '(none stored)', actual: fingerprint };
            return false;
          }
          if (target.connectionId) {
            execute('UPDATE connections SET host_fingerprint = ? WHERE id = ? AND (host_fingerprint IS NULL OR host_fingerprint = \'\')', [fingerprint, target.connectionId]);
          }
          return true;
        },
      });
    } catch (err) {
      const msg = (err as Error).message;
      const keyErr = msg.match(/^Cannot parse privateKey: (.*)$/);
      reject(new Error(keyErr ? friendlyKeyError(keyErr[1]) : msg));
    }
  });
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
  truncated: boolean;
  timedOut: boolean;
}

export function boundTimeoutSec(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_SEC;
  return Math.min(Math.max(Math.floor(n), 1), MAX_TIMEOUT_SEC);
}

export function boundMaxBytes(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_BYTES;
  return Math.min(Math.max(Math.floor(n), 1024), MAX_MAX_BYTES);
}

/** Run one command on an established connection (new channel, no PTY). */
export function execOnConnection(
  client: SshClient,
  command: string,
  opts: { workdir?: string; timeoutSec?: number; maxBytes?: number },
): Promise<ExecResult> {
  const timeoutMs = boundTimeoutSec(opts.timeoutSec) * 1000;
  const maxBytes = boundMaxBytes(opts.maxBytes);
  const full = opts.workdir ? `cd ${shellQuote(opts.workdir)} && ${command}` : command;
  const started = Date.now();

  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (result: ExecResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ...result, durationMs: Date.now() - started });
    };

    const timer = setTimeout(() => {
      finish({ stdout: '', stderr: '', exitCode: null, signal: null, durationMs: 0, truncated: false, timedOut: true });
      try { stream.destroy(); } catch { /* ignore */ }
    }, timeoutMs);

    let stream: import('ssh2').ClientChannel;
    client.exec(full, { pty: false }, (err, channel) => {
      if (err) {
        done = true;
        clearTimeout(timer);
        reject(err);
        return;
      }
      stream = channel;
      const out: Buffer[] = [];
      const errOut: Buffer[] = [];
      let outLen = 0;
      let errLen = 0;
      let truncated = false;

      const push = (arr: Buffer[], chunk: Buffer, len: number) => {
        const room = maxBytes - len;
        if (room <= 0) { truncated = true; return len; }
        if (chunk.length > room) { arr.push(chunk.subarray(0, room)); truncated = true; return maxBytes; }
        arr.push(chunk);
        return len + chunk.length;
      };

      channel.on('data', (chunk: Buffer) => { outLen = push(out, chunk, outLen); });
      channel.stderr.on('data', (chunk: Buffer) => { errLen = push(errOut, chunk, errLen); });
      channel.on('close', (code: number | null, signal: string | null) => {
        finish({
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(errOut).toString('utf8'),
          exitCode: typeof code === 'number' ? code : null,
          signal: signal ?? null,
          durationMs: 0,
          truncated,
          timedOut: false,
        });
      });
      channel.on('error', (e: Error) => {
        done = true;
        clearTimeout(timer);
        reject(e);
      });
    });
  });
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

// ── persistent sessions ───────────────────────────────────────────────────────

export interface ApiSessionInfo {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  hostFingerprint: string;
  createdAt: string;
  lastUsedAt: string;
  idleTimeoutSec: number;
}

interface ApiSession {
  info: ApiSessionInfo;
  userId: string;
  tokenId?: string;
  client: SshClient;
  idleTimer: ReturnType<typeof setTimeout>;
  busy: boolean;
}

const sessions = new Map<string, ApiSession>();

function touchSession(session: ApiSession): void {
  session.info.lastUsedAt = new Date().toISOString();
  clearTimeout(session.idleTimer);
  session.idleTimer = setTimeout(() => closeSession(session.info.id, 'idle'), SESSION_IDLE_MS);
  session.idleTimer.unref?.();
}

export function createSession(userId: string, tokenId: string | undefined, target: ResolvedTarget, connectResult: ConnectResult): ApiSessionInfo {
  const mine = [...sessions.values()].filter((s) => s.userId === userId);
  if (mine.length >= MAX_SESSIONS_PER_USER) throw new Error(`Session limit reached (${MAX_SESSIONS_PER_USER} per user)`);
  if (sessions.size >= MAX_SESSIONS_TOTAL) throw new Error('Server session limit reached');

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const session: ApiSession = {
    info: {
      id,
      name: target.name,
      host: target.host,
      port: target.port,
      username: target.username,
      hostFingerprint: connectResult.fingerprint,
      createdAt: now,
      lastUsedAt: now,
      idleTimeoutSec: SESSION_IDLE_MS / 1000,
    },
    userId,
    tokenId,
    client: connectResult.client,
    idleTimer: setTimeout(() => closeSession(id, 'idle'), SESSION_IDLE_MS),
    busy: false,
  };
  session.idleTimer.unref?.();
  connectResult.client.on('close', () => {
    const current = sessions.get(id);
    if (current) {
      clearTimeout(current.idleTimer);
      sessions.delete(id);
    }
  });
  sessions.set(id, session);
  return session.info;
}

export function listSessions(userId: string): ApiSessionInfo[] {
  return [...sessions.values()].filter((s) => s.userId === userId).map((s) => s.info);
}

export function getSession(userId: string, id: string): ApiSession | undefined {
  const session = sessions.get(id);
  if (!session || session.userId !== userId) return undefined;
  return session;
}

export function closeSession(id: string, reason: 'closed' | 'idle' = 'closed'): boolean {
  const session = sessions.get(id);
  if (!session) return false;
  clearTimeout(session.idleTimer);
  sessions.delete(id);
  try { session.client.end(); } catch { /* ignore */ }
  void reason;
  return true;
}

export function sessionCount(): number {
  return sessions.size;
}

export function closeAllSessions(): void {
  for (const id of [...sessions.keys()]) closeSession(id);
}

export { touchSession };
export type { ApiSession };
