// Per-client rate limiting.
//
// Uses a fixed-window counter keyed by client identifier (API key if
// present, else source IP). Fixed-window is simpler and cheaper than a
// sliding-window/token-bucket and is good enough here because the SLA
// concern is "don't let one client hammer the origin", not perfectly
// smooth admission control. Documented as a tradeoff -- see README.

export class FixedWindowRateLimiter {
  constructor({ maxRequests, windowSeconds }) {
    this.maxRequests = maxRequests;
    this.windowSeconds = windowSeconds;
    this.buckets = new Map(); // clientKey -> { count, windowStart }
  }

  /**
   * Returns { allowed, meta } where meta has remaining/reset info
   * suitable for surfacing as response headers.
   */
  allow(clientKey) {
    const now = Date.now();
    let bucket = this.buckets.get(clientKey);

    if (!bucket || now - bucket.windowStart >= this.windowSeconds * 1000) {
      bucket = { count: 0, windowStart: now };
    }

    bucket.count += 1;
    this.buckets.set(clientKey, bucket);

    const remaining = Math.max(this.maxRequests - bucket.count, 0);
    const resetSeconds = Math.max(
      this.windowSeconds - (now - bucket.windowStart) / 1000,
      0
    );
    const allowed = bucket.count <= this.maxRequests;

    return {
      allowed,
      meta: {
        limit: this.maxRequests,
        remaining,
        resetSeconds: Math.round(resetSeconds * 10) / 10,
      },
    };
  }

  clear() {
    this.buckets.clear();
  }
}
