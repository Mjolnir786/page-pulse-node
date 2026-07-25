// Core audit logic: fetch a URL, time it, and extract a small set of
// signals (status code, response time, content type/size, title, and a
// handful of important security/perf headers).

import { fetch } from "undici";
import { settings } from "./config.js";
import { UpstreamTimeoutError, UpstreamUnreachableError } from "./errors.js";
import { getLogger } from "./logger.js";
import { Semaphore } from "./semaphore.js";

const logger = getLogger("audit");

const TITLE_RE = /<title[^>]*>(.*?)<\/title>/is;
const HEADERS_OF_INTEREST = [
  "content-type",
  "cache-control",
  "content-encoding",
  "strict-transport-security",
  "x-content-type-options",
  "x-frame-options",
  "server",
];

// Bound concurrent outbound fetches regardless of how many requests are
// in flight at the API layer -- protects both this service and the
// origins it's auditing from being hammered.
const semaphore = new Semaphore(settings.MAX_CONCURRENT_AUDITS);

function extractTitle(body) {
  const match = TITLE_RE.exec(body);
  if (!match) return null;
  const title = match[1].replace(/\s+/g, " ").trim();
  return title || null;
}

/**
 * Fetch `url` and produce an audit result.
 * Throws UpstreamTimeoutError / UpstreamUnreachableError on failure.
 * Concurrency is bounded by MAX_CONCURRENT_AUDITS via a semaphore, so
 * callers may briefly wait here even after passing rate limiting --
 * that's intentional backpressure rather than a bug.
 */
export async function runAudit(url) {
  return semaphore.run(async () => {
    const start = performance.now();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), settings.REQUEST_TIMEOUT_MS);

    let response;
    try {
      response = await fetch(url, {
        signal: controller.signal,
        redirect: "follow",
      });
    } catch (err) {
      if (err.name === "AbortError") {
        logger.warn("audit_timeout", { url });
        throw new UpstreamTimeoutError(
          `request to '${url}' exceeded ${settings.REQUEST_TIMEOUT_MS}ms timeout`
        );
      }
      logger.warn("audit_unreachable", { url, reason: err.message });
      throw new UpstreamUnreachableError(`could not reach '${url}': ${err.message}`);
    } finally {
      clearTimeout(timeoutId);
    }

    const bodyText = await response.text();
    const elapsedMs = Math.round((performance.now() - start) * 100) / 100;

    const headers = {};
    for (const key of HEADERS_OF_INTEREST) {
      const value = response.headers.get(key);
      if (value) headers[key] = value;
    }

    return {
      url,
      final_url: response.url || url,
      status_code: response.status,
      response_time_ms: elapsedMs,
      content_length_bytes: bodyText ? Buffer.byteLength(bodyText) : null,
      title: extractTitle(bodyText),
      headers,
      redirected: (response.url || url) !== url,
      from_cache: false,
    };
  });
}
