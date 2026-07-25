// Structured (JSON) logging. Every log line is a single JSON object so it
// can be shipped straight into a log aggregator (CloudWatch, Datadog,
// Loki, etc.) without a parsing layer. Request ID is threaded through via
// AsyncLocalStorage so any log emitted during a request automatically
// carries it, without passing it down through every function call.

import { AsyncLocalStorage } from "node:async_hooks";
import { settings } from "./config.js";

export const requestContext = new AsyncLocalStorage();

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const configuredLevel = LEVELS[settings.LOG_LEVEL] ?? LEVELS.info;

function currentRequestId() {
  return requestContext.getStore()?.requestId ?? "-";
}

function write(level, message, fields = {}) {
  if (LEVELS[level] < configuredLevel) return;
  const payload = {
    timestamp: Date.now() / 1000,
    level: level.toUpperCase(),
    message,
    request_id: currentRequestId(),
    service: settings.SERVICE_NAME,
    ...fields,
  };
  process.stdout.write(JSON.stringify(payload) + "\n");
}

export function getLogger(name) {
  return {
    debug: (message, fields) => write("debug", message, { logger: name, ...fields }),
    info: (message, fields) => write("info", message, { logger: name, ...fields }),
    warn: (message, fields) => write("warn", message, { logger: name, ...fields }),
    error: (message, fields) => write("error", message, { logger: name, ...fields }),
  };
}
