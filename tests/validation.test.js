import { describe, expect, test } from "@jest/globals";
import { InvalidURLError } from "../src/errors.js";
import { validateAuditUrl } from "../src/validation.js";

describe("validateAuditUrl", () => {
  test("accepts valid https url", () => {
    expect(validateAuditUrl("https://example.com/page")).toBe("https://example.com/page");
  });

  test("accepts valid http url", () => {
    expect(validateAuditUrl("http://example.com/")).toBe("http://example.com/");
  });

  test("rejects empty url", () => {
    expect(() => validateAuditUrl("")).toThrow(InvalidURLError);
  });

  test("rejects whitespace-only url", () => {
    expect(() => validateAuditUrl("   ")).toThrow(InvalidURLError);
  });

  test("rejects disallowed scheme", () => {
    expect(() => validateAuditUrl("ftp://example.com")).toThrow(InvalidURLError);
  });

  test("rejects javascript scheme", () => {
    expect(() => validateAuditUrl("javascript:alert(1)")).toThrow(InvalidURLError);
  });

  test("rejects unparseable url", () => {
    expect(() => validateAuditUrl("not a url at all")).toThrow(InvalidURLError);
  });

  test("rejects localhost", () => {
    expect(() => validateAuditUrl("http://localhost:8000/admin")).toThrow(InvalidURLError);
  });

  test("rejects loopback ip", () => {
    expect(() => validateAuditUrl("http://127.0.0.1/")).toThrow(InvalidURLError);
  });

  test("rejects private 10.x range", () => {
    expect(() => validateAuditUrl("http://10.0.0.5/internal")).toThrow(InvalidURLError);
  });

  test("rejects private 192.168.x range", () => {
    expect(() => validateAuditUrl("http://192.168.1.1/")).toThrow(InvalidURLError);
  });

  test("rejects private 172.16-31.x range", () => {
    expect(() => validateAuditUrl("http://172.20.0.1/")).toThrow(InvalidURLError);
  });

  test("rejects link-local / cloud metadata ip", () => {
    expect(() => validateAuditUrl("http://169.254.169.254/latest/meta-data")).toThrow(
      InvalidURLError
    );
  });

  test("rejects ipv6 loopback", () => {
    expect(() => validateAuditUrl("http://[::1]/")).toThrow(InvalidURLError);
  });

  test("rejects internal suffix", () => {
    expect(() => validateAuditUrl("http://service.internal/")).toThrow(InvalidURLError);
  });

  test("rejects overlong url", () => {
    const longUrl = "https://example.com/" + "a".repeat(3000);
    expect(() => validateAuditUrl(longUrl)).toThrow(InvalidURLError);
  });

  test("strips surrounding whitespace", () => {
    expect(validateAuditUrl("  https://example.com/  ")).toBe("https://example.com/");
  });
});
