import { useCallback, useEffect, useState } from 'react';
import { useT } from '../../i18n';
import { useAuth } from '../../hooks/useAuth';
import { useSettings, invalidateSettings } from '../../hooks/useSettings';
import { BASE_PATH } from '../../lib/basePath';
import { showToast } from '../../hooks/useToast';

interface TokenDto {
  id: string;
  name: string;
  scopes: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

const SCOPE_HINTS: Record<string, string> = {
  'assets:read': 'Read connections and folders',
  'assets:write': 'Create / edit / delete connections and folders',
  'ssh:exec': 'Run one-off commands over SSH',
  'ssh:session': 'Open persistent SSH sessions and run commands on them',
  'audit:read': 'Read the audit log',
  admin: 'Full access (implies every scope)',
};

export function ApiTokensSettings() {
  const t = useT();
  const { user } = useAuth();
  const { settings } = useSettings();
  const canManageSettings = user?.role === 'admin' || (user?.permissions ?? []).includes('settings.manage');
  const mcpEnabled = settings['mcp.enabled'] !== 'false';
  const execEnabled = settings['mcp.ssh.exec_enabled'] === 'true';
  const [savingSetting, setSavingSetting] = useState<string | null>(null);

  async function saveSetting(key: string, value: string) {
    setSavingSetting(key);
    try {
      const res = await fetch('/api/v1/settings', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [key]: value }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      invalidateSettings();
      showToast(t('Saved.'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('Failed to save'), 'error');
    } finally {
      setSavingSetting(null);
    }
  }

  function ToggleRow({ label, hint, checked, onChange, disabled }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
    return (
      <label className={`flex items-start justify-between gap-4 ${disabled ? 'opacity-50' : ''}`}>
        <span>
          <span className="block text-sm text-text-primary">{label}</span>
          <span className="block text-xs text-text-secondary">{hint}</span>
        </span>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange(!checked)}
          className={`mt-1 relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${checked ? 'bg-accent' : 'bg-surface-hover border border-border'}`}
          aria-pressed={checked}
        >
          <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${checked ? 'translate-x-4.5' : 'translate-x-0.5'}`} />
        </button>
      </label>
    );
  }
  const [items, setItems] = useState<TokenDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['assets:read']);
  const [days, setDays] = useState('');
  const [creating, setCreating] = useState(false);
  const [createdToken, setCreatedToken] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/v1/api-tokens', { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as { items: TokenDto[] };
      setItems(data.items);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function create() {
    if (!name.trim()) return;
    setCreating(true);
    try {
      const res = await fetch('/api/v1/api-tokens', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          scopes,
          ...(days.trim() ? { expiresInDays: Number(days) } : {}),
        }),
      });
      const data = await res.json().catch(() => ({})) as { token?: string; error?: string };
      if (!res.ok || !data.token) throw new Error(data.error || `HTTP ${res.status}`);
      setCreatedToken(data.token);
      setName('');
      setDays('');
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('Failed to save'), 'error');
    } finally {
      setCreating(false);
    }
  }

  async function revoke(id: string, tokenName: string) {
    if (!confirm(t('Revoke token "{name}"? Clients using it will stop working.', { name: tokenName }))) return;
    const res = await fetch(`/api/v1/api-tokens/${id}`, { method: 'DELETE', credentials: 'include' });
    if (!res.ok && res.status !== 204) {
      showToast(`HTTP ${res.status}`, 'error');
      return;
    }
    await load();
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h2 className="text-base font-semibold text-text-primary">{t('API Access')}</h2>
        <p className="text-sm text-text-secondary mt-1">
          {t('Create personal access tokens for scripts and integrations. Tokens act as your account, limited to the scopes you pick.')}{' '}
          <a href={`${BASE_PATH}/api/docs`} target="_blank" rel="noreferrer" className="text-accent hover:underline">{t('Open API documentation')} ↗</a>
        </p>
      </div>

      {canManageSettings && (
        <div className="border border-border rounded-lg p-4 space-y-3 bg-surface-alt">
          <p className="text-xs font-medium text-text-secondary">{t('MCP server')}</p>
          <ToggleRow
            label={t('Enable MCP endpoint')}
            hint={`${t('Endpoint')}: ${window.location.origin}${BASE_PATH}/mcp`}
            checked={mcpEnabled}
            disabled={savingSetting !== null}
            onChange={(v) => void saveSetting('mcp.enabled', v ? 'true' : 'false')}
          />
          <ToggleRow
            label={t('Allow SSH execution over MCP')}
            hint={t('Off by default: MCP clients can manage assets but cannot run commands until you enable this.')}
            checked={execEnabled}
            disabled={savingSetting !== null || !mcpEnabled}
            onChange={(v) => void saveSetting('mcp.ssh.exec_enabled', v ? 'true' : 'false')}
          />
        </div>
      )}

      <div className="border border-border rounded-lg p-4 space-y-2 bg-surface-alt">
        <p className="text-xs font-medium text-text-secondary">{t('MCP endpoint')}</p>
        <code className="block text-xs break-all bg-surface border border-border rounded px-2 py-1.5 text-text-primary">
          {`${window.location.origin}${BASE_PATH}/mcp`}
        </code>
        <p className="text-xs text-text-secondary">
          {t('Any MCP client can connect with one of the tokens above: Authorization: Bearer ogp_… (SSH tools stay off until mcp.ssh.exec_enabled is true).')}
        </p>
      </div>

      <div className="border border-border rounded-lg p-4 space-y-3 bg-surface-alt">
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_10rem] gap-3">
          <div>
            <label className="block text-xs font-medium text-text-secondary mb-1">{t('Token name')}</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('e.g. monitoring')}
              className="w-full px-2.5 py-1.5 bg-surface border border-border rounded text-sm text-text-primary"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-text-secondary mb-1">{t('Expires (days)')}</label>
            <input
              value={days}
              onChange={(e) => setDays(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder={t('never')}
              className="w-full px-2.5 py-1.5 bg-surface border border-border rounded text-sm text-text-primary"
            />
          </div>
        </div>

        <div>
          <p className="text-xs font-medium text-text-secondary mb-1">{t('Scopes')}</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {Object.keys(SCOPE_HINTS).map((scope) => (
              <label key={scope} className="flex items-start gap-2 text-xs text-text-secondary">
                <input
                  type="checkbox"
                  className="mt-0.5 accent-accent"
                  checked={scopes.includes(scope)}
                  onChange={(e) => setScopes((prev) => (e.target.checked ? [...prev, scope] : prev.filter((s) => s !== scope)))}
                />
                <span><code className="text-text-primary">{scope}</code> — {t(SCOPE_HINTS[scope])}</span>
              </label>
            ))}
          </div>
        </div>

        <button
          onClick={() => void create()}
          disabled={creating || !name.trim() || scopes.length === 0}
          className="px-3 py-1.5 bg-accent text-white rounded text-sm font-medium disabled:opacity-50"
        >
          {creating ? t('Creating...') : t('Create token')}
        </button>

        {createdToken && (
          <div className="border border-yellow-500/40 bg-yellow-500/10 rounded p-3 space-y-2">
            <p className="text-xs text-text-secondary">{t('Copy this token now — it will not be shown again.')}</p>
            <div className="flex items-center gap-2">
              <code className="flex-1 text-xs break-all bg-surface border border-border rounded px-2 py-1.5 text-text-primary">{createdToken}</code>
              <button
                onClick={() => { void navigator.clipboard.writeText(createdToken); showToast(t('Copied'), 'success'); }}
                className="px-2 py-1.5 border border-border rounded text-xs text-text-primary"
              >{t('Copy')}</button>
              <button
                onClick={() => setCreatedToken(null)}
                className="px-2 py-1.5 border border-border rounded text-xs text-text-primary"
              >{t('Done')}</button>
            </div>
          </div>
        )}
      </div>

      <div className="border border-border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-surface-alt text-text-secondary text-xs">
            <tr>
              <th className="text-left px-3 py-2 font-medium">{t('Name')}</th>
              <th className="text-left px-3 py-2 font-medium">{t('Scopes')}</th>
              <th className="text-left px-3 py-2 font-medium">{t('Expires')}</th>
              <th className="text-left px-3 py-2 font-medium">{t('Last used')}</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr><td colSpan={5} className="px-3 py-4 text-text-secondary">{t('Loading...')}</td></tr>
            )}
            {!loading && error && (
              <tr><td colSpan={5} className="px-3 py-4 text-red-400">{error}</td></tr>
            )}
            {!loading && !error && items.length === 0 && (
              <tr><td colSpan={5} className="px-3 py-4 text-text-secondary">{t('No tokens yet.')}</td></tr>
            )}
            {items.map((tok) => (
              <tr key={tok.id} className="border-t border-border">
                <td className="px-3 py-2 text-text-primary">{tok.name}</td>
                <td className="px-3 py-2 text-text-secondary text-xs">{tok.scopes.join(', ')}</td>
                <td className="px-3 py-2 text-text-secondary text-xs">{tok.expiresAt ? new Date(tok.expiresAt).toLocaleDateString() : t('never')}</td>
                <td className="px-3 py-2 text-text-secondary text-xs">{tok.lastUsedAt ? new Date(tok.lastUsedAt).toLocaleString() : t('never')}</td>
                <td className="px-3 py-2 text-right">
                  <button
                    onClick={() => void revoke(tok.id, tok.name)}
                    className="text-xs text-red-400 hover:underline"
                  >{t('Revoke')}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
