/** Fixed-window in-memory rate limiter. Good enough for a single instance; swap for a shared store to scale out. */
export function createRateLimiter({ limit = 20, windowMs = 60_000, now = Date.now, maxKeys = 10_000 } = {}) {
  const hits = new Map();
  return {
    /** @returns {{allowed:boolean, retryAfterSec:number}} */
    check(key) {
      const t = now();
      let entry = hits.get(key);
      if (!entry || t >= entry.resetAt) {
        if (hits.size >= maxKeys) {
          for (const [k, v] of hits) if (t >= v.resetAt) hits.delete(k);
          if (hits.size >= maxKeys) hits.clear(); // under attack: fail open on memory, not on the whole service
        }
        entry = { count: 0, resetAt: t + windowMs };
        hits.set(key, entry);
      }
      entry.count += 1;
      return { allowed: entry.count <= limit, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - t) / 1000)) };
    },
  };
}
