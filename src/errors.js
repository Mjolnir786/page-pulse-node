// Structured error responses.
//
// Every error the API returns follows the same shape:
//
// {
//   "error": {
//     "code": "INVALID_URL",
//     "message": "human readable explanation",
//     "request_id": "..."
//   }
// }
//
// `code` is a stable machine-readable string clients can branch on;
// `message` is for humans/logs. Never leak stack traces or internal
// exception text to the client.

export class PagePulseError extends Error {
  constructor(message, { statusCode = 400, code = "BAD_REQUEST" } = {}) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class InvalidURLError extends PagePulseError {
  constructor(message) {
    super(message, { statusCode: 422, code: "INVALID_URL" });
  }
}

export class UpstreamTimeoutError extends PagePulseError {
  constructor(message) {
    super(message, { statusCode: 504, code: "UPSTREAM_TIMEOUT" });
  }
}

export class UpstreamUnreachableError extends PagePulseError {
  constructor(message) {
    super(message, { statusCode: 502, code: "UPSTREAM_UNREACHABLE" });
  }
}

export class RateLimitExceededError extends PagePulseError {
  constructor(message) {
    super(message, { statusCode: 429, code: "RATE_LIMIT_EXCEEDED" });
  }
}

export function errorBody(code, message, requestId) {
  return {
    error: { code, message, request_id: requestId },
  };
}
