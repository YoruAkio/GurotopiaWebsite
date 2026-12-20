import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter, getClientIp, rateLimitHeaders } from "./rate-limit";

describe("createRateLimiter", () => {
  test("allows requests within limit and decrements remaining", () => {
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000 });
    const t0 = 1_000_000;

    const r1 = limiter.check("1.2.3.4", t0);
    const r2 = limiter.check("1.2.3.4", t0 + 1000);
    const r3 = limiter.check("1.2.3.4", t0 + 2000);

    assert.equal(r1.allowed, true);
    assert.equal(r1.remaining, 2);
    assert.equal(r2.allowed, true);
    assert.equal(r2.remaining, 1);
    assert.equal(r3.allowed, true);
    assert.equal(r3.remaining, 0);
    assert.equal(r3.retryAfterSeconds, 0);
  });

  test("blocks requests exceeding limit with accurate retryAfterSeconds", () => {
    const limiter = createRateLimiter({ limit: 2, windowMs: 60_000 });
    const t0 = 1_000_000;

    limiter.check("1.2.3.4", t0);
    limiter.check("1.2.3.4", t0 + 10_000);

    const blocked = limiter.check("1.2.3.4", t0 + 15_000);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.remaining, 0);
    assert.equal(blocked.resetAt, t0 + 60_000);
    assert.equal(blocked.retryAfterSeconds, 45);

    const headers = rateLimitHeaders(blocked);
    assert.equal(headers["X-RateLimit-Limit"], "2");
    assert.equal(headers["X-RateLimit-Remaining"], "0");
    assert.equal(headers["Retry-After"], "45");
  });

  test("restores quota after sliding window expires", () => {
    const limiter = createRateLimiter({ limit: 2, windowMs: 10_000 });
    const t0 = 500_000;

    limiter.check("1.2.3.4", t0);
    limiter.check("1.2.3.4", t0 + 5_000);
    assert.equal(limiter.check("1.2.3.4", t0 + 6_000).allowed, false);

    // First entry (t0) expired at t0 + 10_000
    const next = limiter.check("1.2.3.4", t0 + 10_001);
    assert.equal(next.allowed, true);
    assert.equal(next.remaining, 0);
  });

  test("isolates distinct IP keys", () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 60_000 });
    const t0 = 1_000_000;

    assert.equal(limiter.check("1.1.1.1", t0).allowed, true);
    assert.equal(limiter.check("1.1.1.1", t0 + 100).allowed, false);
    assert.equal(limiter.check("2.2.2.2", t0 + 100).allowed, true);
  });

  test("evicts oldest keys when maxEntries is reached", () => {
    const limiter = createRateLimiter({ limit: 2, windowMs: 60_000, maxEntries: 2 });
    const t0 = 1_000_000;

    limiter.check("ip-1", t0);
    limiter.check("ip-1", t0 + 100);
    assert.equal(limiter.check("ip-1", t0 + 200).allowed, false);

    limiter.check("ip-2", t0 + 300);
    // Adding ip-3 should evict ip-1
    limiter.check("ip-3", t0 + 400);

    // ip-1 starts fresh after eviction
    const afterEvict = limiter.check("ip-1", t0 + 500);
    assert.equal(afterEvict.allowed, true);
    assert.equal(afterEvict.remaining, 1);
  });
});

describe("getClientIp", () => {
  test("prefers cf-connecting-ip over x-forwarded-for", () => {
    const req = new Request("https://example.com/api/tracker", {
      headers: {
        "cf-connecting-ip": "203.0.113.10",
        "x-forwarded-for": "198.51.100.1, 10.0.0.1",
      },
    });
    assert.equal(getClientIp(req), "203.0.113.10");
  });

  test("falls back to first x-forwarded-for, then x-real-ip, then local", () => {
    const xffReq = new Request("https://example.com/api/tracker", {
      headers: { "x-forwarded-for": "198.51.100.2, 10.0.0.1" },
    });
    assert.equal(getClientIp(xffReq), "198.51.100.2");

    const realIpReq = new Request("https://example.com/api/tracker", {
      headers: { "x-real-ip": "192.0.2.5" },
    });
    assert.equal(getClientIp(realIpReq), "192.0.2.5");

    const bareReq = new Request("https://example.com/api/tracker");
    assert.equal(getClientIp(bareReq), "local");
  });
});
