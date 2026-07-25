import { describe, expect, test } from "@jest/globals";
import { FixedWindowRateLimiter } from "../src/rateLimit.js";

describe("FixedWindowRateLimiter", () => {
  test("allows requests under limit", () => {
    const limiter = new FixedWindowRateLimiter({ maxRequests: 3, windowSeconds: 60 });
    for (let i = 0; i < 3; i++) {
      const { allowed } = limiter.allow("client-a");
      expect(allowed).toBe(true);
    }
  });

  test("blocks requests over limit", () => {
    const limiter = new FixedWindowRateLimiter({ maxRequests: 2, windowSeconds: 60 });
    limiter.allow("client-a");
    limiter.allow("client-a");
    const { allowed, meta } = limiter.allow("client-a");
    expect(allowed).toBe(false);
    expect(meta.remaining).toBe(0);
  });

  test("clients have independent buckets", () => {
    const limiter = new FixedWindowRateLimiter({ maxRequests: 1, windowSeconds: 60 });
    expect(limiter.allow("client-a").allowed).toBe(true);
    expect(limiter.allow("client-b").allowed).toBe(true);
  });

  test("meta reports correct remaining and limit", () => {
    const limiter = new FixedWindowRateLimiter({ maxRequests: 5, windowSeconds: 60 });
    const { meta } = limiter.allow("client-a");
    expect(meta.remaining).toBe(4);
    expect(meta.limit).toBe(5);
  });

  test("clear resets all buckets", () => {
    const limiter = new FixedWindowRateLimiter({ maxRequests: 1, windowSeconds: 60 });
    limiter.allow("client-a");
    limiter.clear();
    expect(limiter.allow("client-a").allowed).toBe(true);
  });
});
