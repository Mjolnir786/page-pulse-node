# Page Pulse (Node / Express)

[![Live Demo](https://img.shields.io/badge/Live%20Demo-page--pulse--node.onrender.com-6366f1?style=for-the-badge&logo=render&logoColor=white)](https://page-pulse-node.onrender.com)

A production-grade URL audit service: fetches a URL, times it, and reports
status code, response time, content length, page title, and a handful of
important response headers.

Built for the Digital Heroes SDE qualification task (Task A). This is the
Node/Express implementation — see the Python/FastAPI version for an
equivalent build in that stack.

🔗 **Live App:** [https://page-pulse-node.onrender.com](https://page-pulse-node.onrender.com)  
📐 **Task B Architecture Document:** [ARCHITECTURE.md](ARCHITECTURE.md) | [Live Architecture Reader](https://page-pulse-node.onrender.com/architecture)

## Task B - Design for Scale Summary
The high-scale architecture specification for scaling to **10,000+ daily audits** and **500 concurrent request bursts** is fully documented in [ARCHITECTURE.md](ARCHITECTURE.md). Key highlights include:
- **Asynchronous Queueing**: BullMQ + Redis task queues for burst buffering and dynamic worker pod auto-scaling.
- **Technology Decisions (TDR)**: Justification for BullMQ, Redis Cluster, PostgreSQL, and Node.js `undici` socket pool.
- **Failure Mode Protections**: Host-level Circuit Breakers, Single-Flight Redis locks (Cache Stampede protection), and Adaptive Rate Limiting.
- **Observability & Automated Rollback**: SLO targets, Prometheus alert thresholds, and Blue/Green canary rollback triggers.

## Why it's built this way

- **Validation first, always.** Every request is validated before anything
  touches the network — scheme allowlist, hostname required, and a check
  that blocks `localhost`, loopback, private (RFC 1918), and link-local
  addresses (including `169.254.169.254`, the common cloud metadata
  endpoint). This is standard SSRF hygiene for any service whose whole job
  is "fetch a URL a client gives you."
- **Bounded concurrency.** A small counting semaphore (`src/semaphore.js`)
  caps how many outbound fetches run at once (`MAX_CONCURRENT_AUDITS`),
  independent of how many HTTP requests are in flight at the API layer.
- **Cache with a configurable window.** Repeat audits of the same URL
  within `CACHE_TTL_SECONDS` are served from an in-memory TTL cache
  instead of re-fetching. The window is overridable per-request
  (`cache_ttl_seconds`) or bypassable (`bypass_cache: true`).
- **Per-client rate limiting.** A fixed-window counter, keyed by API key
  (if provided) or source IP, protects the service from being hammered by
  one client. Response headers (`X-RateLimit-*`) tell callers where they
  stand.
- **Structured everything.** Errors are a consistent JSON shape with a
  stable `code` field clients can branch on. Logs are single-line JSON,
  tagged with a request ID threaded through the whole request via
  `AsyncLocalStorage` (and echoed back as `X-Request-ID`), so a single
  request is traceable end-to-end in any log aggregator.

## Project layout

```
src/
  server.js       Entry point — starts the HTTP listener
  app.js          Express app, routes, middleware, wiring
  audit.js        Core fetch/audit logic (undici + AbortController timeout)
  validation.js   URL validation / SSRF guardrails
  cache.js        TTL cache (in-memory, pluggable backend)
  rateLimit.js    Per-client fixed-window rate limiter
  semaphore.js    Counting semaphore for concurrency limiting
  errors.js       Structured error types
  logger.js       JSON logging + request-ID propagation
  config.js       All tunables, env-var driven
tests/            47 tests covering validation, cache, rate limit,
                  audit logic, and full API behavior (Jest + Supertest)
.github/workflows/ci.yml   Lint + test on every push, matrix'd on
                            Node 18/20/22, plus a Docker build check
Dockerfile
```

## Running locally

```bash
npm install
npm start
```

Or with auto-reload during development:

```bash
npm run dev
```

Then:

```bash
curl -X POST http://localhost:8000/v1/audits \
  -H "Content-Type: application/json" \
  -d '{"url": "https://example.com"}'
```

## Running tests

```bash
npm test
```

47 tests, 90%+ coverage. CI runs the same command plus ESLint on every
push, against Node 18/20/22, and confirms the Docker image still builds.

## API contract

### `POST /v1/audits`

Audit a URL.

**Request body**

| Field                | Type    | Required | Notes                                                        |
|-----------------------|---------|----------|-----------------------------------------------------------------|
| `url`                 | string  | yes      | Must include scheme (`http`/`https`). Max 2048 chars.        |
| `cache_ttl_seconds`   | int     | no       | Overrides the default cache window for this request. `0` disables caching for this write. |
| `bypass_cache`        | bool    | no       | Force a fresh fetch, refreshing the cache entry. Default `false`. |

**Response `200`**

```json
{
  "url": "https://example.com",
  "final_url": "https://example.com/",
  "status_code": 200,
  "response_time_ms": 123.45,
  "content_length_bytes": 1256,
  "title": "Example Domain",
  "headers": {
    "content-type": "text/html; charset=UTF-8"
  },
  "redirected": true,
  "from_cache": false
}
```

**Response headers**: `X-Request-ID`, `X-RateLimit-Limit`,
`X-RateLimit-Remaining`, `X-RateLimit-Reset`.

**Error responses** — all errors share this shape:

```json
{
  "error": {
    "code": "INVALID_URL",
    "message": "host '127.0.0.1' resolves to a private/internal address",
    "request_id": "a1b2c3d4-..."
  }
}
```

| HTTP status | `code`                  | Meaning                                      |
|-------------|--------------------------|-----------------------------------------------|
| 422         | `INVALID_URL`             | Failed validation (bad scheme, private IP, too long, etc.) |
| 429         | `RATE_LIMIT_EXCEEDED`     | Client exceeded its request budget for the window |
| 502         | `UPSTREAM_UNREACHABLE`    | Could not connect to the target URL           |
| 504         | `UPSTREAM_TIMEOUT`        | Target URL didn't respond within the timeout  |
| 500         | `INTERNAL_ERROR`          | Unexpected server error (sanitized; full trace goes to logs) |

### `GET /healthz`

Liveness/readiness probe. Returns `{"status": "ok", "service": "page-pulse"}`.
Not rate limited.

### `GET /v1/config`

Returns the currently active tunables (timeout, concurrency limit, cache
TTL, rate limit settings) — useful for verifying what a given deployment
is actually running with.

### `GET /v1/cache/stats`

Returns `{"entries": n, "hits": n, "misses": n}` for the in-memory cache.

## Configuration (environment variables)

| Variable                     | Default | Meaning                                  |
|-------------------------------|---------|--------------------------------------------|
| `REQUEST_TIMEOUT_MS`          | `5000`  | Per-fetch timeout, in milliseconds         |
| `MAX_CONCURRENT_AUDITS`       | `20`    | Outbound fetch concurrency cap             |
| `CACHE_TTL_SECONDS`           | `300`   | Default cache window                       |
| `CACHE_MAX_ENTRIES`           | `5000`  | Max cache entries before eviction          |
| `RATE_LIMIT_REQUESTS`         | `30`    | Requests allowed per window, per client    |
| `RATE_LIMIT_WINDOW_SECONDS`   | `60`    | Rate limit window length                   |
| `MAX_URL_LENGTH`              | `2048`  | Max accepted URL length                    |
| `LOG_LEVEL`                   | `info`  | debug / info / warn / error                |
| `PORT`                        | `8000`  | HTTP listen port                           |

## Deploying

The included `Dockerfile` builds a minimal, non-root image exposing port
8000 with a built-in healthcheck against `/healthz`. Any container
platform works (Render, Fly.io, Railway, Cloud Run, ECS, etc.):

```bash
docker build -t page-pulse .
docker run -p 8000:8000 page-pulse
```

For platforms that build directly from a buildpack instead of Docker,
the start command is:

```
node src/server.js
```
(with `PORT` set by the platform's environment).

## Known tradeoffs (by design, for this scope)

- **In-memory cache and rate limiter are single-process.** Fine for one
  instance. Running multiple instances behind a load balancer means each
  instance has its own cache/rate-limit state — see `RedisCacheBackend`
  stub in `src/cache.js` for the swap-in path, and Task B's architecture
  doc for the multi-instance design.
- **Fixed-window rate limiting**, not sliding-window/token-bucket — simpler
  and cheap, adequate for "stop one client from hammering the origin,"
  not for perfectly smooth admission control.
- **Title extraction is regex-based**, not a full HTML parser — fast and
  dependency-free, sufficient for the `<title>` tag specifically.
- **SSRF guard checks the hostname/literal IP in the URL**, not the
  resolved IP at connect time. A hostname that round-robins or DNS-rebinds
  to a private address after validation would slip through; a hardened
  deployment would also pin/validate the resolved address at connect time.
