export interface RateLimitOptions {
  limit: number;
  windowMs: number;
  maxEntries?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  check: (key: string, now?: number) => RateLimitResult;
}

const DEFAULT_MAX_ENTRIES = 2000;

export function createRateLimiter(options: RateLimitOptions): RateLimiter {
  const { limit, windowMs, maxEntries = DEFAULT_MAX_ENTRIES } = options;
  const buckets = new Map<string, number[]>();

  function pruneExpired(now: number): void {
    const cutoff = now - windowMs;
    for (const [key, timestamps] of buckets) {
      const fresh = timestamps.filter((t) => t > cutoff);
      if (fresh.length === 0) {
        buckets.delete(key);
      } else if (fresh.length !== timestamps.length) {
        buckets.set(key, fresh);
      }
    }
  }

  return {
    check(key: string, now = Date.now()): RateLimitResult {
      const cutoff = now - windowMs;
      const existing = buckets.get(key);
      const timestamps = existing ? existing.filter((t) => t > cutoff) : [];

      if (timestamps.length >= limit) {
        const oldest = timestamps[0];
        const resetAt = oldest + windowMs;
        const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
        buckets.set(key, timestamps);
        return {
          allowed: false,
          limit,
          remaining: 0,
          resetAt,
          retryAfterSeconds,
        };
      }

      if (!buckets.has(key) && buckets.size >= maxEntries) {
        pruneExpired(now);
        while (buckets.size >= maxEntries) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey === undefined) break;
          buckets.delete(oldestKey);
        }
      }

      timestamps.push(now);
      // Re-insert so Map iteration order tracks most-recently-updated keys
      buckets.delete(key);
      buckets.set(key, timestamps);

      const resetAt = timestamps[0] + windowMs;
      return {
        allowed: true,
        limit,
        remaining: limit - timestamps.length,
        resetAt,
        retryAfterSeconds: 0,
      };
    },
  };
}

export function getClientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;

  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }

  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  return "local";
}

export function rateLimitHeaders(result: RateLimitResult): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(result.limit),
    "X-RateLimit-Remaining": String(result.remaining),
    "X-RateLimit-Reset": String(Math.ceil(result.resetAt / 1000)),
  };

  if (!result.allowed) {
    headers["Retry-After"] = String(result.retryAfterSeconds);
  }

  return headers;
}
