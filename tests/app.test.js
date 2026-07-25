import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import request from "supertest";

const mockRunAudit = jest.fn();

jest.unstable_mockModule("../src/audit.js", () => ({
  runAudit: mockRunAudit,
}));

let createApp;
let cache;
let rateLimiter;
let app;

beforeEach(async () => {
  jest.resetModules();
  mockRunAudit.mockReset();
  ({ createApp, cache, rateLimiter } = await import("../src/app.js"));
  cache.clear();
  rateLimiter.clear();
  app = createApp();
});

afterEach(() => {
  jest.clearAllMocks();
});

function fakeResult(overrides = {}) {
  return {
    url: "https://example.com",
    final_url: "https://example.com",
    status_code: 200,
    response_time_ms: 5.0,
    content_length_bytes: 10,
    title: "T",
    headers: {},
    redirected: false,
    from_cache: false,
    ...overrides,
  };
}

describe("GET /healthz", () => {
  test("returns ok", async () => {
    const res = await request(app).get("/healthz");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
  });

  test("includes request id header", async () => {
    const res = await request(app).get("/healthz");
    expect(res.headers["x-request-id"]).toBeDefined();
  });
});

describe("POST /v1/audits", () => {
  test("rejects invalid url", async () => {
    const res = await request(app).post("/v1/audits").send({ url: "not-a-url" });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("INVALID_URL");
    expect(res.body.error.request_id).toBeDefined();
  });

  test("rejects ssrf target", async () => {
    const res = await request(app).post("/v1/audits").send({ url: "http://127.0.0.1/" });
    expect(res.status).toBe(422);
  });

  test("returns expected fields on success", async () => {
    mockRunAudit.mockResolvedValue(fakeResult({ title: "Example Domain" }));

    const res = await request(app).post("/v1/audits").send({ url: "https://example.com" });

    expect(res.status).toBe(200);
    expect(res.body.status_code).toBe(200);
    expect(res.body.title).toBe("Example Domain");
    expect(res.body.from_cache).toBe(false);
  });

  test("second request for same url is served from cache", async () => {
    mockRunAudit.mockResolvedValue(fakeResult());

    const first = await request(app).post("/v1/audits").send({ url: "https://example.com" });
    const second = await request(app).post("/v1/audits").send({ url: "https://example.com" });

    expect(first.body.from_cache).toBe(false);
    expect(second.body.from_cache).toBe(true);
    expect(mockRunAudit).toHaveBeenCalledTimes(1);
  });

  test("bypass_cache forces refetch", async () => {
    mockRunAudit.mockResolvedValue(fakeResult());

    await request(app).post("/v1/audits").send({ url: "https://example.com" });
    await request(app)
      .post("/v1/audits")
      .send({ url: "https://example.com", bypass_cache: true });

    expect(mockRunAudit).toHaveBeenCalledTimes(2);
  });

  test("rate limit headers are present", async () => {
    mockRunAudit.mockResolvedValue(fakeResult());
    const res = await request(app).post("/v1/audits").send({ url: "https://example.com" });
    expect(res.headers["x-ratelimit-limit"]).toBeDefined();
    expect(res.headers["x-ratelimit-remaining"]).toBeDefined();
  });

  test("blocks after rate limit threshold", async () => {
    rateLimiter.maxRequests = 2;
    mockRunAudit.mockResolvedValue(fakeResult());

    const r1 = await request(app).post("/v1/audits").send({ url: "https://a.com" });
    const r2 = await request(app).post("/v1/audits").send({ url: "https://b.com" });
    const r3 = await request(app).post("/v1/audits").send({ url: "https://c.com" });

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(r3.body.error.code).toBe("RATE_LIMIT_EXCEEDED");
  });

  test("upstream timeout surfaces as 504", async () => {
    const { UpstreamTimeoutError } = await import("../src/errors.js");
    mockRunAudit.mockRejectedValue(new UpstreamTimeoutError("timed out"));

    const res = await request(app).post("/v1/audits").send({ url: "https://example.com" });
    expect(res.status).toBe(504);
    expect(res.body.error.code).toBe("UPSTREAM_TIMEOUT");
  });

  test("unexpected error surfaces as sanitized 500", async () => {
    mockRunAudit.mockRejectedValue(new Error("boom, leaking internal details"));

    const res = await request(app).post("/v1/audits").send({ url: "https://example.com" });
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("INTERNAL_ERROR");
    expect(res.body.error.message).not.toMatch(/boom/);
  });
});

describe("GET /v1/config", () => {
  test("returns tunables", async () => {
    const res = await request(app).get("/v1/config");
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("cache_ttl_seconds");
    expect(res.body).toHaveProperty("rate_limit_requests");
  });
});

describe("GET /v1/cache/stats", () => {
  test("returns cache stats shape", async () => {
    const res = await request(app).get("/v1/cache/stats");
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("entries");
    expect(res.body).toHaveProperty("hits");
    expect(res.body).toHaveProperty("misses");
  });
});
