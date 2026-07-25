import { describe, expect, test } from "@jest/globals";
import { InMemoryTTLCache } from "../src/cache.js";

describe("InMemoryTTLCache", () => {
  test("set then get returns value", () => {
    const cache = new InMemoryTTLCache();
    cache.set("k", { a: 1 }, 10);
    expect(cache.get("k")).toEqual({ a: 1 });
  });

  test("missing key returns undefined", () => {
    const cache = new InMemoryTTLCache();
    expect(cache.get("missing")).toBeUndefined();
  });

  test("entry expires after ttl", async () => {
    const cache = new InMemoryTTLCache();
    cache.set("k", "v", 0); // expires essentially immediately
    await new Promise((r) => setTimeout(r, 10));
    expect(cache.get("k")).toBeUndefined();
  });

  test("stats tracks hits and misses", () => {
    const cache = new InMemoryTTLCache();
    cache.get("missing"); // miss
    cache.set("k", "v", 10);
    cache.get("k"); // hit

    const stats = cache.stats();
    expect(stats.hits).toBe(1);
    expect(stats.misses).toBe(1);
    expect(stats.entries).toBe(1);
  });

  test("evicts when max entries reached", () => {
    const cache = new InMemoryTTLCache({ maxEntries: 2 });
    cache.set("a", 1, 100);
    cache.set("b", 2, 100);
    cache.set("c", 3, 100); // should trigger eviction

    expect(cache.stats().entries).toBeLessThanOrEqual(2);
  });

  test("clear empties the store", () => {
    const cache = new InMemoryTTLCache();
    cache.set("a", 1, 100);
    cache.clear();
    expect(cache.stats().entries).toBe(0);
  });
});
