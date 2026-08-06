// Input validation for audit requests.
//
// Kept deliberately strict: this service fetches whatever URL it's given,
// so it's also the first line of defense against SSRF-style abuse
// (pointing the service at internal/private addresses).

import { isIP } from "node:net";
import { settings } from "./config.js";
import { InvalidURLError } from "./errors.js";

// Hostnames/suffixes that should never be fetched even if they resolve
// publicly at request time (best-effort; a real deployment should also
// validate the *resolved* IP at connect time, not just the hostname).
const BLOCKED_HOSTS = new Set(["localhost"]);
const BLOCKED_SUFFIXES = [".local", ".internal"];
// Common database / internal-service ports that shouldn't be reachable
// via a public URL-audit tool, even on an otherwise valid hostname.
const BLOCKED_PORTS = new Set([
  6379,   // Redis
  3306,   // MySQL
  5432,   // PostgreSQL
  27017,  // MongoDB
  9200,   // Elasticsearch
]);

function isPrivateIPv4(octets) {
  const [a, b] = octets;
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 0) return true; // "this network"
  return false;
}

function isPrivateIP(host) {
  const version = isIP(host);
  if (version === 4) {
    const octets = host.split(".").map(Number);
    return isPrivateIPv4(octets);
  }
  if (version === 6) {
    const h = host.toLowerCase();
    return h === "::1" || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd");
  }
  // URL.hostname keeps the brackets around IPv6 literals (e.g. "[::1]");
  // isIP() doesn't recognize the bracketed form, so re-check with them
  // stripped.
  if (host.startsWith("[") && host.endsWith("]")) {
    return isPrivateIP(host.slice(1, -1));
  }
  return false; // not a literal IP, e.g. a normal domain name
}

/**
 * Validate `rawUrl`, returning a normalized URL string.
 * Throws InvalidURLError with a specific reason on any failure.
 */
export function validateAuditUrl(rawUrl) {
  if (!rawUrl || !rawUrl.trim()) {
    throw new InvalidURLError("url must not be empty");
  }

  const trimmed = rawUrl.trim();

  if (trimmed.length > settings.MAX_URL_LENGTH) {
    throw new InvalidURLError(`url exceeds max length of ${settings.MAX_URL_LENGTH}`);
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new InvalidURLError("url could not be parsed");
  }

  if (!settings.ALLOWED_SCHEMES.has(parsed.protocol)) {
    throw new InvalidURLError(
      `scheme '${parsed.protocol}' not allowed; use one of ${[...settings.ALLOWED_SCHEMES].join(", ")}`
    );
  }

  if (!parsed.hostname) {
    throw new InvalidURLError("url must include a hostname");
  }

  const host = parsed.hostname.toLowerCase();

  if (BLOCKED_HOSTS.has(host) || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    throw new InvalidURLError(`host '${host}' is not allowed`);
  }

  if (isPrivateIP(host)) {
    throw new InvalidURLError(`host '${host}' resolves to a private/internal address`);
  }
  if (parsed.port !== "") {
    const portNumber = Number(parsed.port);
    if (BLOCKED_PORTS.has(portNumber)) {
      throw new InvalidURLError(`port '${parsed.port}' is not allowed`);
    }
  }

  return parsed.toString();
}
