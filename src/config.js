// Central configuration. Everything here is overridable via environment
// variables so the same deploy can be tuned per-environment without a
// code change.

function int(name, fallback) {
  const raw = process.env[name];
  return raw !== undefined ? parseInt(raw, 10) : fallback;
}

function float(name, fallback) {
  const raw = process.env[name];
  return raw !== undefined ? parseFloat(raw) : fallback;
}

export const settings = {
  // --- Request handling ---
  REQUEST_TIMEOUT_MS: float("REQUEST_TIMEOUT_MS", 5000),
  MAX_CONCURRENT_AUDITS: int("MAX_CONCURRENT_AUDITS", 20),

  // --- Caching ---
  CACHE_TTL_SECONDS: int("CACHE_TTL_SECONDS", 300), // 5 min default
  CACHE_MAX_ENTRIES: int("CACHE_MAX_ENTRIES", 5000),

  // --- Rate limiting (per client, fixed-window) ---
  RATE_LIMIT_REQUESTS: int("RATE_LIMIT_REQUESTS", 30),
  RATE_LIMIT_WINDOW_SECONDS: int("RATE_LIMIT_WINDOW_SECONDS", 60),

  // --- Validation ---
  ALLOWED_SCHEMES: new Set(["http:", "https:"]),
  MAX_URL_LENGTH: int("MAX_URL_LENGTH", 2048),

  // --- Misc ---
  SERVICE_NAME: "page-pulse",
  LOG_LEVEL: process.env.LOG_LEVEL || "info",
  PORT: int("PORT", 8000),
};
