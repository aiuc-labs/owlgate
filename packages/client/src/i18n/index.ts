/**
 * Zero-dependency i18n runtime (English-as-key).
 *
 * Why English-as-key: the source strings are the message ids, so there is no
 * English resource file to maintain and any string that has not been translated
 * yet simply renders in English — important because this is a fork of an
 * upstream project: new upstream UI text must never show a raw key.
 *
 * Usage
 *   component:            const t = useT();        t('Save')
 *   disambiguation:       t('General#nav')         // same English text, other context
 *   outside React:        import { t } from '../i18n';  t('Network error.')
 *   interpolation:        t('Delete "{name}"?', { name })
 *
 * Switching languages re-renders subscribers in place: components must never be
 * remounted on language change (that would drop live SSH/RDP sessions), so no
 * `key={lang}` anywhere.
 *
 * Resolution order: explicit user choice (localStorage) → server default when an
 * administrator pinned one (`app.default_language` != auto) → browser language →
 * English.
 */
import { useSyncExternalStore } from 'react';
import { zhCN } from './locales/zh-CN';

export type Lang = 'en' | 'zh-CN';
/** `auto` keeps the browser language in charge. */
export type DefaultLang = 'auto' | Lang;

export const STORAGE_KEY = 'owlgate-lang';
export const FALLBACK_LANG: Lang = 'en';

export const SUPPORTED_LANGS: ReadonlyArray<{ value: Lang; label: string; tag: string }> = [
  { value: 'en', label: 'English', tag: 'en' },
  { value: 'zh-CN', label: '简体中文', tag: 'zh-CN' },
];

export const DEFAULT_LANG_OPTIONS: ReadonlyArray<{ value: DefaultLang; labelKey: string; label: string }> = [
  { value: 'auto', labelKey: 'Follow browser', label: '自动（跟随浏览器）' },
  { value: 'en', labelKey: 'English', label: 'English' },
  { value: 'zh-CN', labelKey: '简体中文', label: '简体中文' },
];

type Dictionary = Record<string, string>;

const DICTIONARIES: Partial<Record<Lang, Dictionary>> = {
  'zh-CN': zhCN,
};

export interface I18nSnapshot {
  lang: Lang;
  defaultLang: DefaultLang;
  /** True once the public settings request settled (either way). */
  ready: boolean;
}

let snapshot: I18nSnapshot = { lang: FALLBACK_LANG, defaultLang: 'auto', ready: false };
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function setSnapshot(patch: Partial<I18nSnapshot>): void {
  const next = { ...snapshot, ...patch };
  if (next.lang === snapshot.lang && next.defaultLang === snapshot.defaultLang && next.ready === snapshot.ready) {
    return;
  }
  snapshot = next;
  if (typeof document !== 'undefined') {
    document.documentElement.lang =
      SUPPORTED_LANGS.find((item) => item.value === snapshot.lang)?.tag ?? snapshot.lang;
  }
  emit();
}

/** Accepts `zh`, `zh-CN`, `zh-Hans-CN`, `en-US`, … */
export function normalizeLang(value: unknown): Lang | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase();
  if (!raw) return null;
  if (raw === 'zh' || raw.startsWith('zh')) return 'zh-CN';
  if (raw === 'en' || raw.startsWith('en')) return 'en';
  return null;
}

function normalizeDefaultLang(value: unknown): DefaultLang | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase();
  if (!raw || raw === 'auto') return 'auto';
  return normalizeLang(raw);
}

function browserLang(): Lang | null {
  if (typeof navigator === 'undefined') return null;
  const preferred = Array.isArray(navigator.languages) && navigator.languages.length
    ? navigator.languages
    : [navigator.language];
  for (const tag of preferred) {
    const hit = normalizeLang(tag);
    if (hit) return hit;
  }
  return null;
}

function readStoredLang(): Lang | null {
  try {
    return normalizeLang(localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

function resolveLang(userLang: Lang | null, defaultLang: DefaultLang): Lang {
  if (userLang) return userLang;
  if (defaultLang !== 'auto') return defaultLang;
  return browserLang() ?? FALLBACK_LANG;
}

function format(text: string, vars?: Record<string, string | number>): string {
  if (!vars) return text;
  let out = text;
  for (const [key, value] of Object.entries(vars)) {
    out = out.split(`{${key}}`).join(String(value));
  }
  return out;
}

function lookup(key: string): string {
  const dict = DICTIONARIES[snapshot.lang];
  if (!dict) return key;
  const hit = dict[key];
  if (hit !== undefined) return hit;
  // `Text#context` falls back to the shared `Text` entry before English.
  const hash = key.indexOf('#');
  if (hash > 0) {
    const shared = dict[key.slice(0, hash)];
    if (shared !== undefined) return shared;
  }
  return key;
}

/** Translate outside React (services, socket handlers, toast helpers). */
export function t(key: string, vars?: Record<string, string | number>): string {
  return format(lookup(key), vars);
}

export function getLang(): Lang {
  return snapshot.lang;
}

export function setLang(lang: Lang): void {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    /* storage may be blocked; the in-memory choice still applies */
  }
  setSnapshot({ lang });
}

/** Drop the explicit choice so the server default / browser applies again. */
export function clearLang(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
  setSnapshot({ lang: resolveLang(null, snapshot.defaultLang) });
}

/** Keep the resolved language in sync after an administrator saved a default. */
export function setDefaultLang(defaultLang: DefaultLang): void {
  setSnapshot({ lang: resolveLang(readStoredLang(), defaultLang), defaultLang });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): I18nSnapshot {
  return snapshot;
}

/** Initialise theme-independent state once, before the first render. */
export function initI18n(): void {
  const userLang = readStoredLang();
  setSnapshot({ lang: resolveLang(userLang, snapshot.defaultLang) });

  fetch('/api/v1/settings/public', { credentials: 'include' })
    .then((res) => (res.ok ? res.json() : null))
    .then((data: { settings?: Record<string, string> } | null) => {
      const serverDefault = normalizeDefaultLang(data?.settings?.['app.default_language']) ?? 'auto';
      setSnapshot({
        defaultLang: serverDefault,
        lang: resolveLang(readStoredLang(), serverDefault),
        ready: true,
      });
    })
    .catch(() => {
      setSnapshot({ ready: true });
    });
}

/** Components: subscribe to language changes and get a stable translate function. */
export function useI18n(): I18nSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useT(): (key: string, vars?: Record<string, string | number>) => string {
  // Subscribe so the component re-renders on language change; `t` itself reads
  // the live snapshot, so its identity stays stable across renders.
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return t;
}