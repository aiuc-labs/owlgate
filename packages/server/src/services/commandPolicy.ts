/**
 * Command policy for `POST /api/v1/ssh/exec`.
 *
 * The deny list is on by default (`api.ssh.denylist_enabled` setting) and targets commands
 * that destroy the host or wipe data regardless of intent. It is a guard rail, not a sandbox:
 * callers with an SSH token can still run anything the remote account can — scope that
 * permission accordingly.
 */
import { getSetting } from './settings.js';

const MAX_COMMAND_LENGTH = 8192;

interface DenyRule {
  pattern: RegExp;
  reason: string;
}

const DENY_RULES: DenyRule[] = [
  { pattern: /(^|[;&|]\s*)(sudo\s+)?rm\s+(-[A-Za-z]*[rR][A-Za-z]*[fF]|-[A-Za-z]*[fF][A-Za-z]*[rR])[^\n]*\s(\/|\/\*|~|\$HOME)(\s|;|&|\||$)/, reason: 'recursive delete of / or $HOME' },
  { pattern: /(^|[;&|]\s*)(sudo\s+)?mkfs(\.[A-Za-z0-9]+)?\s/, reason: 'filesystem format' },
  { pattern: /\bdd\b[^\n]*\bof=\/dev\/(sd|nvme|vd|xvd|hd|mmcblk)/, reason: 'raw write to a block device' },
  { pattern: /(^|[;&|]\s*)(sudo\s+)?(shutdown|reboot|halt|poweroff)(?!\s+--help\b)(\s|$)/, reason: 'host shutdown/reboot' },
  { pattern: /(^|[;&|]\s*)(sudo\s+)?init\s+[06](\s|$)/, reason: 'host shutdown/reboot' },
  { pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;/, reason: 'fork bomb' },
  { pattern: /(^|[;&|]\s*)(sudo\s+)?chmod\s+(-R\s+)?0?777\s+\/(\s|$)/, reason: 'world-writable root' },
  { pattern: /(^|[;&|]\s*)(sudo\s+)?(>|truncate\s+-s\s*0)\s*\/(etc|boot)\//, reason: 'truncating system files' },
  { pattern: /(^|[;&|]\s*)(sudo\s+)?mv\s+\/(\s|$)/, reason: 'moving the root filesystem' },
  { pattern: /\b(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(ba)?sh\b/, reason: 'piping a remote script into a shell' },
];

export interface CommandPolicyResult {
  ok: boolean;
  reason?: string;
}

export function denylistEnabled(): boolean {
  return getSetting('api.ssh.denylist_enabled') !== 'false';
}

export function checkCommand(command: string): CommandPolicyResult {
  if (typeof command !== 'string' || !command.trim()) return { ok: false, reason: 'command is required' };
  if (command.length > MAX_COMMAND_LENGTH) return { ok: false, reason: `command exceeds ${MAX_COMMAND_LENGTH} characters` };
  if (!denylistEnabled()) return { ok: true };
  const squash = command.replace(/\\\r?\n/g, ' ').replace(/\s+/g, ' ');
  for (const rule of DENY_RULES) {
    if (rule.pattern.test(squash)) return { ok: false, reason: `blocked by command policy: ${rule.reason}` };
  }
  return { ok: true };
}
