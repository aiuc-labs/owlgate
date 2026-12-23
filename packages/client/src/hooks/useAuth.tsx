import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { t, useT } from '../i18n';
import { Trans } from '../components/Trans';

interface User {
  id: string;
  username: string;
  displayName: string;
  role: string;
  theme: string | null;
  permissions: string[];
  dismissedWarnings: string[];
}

interface LoginResult {
  mfaRequired?: boolean;
  mfaToken?: string;
  mfaMethod?: 'totp' | 'passkey';
  proxyIp?: string;
}

interface RuntimeFeatures {
  moonlight: boolean;
  /** Served inside another application (Roost): no login page, identity comes from the host. */
  embedded: boolean;
}

const FEATURES_OFF: RuntimeFeatures = { moonlight: false, embedded: false };

function parseFeatures(raw: unknown): RuntimeFeatures {
  const moonlight = Boolean((raw as { moonlight?: unknown } | undefined)?.moonlight);
  const embedded = Boolean((raw as { embedded?: unknown } | undefined)?.embedded);
  return { moonlight, embedded };
}

interface AuthContextValue {
  user: User | null;
  token: string | null;
  loading: boolean;
  features: RuntimeFeatures;
  login: (username: string, password: string, rememberDays?: number) => Promise<LoginResult>;
  completeMfaLogin: (mfaToken: string, code: string, trustDevice?: boolean) => Promise<void>;
  logout: () => void;
  setup: (username: string, password: string, displayName: string) => Promise<void>;
  needsSetup: boolean | null;
  /** True when the host application owns authentication (trusted-proxy mode). */
  embedded: boolean;
  refreshUser: () => Promise<void>;
  proxyIp: string | null;
  clearProxyIp: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * 会话令牌的本地副本：「记住该设备」时进 localStorage（7 天有效），否则只进 sessionStorage。
 * 网关/WebView 环境下浏览器可能不保留 HttpOnly cookie，这份副本用 Authorization: Bearer 兜底。
 */
const TOKEN_KEY = 'OwlGate-token';
const TOKEN_EXP_KEY = 'OwlGate-token-exp';
const REMEMBER_DAYS_KEY = 'owlgate-remember-days';

function clearStoredToken(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_EXP_KEY);
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(TOKEN_EXP_KEY);
}

function readStoredToken(): string | null {
  const fromLocal = localStorage.getItem(TOKEN_KEY);
  const fromSession = sessionStorage.getItem(TOKEN_KEY);
  const token = fromLocal || fromSession;
  if (!token) return null;
  const raw = (fromLocal ? localStorage.getItem(TOKEN_EXP_KEY) : sessionStorage.getItem(TOKEN_EXP_KEY)) || '0';
  const exp = Number(raw);
  if (exp > 0 && Date.now() > exp) {
    clearStoredToken();
    return null;
  }
  return token;
}

function storeToken(token: string, rememberDays: number): void {
  clearStoredToken();
  if (rememberDays > 0) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(TOKEN_EXP_KEY, String(Date.now() + rememberDays * 24 * 60 * 60 * 1000));
  } else {
    sessionStorage.setItem(TOKEN_KEY, token);
  }
}

async function apiFetch(path: string, options?: RequestInit) {
  const stored = readStoredToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (stored) headers.Authorization = `Bearer ${stored}`;
  const res = await fetch(`/api/v1${path}`, {
    credentials: 'include',
    ...options,
    headers: { ...headers, ...((options?.headers as Record<string, string> | undefined) ?? {}) },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(t(data?.error || 'Request failed'));
  return data;
}

/** Idle warning shown N seconds before session expires due to inactivity */
const IDLE_WARN_SECONDS = 120;

function IdleWarningDialog({ secondsLeft, onStayActive }: { secondsLeft: number; onStayActive: () => void }) {
  const t = useT();
  const mins = Math.floor(secondsLeft / 60);
  const secs = secondsLeft % 60;
  const label = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-xs">
      <div className="bg-surface border border-border rounded-xl shadow-2xl p-6 max-w-sm w-full mx-4 text-center">
        <div className="text-4xl mb-3">⏱️</div>
        <h2 className="text-lg font-semibold text-text-primary mb-2">{t('Session expiring soon')}</h2>
        <p className="text-sm text-text-secondary mb-4"><Trans
          id="You will be logged out in *{left}* due to inactivity."
          vars={{ left: label }}
          emphasisClassName="font-mono font-bold text-yellow-400"
        /></p>
        <button
          onClick={onStayActive}
          className="w-full px-4 py-2 bg-accent text-white rounded-lg hover:bg-accent-hover text-sm font-medium"
        >{t('Stay logged in')}</button>
      </div>
    </div>
  );
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const t = useT();
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [features, setFeatures] = useState<RuntimeFeatures>(FEATURES_OFF);
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [embedded, setEmbedded] = useState(false);
  const [idleWarnSecondsLeft, setIdleWarnSecondsLeft] = useState<number | null>(null);
  const [proxyIp, setProxyIp] = useState<string | null>(() => sessionStorage.getItem('owlgate-proxy-ip'));

  const clearProxyIp = useCallback(() => {
    sessionStorage.removeItem('owlgate-proxy-ip');
    setProxyIp(null);
  }, []);

  /** Timestamp of the last detected user interaction */
  const lastActivityRef = useRef<number>(Date.now());
  /** Idle timeout setting fetched from public settings (0 = disabled) */
  const idleTimeoutMinutesRef = useRef<number>(0);

  useEffect(() => {
    (async () => {
      try {
        const { needsSetup: ns, embedded: isEmbedded } = await apiFetch('/auth/status') as {
          needsSetup?: boolean;
          embedded?: boolean;
        };
        const hostAuth = Boolean(isEmbedded);
        setEmbedded(hostAuth);
        // In embedded mode there is nothing to set up and no login page to show; a missing user
        // means the host proxy is not injecting identity, which App renders as an error panel.
        setNeedsSetup(hostAuth ? false : Boolean(ns));
        if (hostAuth || !ns) {
          try {
            const { user: u, features: f } = await apiFetch('/auth/me');
            setUser(u);
            setFeatures(parseFeatures(f));
            setToken('cookie');
          } catch {
            // Not authenticated — that's fine
          }
        }
      } catch {
        setToken(null);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  // Fetch the idle timeout setting from public settings so the client knows when to warn
  useEffect(() => {
    if (!token) return;
    fetch('/api/v1/settings/public', { credentials: 'include' })
      .then((r) => r.json())
      .then((d) => {
        const mins = parseInt(d?.settings?.['security.idle_timeout_minutes'] ?? '0', 10);
        idleTimeoutMinutesRef.current = isNaN(mins) ? 0 : mins;
      })
      .catch(() => { /* ignore */ });
  }, [token]);

  // Track user activity — any mouse/keyboard/touch event resets the idle clock
  useEffect(() => {
    if (!token) return;
    const touch = () => { lastActivityRef.current = Date.now(); };
    const opts = { passive: true } as AddEventListenerOptions;
    window.addEventListener('mousemove', touch, opts);
    window.addEventListener('mousedown', touch, opts);
    window.addEventListener('keydown', touch, opts);
    window.addEventListener('touchstart', touch, opts);
    window.addEventListener('scroll', touch, opts);
    return () => {
      window.removeEventListener('mousemove', touch);
      window.removeEventListener('mousedown', touch);
      window.removeEventListener('keydown', touch);
      window.removeEventListener('touchstart', touch);
      window.removeEventListener('scroll', touch);
    };
  }, [token]);

  const login = useCallback(async (username: string, password: string, rememberDays = 0): Promise<LoginResult> => {
    const data = await apiFetch('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password, rememberDays }),
    }) as { token?: string; user?: User; features?: RuntimeFeatures; mfaRequired?: boolean; mfaToken?: string; mfaMethod?: 'totp' | 'passkey'; proxyIp?: string };

    if (data.mfaRequired) {
      // 记住策略要跨过二次验证，先存在 sessionStorage 里
      sessionStorage.setItem(REMEMBER_DAYS_KEY, String(rememberDays));
      return { mfaRequired: true, mfaToken: data.mfaToken, mfaMethod: data.mfaMethod };
    }

    if (data.proxyIp) {
      sessionStorage.setItem('owlgate-proxy-ip', data.proxyIp);
      setProxyIp(data.proxyIp);
    }

    const u = data.user!;
    if (data.token) storeToken(data.token, rememberDays);
    setToken('cookie');
    setUser(u);
    setFeatures(parseFeatures(data.features));
    setNeedsSetup(false);
    return { proxyIp: data.proxyIp };
  }, []);

  const completeMfaLogin = useCallback(async (mfaToken: string, code: string, trustDevice?: boolean) => {
    const rememberDays = Number(sessionStorage.getItem(REMEMBER_DAYS_KEY) || '0');
    const data = await apiFetch('/auth/login/mfa', {
      method: 'POST',
      body: JSON.stringify({ mfaToken, code, trustDevice: !!trustDevice, rememberDays }),
    }) as { token: string; user: User; features?: RuntimeFeatures; proxyIp?: string };

    if (data.proxyIp) {
      sessionStorage.setItem('owlgate-proxy-ip', data.proxyIp);
      setProxyIp(data.proxyIp);
    }

    if (data.token) storeToken(data.token, Number.isFinite(rememberDays) ? rememberDays : 0);
    sessionStorage.removeItem(REMEMBER_DAYS_KEY);
    setToken('cookie');
    setUser(data.user);
    setFeatures(parseFeatures(data.features));
    setNeedsSetup(false);
  }, []);

  const logout = useCallback(() => {
    clearStoredToken();
    sessionStorage.removeItem(REMEMBER_DAYS_KEY);
    localStorage.removeItem('owlgate-sessions');
    sessionStorage.clear();
    setToken(null);
    setUser(null);
    setFeatures(FEATURES_OFF);
    setProxyIp(null);
    setIdleWarnSecondsLeft(null);
    // Revoke the session on the server (fire-and-forget — UI clears immediately)
    fetch('/api/v1/auth/logout', {
      method: 'POST',
      credentials: 'include',
    }).catch(() => { /* ignore network errors on logout */ });
  }, []);

  // Kick the user out when any fetch returns 401 (e.g. session revoked remotely)
  useEffect(() => {
    if (!token) return;
    const handler = () => {
      // Only act if we still have a token (avoid double-logout)
      if (token) logout();
    };
    window.addEventListener('owlgate:unauthorized', handler);
    return () => window.removeEventListener('owlgate:unauthorized', handler);
  }, [token, logout]);

  // Heartbeat — runs every 30 s.
  // • If the user was active recently → normal /auth/me (touches last_used_at, resets idle clock).
  // • If the user is idle → /auth/me?heartbeat=1 (only checks revocation, does NOT reset idle clock).
  // • If idle_timeout is configured, tracks countdown and shows a warning dialog.
  useEffect(() => {
    if (!token) return;

    let warnInterval: ReturnType<typeof setInterval> | null = null;

    const check = async () => {
      const idleMinutes = idleTimeoutMinutesRef.current;
      const idleMs = Date.now() - lastActivityRef.current;
      const isIdle = idleMs > 60_000; // consider idle after 1 minute of no interaction

      const url = isIdle ? '/api/v1/auth/me?heartbeat=1' : '/api/v1/auth/me';
      try {
        await fetch(url, { credentials: 'include' });
        // 401 is handled by the global fetch interceptor below
      } catch { /* network error — ignore */ }

      // Manage the idle warning countdown
      if (idleMinutes > 0 && isIdle) {
        const idleSeconds = Math.floor(idleMs / 1000);
        const timeoutSeconds = idleMinutes * 60;
        const secondsLeft = timeoutSeconds - idleSeconds;

        if (secondsLeft <= IDLE_WARN_SECONDS && secondsLeft > 0) {
          setIdleWarnSecondsLeft(secondsLeft);
          // Start a 1-second countdown interval if not already running
          if (!warnInterval) {
            warnInterval = setInterval(() => {
              const remaining = Math.floor((idleMinutes * 60 * 1000 - (Date.now() - lastActivityRef.current)) / 1000);
              if (remaining <= 0) {
                setIdleWarnSecondsLeft(null);
                if (warnInterval) { clearInterval(warnInterval); warnInterval = null; }
              } else {
                setIdleWarnSecondsLeft(remaining);
              }
            }, 1000);
          }
        } else if (secondsLeft <= 0) {
          setIdleWarnSecondsLeft(null);
        } else {
          // Not yet in warning window — clear any stale warning
          if (idleWarnSecondsLeft !== null) setIdleWarnSecondsLeft(null);
          if (warnInterval) { clearInterval(warnInterval); warnInterval = null; }
        }
      } else {
        // User is active or idle timeout disabled — dismiss any warning
        if (idleWarnSecondsLeft !== null) setIdleWarnSecondsLeft(null);
        if (warnInterval) { clearInterval(warnInterval); warnInterval = null; }
      }
    };

    const id = setInterval(check, 30_000);
    return () => {
      clearInterval(id);
      if (warnInterval) clearInterval(warnInterval);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  /** Called when the user clicks "Stay logged in" in the idle warning dialog */
  const handleStayActive = useCallback(() => {
    lastActivityRef.current = Date.now();
    setIdleWarnSecondsLeft(null);
    // Make a real request to reset last_used_at on the server
    fetch('/api/v1/auth/me', { credentials: 'include' }).catch(() => { /* ignore */ });
  }, []);

  const setup = useCallback(async (username: string, password: string, displayName: string) => {
    const { user: u, features: f } = await apiFetch('/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username, password, displayName }),
    });
    setToken('cookie');
    setUser(u);
    setFeatures(parseFeatures(f));
    setNeedsSetup(false);
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const { user: u, features: f } = await apiFetch('/auth/me') as { user: User; features?: RuntimeFeatures };
      setUser(u);
      setFeatures(parseFeatures(f));
    } catch { /* ignore */ }
  }, []);

  return (
    <AuthContext.Provider value={{ user, token, loading, features, login, completeMfaLogin, logout, setup, needsSetup, embedded, refreshUser, proxyIp, clearProxyIp }}>
      {children}
      {idleWarnSecondsLeft !== null && (
        <IdleWarningDialog secondsLeft={idleWarnSecondsLeft} onStayActive={handleStayActive} />
      )}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const t = useT();
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
