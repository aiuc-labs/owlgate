/**
 * Sliding-window rate limiter for personal access tokens (per token, 240 requests/minute).
 * In-memory on purpose: limits are a blast-radius guard, not an accounting record.
 */
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 240;
const hits = new Map<string, number[]>();

export function allowApiRequest(key: string): boolean {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) {
    for (const [k, v] of hits) {
      if (!v.some((t) => now - t < WINDOW_MS)) hits.delete(k);
    }
  }
  return list.length <= MAX_REQUESTS;
}
