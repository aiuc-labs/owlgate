/**
 * Parse a date string safely as UTC.
 * SQLite stores datetimes as "YYYY-MM-DD HH:MM:SS" (no timezone marker).
 * JS/browsers treat space-separated date-time strings as LOCAL time, not UTC.
 * We normalise to "YYYY-MM-DDTHH:MM:SSZ" so Date always parses as UTC.
 */
import { getLang, t } from '../i18n';

/** BCP-47 tag for the active UI language (falls back to en-GB for stable formatting). */
function localeTag(): string {
  return getLang() === 'zh-CN' ? 'zh-CN' : 'en-GB';
}

function toUTCDate(dateStr: string): Date {
  // Already has a timezone marker (ISO 8601 with Z or ±offset)
  if (dateStr.includes('Z') || /[+-]\d{2}:\d{2}$/.test(dateStr)) {
    return new Date(dateStr);
  }
  // SQLite space-separated → ISO UTC
  return new Date(dateStr.replace(' ', 'T') + 'Z');
}

export function formatDate(dateStr: string | null | undefined, timezone?: string): string {
  if (!dateStr) return '—';
  try {
    return new Intl.DateTimeFormat(localeTag(), {
      timeZone: timezone || 'UTC',
      year: 'numeric', month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit',
    }).format(toUTCDate(dateStr));
  } catch {
    return dateStr;
  }
}

export function formatRelative(dateStr: string | null | undefined): string {
  if (!dateStr) return '—';
  const diff = Date.now() - toUTCDate(dateStr).getTime();
  if (diff < 60000) return t('just now');
  const rtf = new Intl.RelativeTimeFormat(localeTag(), { numeric: 'auto' });
  if (diff < 3600000) return rtf.format(-Math.floor(diff / 60000), 'minute');
  if (diff < 86400000) return rtf.format(-Math.floor(diff / 3600000), 'hour');
  return rtf.format(-Math.floor(diff / 86400000), 'day');
}
