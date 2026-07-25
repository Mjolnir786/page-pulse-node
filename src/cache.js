// A small in-memory TTL cache.
//
// Deliberately kept behind the same shape a Redis-backed implementation
// would have (get/set/stats), so a production deployment can swap in
// Redis (for a multi-instance deployment where cache state must be
// shared) without touching call sites. See RedisCacheBackend stub at
// the bottom.

export class InMemoryTTLCache {
  /**
   * Single-process only by design -- fine for one instance, or when
   * perfect cache consistency across instances isn't required (each
   * instance will independently re-fetch on its own miss). For a
   * multi-instance deployment where duplicate origin fetches must be
   * avoided, swap for RedisCacheBackend.
   */
  constructor({ maxEntries = 5000 } = {}) {
    this.store = new Map(); // key -> { expiresAt, value }
    this.maxEntries = maxEntries;
    this.hits = 0;
    this.misses = 0;
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    return entry.value;
  }

  set(key, value, ttlSeconds) {
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      this._evictOldest();
    }
    this.store.set(key, { expiresAt: Date.now() + ttlSeconds * 1000, value });
  }

  _evictOldest() {
    // Cheap eviction: drop the entry with the soonest expiry.
    // For higher scale, use a proper LRU or a heap keyed on expiry.
    let oldestKey = null;
    let oldestExpiry = Infinity;
    for (const [key, entry] of this.store.entries()) {
      if (entry.expiresAt < oldestExpiry) {
        oldestExpiry = entry.expiresAt;
        oldestKey = key;
      }
    }
    if (oldestKey !== null) this.store.delete(oldestKey);
  }

  stats() {
    return { entries: this.store.size, hits: this.hits, misses: this.misses };
  }

  clear() {
    this.store.clear();
  }
}

/**
 * Stub showing the swap-in path for multi-instance deployments. Not
 * wired up by default to keep the dependency footprint minimal for this
 * exercise; see README for how to enable it.
 */
export class RedisCacheBackend {
  constructor(redisClient) {
    this.redis = redisClient;
  }

  async get(key) {
    const raw = await this.redis.get(key);
    return raw ? JSON.parse(raw) : undefined;
  }

  async set(key, value, ttlSeconds) {
    await this.redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
  }

  async stats() {
    return { backend: "redis" };
  }
}
