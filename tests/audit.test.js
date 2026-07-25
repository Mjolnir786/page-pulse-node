import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

// undici's fetch is mocked at the module level so runAudit never makes a
// real network call. jest.unstable_mockModule must run before the
// modules under test are imported (hence the dynamic import below).
const mockFetch = jest.fn();

jest.unstable_mockModule("undici", () => ({
  fetch: mockFetch,
}));

let runAudit;
let UpstreamTimeoutError;
let UpstreamUnreachableError;

beforeEach(async () => {
  jest.resetModules();
  mockFetch.mockReset();
  ({ runAudit } = await import("../src/audit.js"));
  ({ UpstreamTimeoutError, UpstreamUnreachableError } = await import("../src/errors.js"));
});

afterEach(() => {
  jest.clearAllMocks();
});

function fakeResponse({ status = 200, body = "", url = "https://example.com", headers = {} }) {
  return {
    status,
    url,
    headers: { get: (key) => headers[key.toLowerCase()] ?? null },
    text: async () => body,
  };
}

describe("runAudit", () => {
  test("returns expected fields on success", async () => {
    mockFetch.mockResolvedValue(
      fakeResponse({
        status: 200,
        body: "<html><head><title>Example Domain</title></head></html>",
        headers: { "content-type": "text/html" },
      })
    );

    const result = await runAudit("https://example.com");

    expect(result.status_code).toBe(200);
    expect(result.title).toBe("Example Domain");
    expect(result.headers["content-type"]).toBe("text/html");
    expect(result.from_cache).toBe(false);
  });

  test("collapses whitespace in title", async () => {
    mockFetch.mockResolvedValue(
      fakeResponse({ body: "<title>  Hello\n   World  </title>" })
    );
    const result = await runAudit("https://example.com");
    expect(result.title).toBe("Hello World");
  });

  test("returns null title when missing", async () => {
    mockFetch.mockResolvedValue(fakeResponse({ body: "<html></html>" }));
    const result = await runAudit("https://example.com");
    expect(result.title).toBeNull();
  });

  test("marks redirected when final url differs", async () => {
    mockFetch.mockResolvedValue(
      fakeResponse({ url: "https://example.com/final", body: "" })
    );
    const result = await runAudit("https://example.com");
    expect(result.redirected).toBe(true);
    expect(result.final_url).toBe("https://example.com/final");
  });

  test("raises UpstreamTimeoutError on abort", async () => {
    const abortError = new Error("aborted");
    abortError.name = "AbortError";
    mockFetch.mockRejectedValue(abortError);

    await expect(runAudit("https://example.com")).rejects.toThrow(UpstreamTimeoutError);
  });

  test("raises UpstreamUnreachableError on connection failure", async () => {
    mockFetch.mockRejectedValue(new Error("ECONNREFUSED"));

    await expect(runAudit("https://example.com")).rejects.toThrow(UpstreamUnreachableError);
  });
});
