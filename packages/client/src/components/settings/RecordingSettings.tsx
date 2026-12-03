import { useEffect, useState, type FormEvent } from 'react';
import { useSettings, invalidateSettings } from '../../hooks/useSettings';
import { showToast } from '../../hooks/useToast';
import { useT } from '../../i18n';

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function Toggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!value)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
        value ? 'bg-accent' : 'bg-surface-hover border border-border'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
          value ? 'translate-x-[18px]' : 'translate-x-0.5'
        }`}
      />
    </button>
  );
}

export function RecordingSettings() {
  const t = useT();
  const { settings, refresh } = useSettings();

  const [recordingEnabled, setRecordingEnabled] = useState(false);
  const [recordingRetention, setRecordingRetention] = useState('90');
  const [retentionDaysEnabled, setRetentionDaysEnabled] = useState(true);
  const [retentionSizeEnabled, setRetentionSizeEnabled] = useState(false);
  const [retentionMaxSizeGb, setRetentionMaxSizeGb] = useState('10');
  const [savingRecording, setSavingRecording] = useState(false);

  const [showPurgeConfirm, setShowPurgeConfirm] = useState(false);
  const [purging, setPurging] = useState(false);
  const [storageBytes, setStorageBytes] = useState<number | null>(null);

  useEffect(() => {
    setRecordingEnabled(settings['session.recording_enabled'] === 'true');
    setRecordingRetention(settings['session.recording_retention_days'] ?? '90');
    setRetentionDaysEnabled(settings['session.recording_retention_days_enabled'] !== 'false');
    setRetentionSizeEnabled(settings['session.recording_retention_size_enabled'] === 'true');
    setRetentionMaxSizeGb(settings['session.recording_retention_max_size_gb'] ?? '10');
  }, [settings]);

  useEffect(() => {
    fetch('/api/v1/sessions/storage', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { bytes: number } | null) => {
        if (d) setStorageBytes(d.bytes);
      })
      .catch(() => {});
  }, []);

  async function saveSettings(updates: Record<string, string>): Promise<{ ok: boolean; error?: string }> {
    const res = await fetch('/api/v1/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(updates),
    });
    if (res.ok) {
      await refresh();
      invalidateSettings();
      return { ok: true };
    }
    const d = (await res.json()) as { error?: string };
    return { ok: false, error: t(d.error || 'Failed to save.') };
  }

  async function handleRecordingSave(e: FormEvent) {
    e.preventDefault();
    setSavingRecording(true);
    try {
      const result = await saveSettings({
        'session.recording_enabled': String(recordingEnabled),
        'session.recording_retention_days': recordingRetention,
        'session.recording_retention_days_enabled': String(retentionDaysEnabled),
        'session.recording_retention_size_enabled': String(retentionSizeEnabled),
        'session.recording_retention_max_size_gb': retentionMaxSizeGb,
      });
      showToast(result.ok ? t('Saved.') : result.error!, result.ok ? 'success' : 'error');
    } catch {
      showToast(t('Network error.'), 'error');
    } finally {
      setSavingRecording(false);
    }
  }

  async function handlePurge() {
    setPurging(true);
    try {
      const res = await fetch('/api/v1/sessions', {
        method: 'DELETE',
        credentials: 'include',
      });
      const d = (await res.json()) as {
        ok?: boolean;
        deletedSessions?: number;
        deletedRecordings?: number;
        deletedFileSessions?: number;
        deletedQueryHistory?: number;
        error?: string;
      };
      if (res.ok) {
        const fileNote = (d.deletedFileSessions ?? 0) > 0 ? t(' and {count} file activity session(s)', { count: d.deletedFileSessions ?? 0 }) : '';
        const queryNote = (d.deletedQueryHistory ?? 0) > 0 ? t(' and {count} DB query history row(s)', { count: d.deletedQueryHistory ?? 0 }) : '';
        showToast(t('Deleted {sessions} sessions and {recordings} recordings{files}{queries}.', {
          sessions: d.deletedSessions ?? 0,
          recordings: d.deletedRecordings ?? 0,
          files: fileNote,
          queries: queryNote,
        }), 'success');
        setShowPurgeConfirm(false);
        setStorageBytes(0);
      } else {
        showToast(t(d.error || 'Failed to purge.'), 'error');
      }
    } catch {
      showToast(t('Network error.'), 'error');
    } finally {
      setPurging(false);
    }
  }

  return (
    <div className="space-y-6 max-w-lg">
      <form onSubmit={handleRecordingSave} className="space-y-4">
        <div className="flex items-center gap-3">
          <Toggle value={recordingEnabled} onChange={setRecordingEnabled} />
          <span className="text-sm text-text-secondary">{t('Session recording enabled')} <span className="text-xs text-text-secondary/60">{t('(SSH & RDP)')}</span></span>
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <Toggle value={retentionDaysEnabled} onChange={setRetentionDaysEnabled} />
            <span className="text-sm text-text-secondary">{t('Retention by age')}</span>
          </div>
          {retentionDaysEnabled && (
            <div className="ml-12">
              <label className="block text-sm font-medium text-text-secondary mb-1">{t('Recording retention (days)')}</label>
              <p className="text-xs text-text-secondary mb-1">{t('Recordings older than this will be automatically removed.')}</p>
              <input
                type="number"
                min="1"
                value={recordingRetention}
                onChange={(e) => setRecordingRetention(e.target.value)}
                className="w-40 px-3 py-2 bg-surface border border-border rounded text-text-primary focus:outline-none focus:ring-2 focus:ring-accent text-sm"
              />
            </div>
          )}
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <Toggle value={retentionSizeEnabled} onChange={setRetentionSizeEnabled} />
            <span className="text-sm text-text-secondary">{t('Retention by size')}</span>
          </div>
          {retentionSizeEnabled && (
            <div className="ml-12">
              <label className="block text-sm font-medium text-text-secondary mb-1">{t('Max recording storage (GB)')}</label>
              <p className="text-xs text-text-secondary mb-1">{t('When total storage exceeds this limit, the oldest recordings are removed first.')}</p>
              <input
                type="number"
                min="0.1"
                step="0.1"
                value={retentionMaxSizeGb}
                onChange={(e) => setRetentionMaxSizeGb(e.target.value)}
                className="w-40 px-3 py-2 bg-surface border border-border rounded text-text-primary focus:outline-none focus:ring-2 focus:ring-accent text-sm"
              />
            </div>
          )}
        </div>

        {retentionDaysEnabled && retentionSizeEnabled && (
          <p className="text-xs text-text-secondary bg-surface rounded px-3 py-2 border border-border">{t('Both retention policies are active, whichever limit is reached first will trigger cleanup (FIFO).')}</p>
        )}
        <button
          type="submit"
          disabled={savingRecording}
          className="px-4 py-2 bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50 text-sm font-medium"
        >
          {savingRecording ? t('Saving...') : t('Save')}
        </button>
      </form>

      {storageBytes !== null && (
        <div className="border border-border rounded-lg p-4 space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium text-text-primary">{t('Recording Storage')}</h3>
            <span className="text-xs font-mono text-text-secondary">{formatBytes(storageBytes)}</span>
          </div>
          <div className="w-full h-2 bg-surface rounded-full overflow-hidden">
            <div
              className="h-full rounded-full bg-accent transition-all"
              style={{ width: storageBytes > 0 ? `${Math.min(100, (storageBytes / (10 * 1024 ** 3)) * 100)}%` : '0%' }}
            />
          </div>
          <p className="text-xs text-text-secondary">{t('Space used by all recording files on disk.')}</p>
        </div>
      )}

      <div className="mt-8 border border-red-500/20 rounded-lg p-4 space-y-3">
        <h3 className="text-sm font-semibold text-red-400">{t('Danger Zone')}</h3>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-text-primary">{t('Delete all recordings')}</p>
            <p className="text-xs text-text-secondary mt-0.5">{t('Permanently deletes all recording files and their session records from disk.')}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              setShowPurgeConfirm(true);
            }}
            className="shrink-0 px-3 py-1.5 border border-red-500/40 rounded text-sm text-red-400 hover:bg-red-500/10 font-medium"
          >{t('Delete History')}</button>
        </div>
      </div>

      {showPurgeConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowPurgeConfirm(false);
          }}
        >
          <div className="bg-surface-alt border border-border rounded-lg shadow-xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-semibold text-text-primary">{t('Delete all recordings?')}</h3>
            <p className="text-sm text-text-secondary">{t('This will permanently delete all recording files and their session records from disk. This action cannot be undone.')}</p>
            <div className="flex gap-2 pt-1">
              <button
                onClick={handlePurge}
                disabled={purging}
                className="flex-1 py-2 px-4 bg-red-500 text-white rounded hover:bg-red-600 disabled:opacity-50 font-medium text-sm"
              >
                {purging ? t('Deleting…') : t('Yes, delete everything')}
              </button>
              <button
                onClick={() => setShowPurgeConfirm(false)}
                className="px-4 py-2 border border-border rounded text-text-secondary hover:bg-surface-hover text-sm"
              >{t('Cancel')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
