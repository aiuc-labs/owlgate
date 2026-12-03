import { BASE_PATH } from './basePath.js';

/**
 * Open a reverse-proxied web asset in a new browser tab.
 *
 * The navigation itself cannot carry an Authorization header, so the server mints a
 * short-lived handoff ticket and the proxy immediately swaps it for a path-scoped HttpOnly
 * cookie (see packages/server/src/ws/webProxy.ts). The ticket lives in the URL for one
 * redirect only.
 */
export async function openWebAsset(connectionId: string): Promise<void> {
  const res = await fetch(`${BASE_PATH}/api/v1/web/ticket`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ connectionId }),
  });

  if (!res.ok) {
    let message = `Could not open web app (${res.status})`;
    try {
      const data = await res.json() as { error?: string };
      if (data.error) message = data.error;
    } catch {
      // non-JSON error page — keep the status-based message
    }
    throw new Error(message);
  }

  // The server already built the URL with its own base path prefix, so it must not be
  // prefixed again here.
  const { url } = await res.json() as { url: string };
  const opened = window.open(url, '_blank', 'noopener');
  if (!opened) throw new Error('Pop-up blocked — allow pop-ups for this site to open web apps');
}