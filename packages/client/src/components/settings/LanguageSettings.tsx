import { useEffect, useState } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { showToast } from '../../hooks/useToast';
import {
  DEFAULT_LANG_OPTIONS,
  SUPPORTED_LANGS,
  setDefaultLang as applyDefaultLang,
  setLang as applyLang,
  useI18n,
  useT,
  type DefaultLang,
  type Lang,
} from '../../i18n';

const SELECT_CLASS =
  'px-3 py-2 bg-surface border border-border rounded text-text-primary focus:outline-none focus:ring-2 focus:ring-accent text-sm';

/**
 * Language card: per-browser interface language plus the site-wide default
 * (stored server-side as `app.default_language`, admin only).
 */
export function LanguageSettings() {
  const t = useT();
  const { lang, defaultLang } = useI18n();
  const { user } = useAuth();
  const canManage = (user?.permissions ?? []).includes('settings.manage');
  const [serverDefault, setServerDefault] = useState<DefaultLang>(defaultLang);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!canManage) return;
    fetch('/api/v1/settings', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { settings?: Record<string, string> } | null) => {
        const value = data?.settings?.['app.default_language'];
        if (value === 'auto' || value === 'en' || value === 'zh-CN') setServerDefault(value);
      })
      .catch(() => {});
  }, [canManage]);

  async function handleDefaultChange(next: DefaultLang) {
    setSaving(true);
    try {
      const res = await fetch('/api/v1/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ 'app.default_language': next }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setServerDefault(next);
      applyDefaultLang(next);
      showToast(t('Default language saved.'), 'success');
    } catch {
      showToast(t('Failed to save default language.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-sm font-medium text-text-primary">{t('Language')}</h3>
        <p className="text-xs text-text-muted mt-1">
          {t('Pick the language used by this browser and the site-wide default.')}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="text-xs text-text-secondary" htmlFor="language-interface">
          {t('Interface language')}
        </label>
        <select
          id="language-interface"
          value={lang}
          onChange={(e) => applyLang(e.target.value as Lang)}
          className={SELECT_CLASS}
        >
          {SUPPORTED_LANGS.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        <p className="text-xs text-text-muted">
          {t('Applies to this browser only and overrides the company default.')}
        </p>
      </div>

      {canManage && (
        <div className="flex flex-col gap-1.5">
          <label className="text-xs text-text-secondary" htmlFor="language-default">
            {t('Default language')}
          </label>
          <select
            id="language-default"
            value={serverDefault}
            disabled={saving}
            onChange={(e) => void handleDefaultChange(e.target.value as DefaultLang)}
            className={SELECT_CLASS}
          >
            {DEFAULT_LANG_OPTIONS.map((item) => (
              <option key={item.value} value={item.value}>
                {t(item.labelKey)}
              </option>
            ))}
          </select>
          <p className="text-xs text-text-muted">
            {t('Used for users who have not picked a language in this browser yet.')}
          </p>
        </div>
      )}
    </div>
  );
}