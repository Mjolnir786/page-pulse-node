import express from "express";
import { v4 as uuidv4 } from "uuid";

import { runAudit } from "./audit.js";
import { InMemoryTTLCache } from "./cache.js";
import { settings } from "./config.js";
import { PagePulseError, RateLimitExceededError, errorBody } from "./errors.js";
import { getLogger, requestContext } from "./logger.js";
import { FixedWindowRateLimiter } from "./rateLimit.js";
import { validateAuditUrl } from "./validation.js";

const logger = getLogger("app");

export const cache = new InMemoryTTLCache({ maxEntries: settings.CACHE_MAX_ENTRIES });
export const rateLimiter = new FixedWindowRateLimiter({
  maxRequests: settings.RATE_LIMIT_REQUESTS,
  windowSeconds: settings.RATE_LIMIT_WINDOW_SECONDS,
});

export function createApp() {
  const app = express();
  app.use(express.json());

  // --- Request context: assign a request ID (honoring an inbound
  // header, so it can be correlated with an upstream gateway/load
  // balancer), store it for structured logging, time the request, and
  // always emit one structured access log line per request. ---
  app.use((req, res, next) => {
    const requestId = req.headers["x-request-id"] || uuidv4();
    const start = performance.now();

    requestContext.run({ requestId }, () => {
      res.setHeader("X-Request-ID", requestId);
      res.on("finish", () => {
        const durationMs = Math.round((performance.now() - start) * 100) / 100;
        logger.info("request_completed", {
          method: req.method,
          path: req.path,
          status_code: res.statusCode,
          duration_ms: durationMs,
        });
      });
      next();
    });
  });

  // --- Per-client rate limiting, scoped to the audit endpoint only ---
  app.use("/v1/audits", (req, res, next) => {
    const clientKey = req.headers["x-api-key"]
      ? `key:${req.headers["x-api-key"]}`
      : `ip:${req.ip}`;

    const { allowed, meta } = rateLimiter.allow(clientKey);
    res.setHeader("X-RateLimit-Limit", String(meta.limit));
    res.setHeader("X-RateLimit-Remaining", String(meta.remaining));
    res.setHeader("X-RateLimit-Reset", String(meta.resetSeconds));

    if (!allowed) {
      const err = new RateLimitExceededError(
        `rate limit exceeded: ${meta.limit} requests per ${settings.RATE_LIMIT_WINDOW_SECONDS}s`
      );
      return next(err);
    }
    next();
  });

  // --- Routes ---

  app.get("/", (req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>PagePulse – URL Audit Service</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;600;700;900&display=swap" rel="stylesheet" />
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: 'Inter', sans-serif;
      background: #0a0a0f;
      color: #e2e8f0;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
    }

    /* ── Animated gradient background ── */
    body::before {
      content: '';
      position: fixed;
      inset: 0;
      background:
        radial-gradient(ellipse 80% 60% at 20% 10%, rgba(99,102,241,.18) 0%, transparent 60%),
        radial-gradient(ellipse 60% 50% at 80% 80%, rgba(16,185,129,.12) 0%, transparent 55%);
      pointer-events: none;
      z-index: 0;
    }

    main {
      flex: 1;
      position: relative;
      z-index: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 3rem 1.5rem 2rem;
      gap: 2.5rem;
    }

    /* ── Badge ── */
    .badge {
      display: inline-flex;
      align-items: center;
      gap: .5rem;
      background: rgba(99,102,241,.15);
      border: 1px solid rgba(99,102,241,.35);
      color: #a5b4fc;
      font-size: .75rem;
      font-weight: 600;
      letter-spacing: .08em;
      text-transform: uppercase;
      padding: .35rem .9rem;
      border-radius: 999px;
    }
    .badge span { width: 7px; height: 7px; border-radius: 50%; background: #6366f1; display: inline-block; animation: pulse 1.8s ease-in-out infinite; }

    @keyframes pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50%       { opacity: .4; transform: scale(.7); }
    }

    /* ── Hero ── */
    .hero { text-align: center; max-width: 680px; }
    .hero h1 {
      font-size: clamp(2.4rem, 6vw, 4rem);
      font-weight: 900;
      line-height: 1.1;
      background: linear-gradient(135deg, #e2e8f0 30%, #6366f1 70%, #10b981);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      background-clip: text;
      margin-bottom: 1rem;
    }
    .hero p { font-size: 1.1rem; color: #94a3b8; line-height: 1.7; }

    .cards {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 1rem;
      width: 100%;
      max-width: 860px;
    }
    .card {
      background: rgba(255,255,255,.04);
      border: 1px solid rgba(255,255,255,.08);
      border-radius: 14px;
      padding: 1.25rem 1.4rem;
      cursor: pointer;
      text-decoration: none;
      color: inherit;
      display: block;
      transition: border-color .25s, transform .25s, box-shadow .25s;
      position: relative;
      overflow: hidden;
    }
    .card::after {
      content: '↗';
      position: absolute;
      top: .9rem; right: 1rem;
      font-size: .85rem;
      color: #475569;
      transition: color .2s, transform .2s;
    }
    .card.post-card::after { content: '▶'; font-size: .7rem; }
    .card:hover {
      border-color: rgba(99,102,241,.5);
      transform: translateY(-3px);
      box-shadow: 0 12px 32px rgba(99,102,241,.15);
    }
    .card:hover::after { color: #a5b4fc; transform: translate(2px,-2px); }
    .card .method {
      font-size: .7rem; font-weight: 700; letter-spacing: .1em;
      padding: .2rem .55rem; border-radius: 5px;
      margin-bottom: .7rem; display: inline-block;
    }
    .get  { background: rgba(16,185,129,.18); color: #34d399; }
    .post { background: rgba(99,102,241,.18); color: #a5b4fc; }
    .card .path { font-family: monospace; font-size: .95rem; color: #e2e8f0; margin-bottom: .4rem; }
    .card .desc { font-size: .82rem; color: #64748b; }

    /* Modal */
    .overlay {
      display: none;
      position: fixed; inset: 0;
      background: rgba(0,0,0,.75);
      backdrop-filter: blur(6px);
      z-index: 100;
      align-items: center;
      justify-content: center;
      padding: 1rem;
    }
    .overlay.open { display: flex; }
    .modal {
      background: #11111f;
      border: 1px solid rgba(255,255,255,.1);
      border-radius: 18px;
      padding: 2rem;
      width: 100%; max-width: 560px;
      animation: slideUp .25s ease;
    }
    @keyframes slideUp {
      from { opacity:0; transform: translateY(20px); }
      to   { opacity:1; transform: translateY(0); }
    }
    .modal-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 1.4rem; }
    .modal-header h2 { font-size: 1.1rem; font-weight: 700; }
    .close-btn { background: none; border: none; color: #64748b; font-size: 1.4rem; cursor: pointer; line-height: 1; transition: color .2s; }
    .close-btn:hover { color: #e2e8f0; }

    .form-group { margin-bottom: 1rem; }
    .form-group label { display: block; font-size: .82rem; color: #94a3b8; margin-bottom: .45rem; }
    .form-group input {
      width: 100%;
      background: rgba(255,255,255,.06);
      border: 1px solid rgba(255,255,255,.12);
      border-radius: 9px;
      padding: .7rem 1rem;
      font-size: .95rem;
      color: #e2e8f0;
      font-family: inherit;
      outline: none;
      transition: border-color .2s;
    }
    .form-group input:focus { border-color: #6366f1; }
    .form-group input::placeholder { color: #334155; }

    .submit-btn {
      width: 100%;
      background: linear-gradient(135deg, #6366f1, #4f46e5);
      border: none; border-radius: 9px;
      padding: .8rem; font-size: 1rem; font-weight: 600;
      color: #fff; cursor: pointer;
      transition: opacity .2s, transform .15s;
      margin-top: .5rem;
    }
    .submit-btn:hover { opacity: .9; transform: translateY(-1px); }
    .submit-btn:disabled { opacity: .5; cursor: not-allowed; transform: none; }

    .result-box {
      margin-top: 1.2rem;
      background: #0d0d17;
      border: 1px solid rgba(255,255,255,.07);
      border-radius: 9px;
      padding: 1rem;
      font-family: monospace;
      font-size: .78rem;
      color: #a5b4fc;
      max-height: 260px;
      overflow-y: auto;
      white-space: pre-wrap;
      word-break: break-all;
      display: none;
    }
    .result-box.visible { display: block; }
    .result-box.error   { color: #f87171; border-color: rgba(248,113,113,.2); }
    .result-box.success { color: #34d399; border-color: rgba(52,211,153,.15); }

    .spinner {
      display: inline-block;
      width: 14px; height: 14px;
      border: 2px solid rgba(255,255,255,.3);
      border-top-color: #fff;
      border-radius: 50%;
      animation: spin .7s linear infinite;
      vertical-align: middle;
      margin-right: 6px;
    }
    @keyframes spin { to { transform: rotate(360deg); } }

    footer {
      position: relative; z-index: 1;
      text-align: center;
      padding: 1.4rem 1rem;
      border-top: 1px solid rgba(255,255,255,.06);
      font-size: .82rem; color: #475569;
    }
    footer a { color: #6366f1; text-decoration: none; font-weight: 600; transition: color .2s; }
    footer a:hover { color: #818cf8; text-decoration: underline; }
  </style>
</head>
<body>
  <main>
    <div class="badge"><span></span> Live &amp; Running</div>

    <div class="hero">
      <h1>PagePulse</h1>
      <p>A production-grade URL audit service. Click any endpoint below to try it live.</p>
    </div>

    <div class="cards">
      <a class="card" href="/healthz" target="_blank" id="card-healthz">
        <span class="method get">GET</span>
        <div class="path">/healthz</div>
        <div class="desc">Service health check</div>
      </a>
      <a class="card" href="/v1/config" target="_blank" id="card-config">
        <span class="method get">GET</span>
        <div class="path">/v1/config</div>
        <div class="desc">Rate-limit &amp; cache config</div>
      </a>
      <a class="card" href="/v1/cache/stats" target="_blank" id="card-cache">
        <span class="method get">GET</span>
        <div class="path">/v1/cache/stats</div>
        <div class="desc">Cache hit/miss statistics</div>
      </a>
      <div class="card post-card" id="card-audit" onclick="openModal()">
        <span class="method post">POST</span>
        <div class="path">/v1/audits</div>
        <div class="desc">Run a live URL audit</div>
      </div>
    </div>
  </main>

  <!-- Audit modal -->
  <div class="overlay" id="overlay" onclick="handleOverlayClick(event)">
    <div class="modal">
      <div class="modal-header">
        <h2>🔍 Run a URL Audit</h2>
        <button class="close-btn" onclick="closeModal()">×</button>
      </div>
      <div class="form-group">
        <label for="audit-url">URL to audit</label>
        <input id="audit-url" type="url" placeholder="https://example.com" />
      </div>
      <button class="submit-btn" id="submit-btn" onclick="runAudit()">Run Audit</button>
      <pre class="result-box" id="result-box"></pre>
    </div>
  </div>

  <footer>
    Built for <a href="https://digitalheroesco.com" target="_blank" rel="noopener noreferrer">Digital Heroes Training Task</a>
  </footer>

  <script>
    function openModal() {
      document.getElementById('overlay').classList.add('open');
      document.getElementById('audit-url').focus();
      document.getElementById('result-box').className = 'result-box';
      document.getElementById('result-box').textContent = '';
      document.getElementById('audit-url').value = '';
    }
    function closeModal() { document.getElementById('overlay').classList.remove('open'); }
    function handleOverlayClick(e) { if (e.target === document.getElementById('overlay')) closeModal(); }
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

    async function runAudit() {
      const url = document.getElementById('audit-url').value.trim();
      if (!url) { showResult('Please enter a URL to audit.', 'error'); return; }

      const btn = document.getElementById('submit-btn');
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span>Running audit…';

      const resultBox = document.getElementById('result-box');
      resultBox.className = 'result-box visible';
      resultBox.textContent = 'Fetching results…';

      try {
        const res = await fetch('/v1/audits', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url })
        });
        const data = await res.json();
        showResult(JSON.stringify(data, null, 2), res.ok ? 'success' : 'error');
      } catch (err) {
        showResult('Network error: ' + err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.innerHTML = 'Run Audit';
      }
    }

    function showResult(text, type) {
      const box = document.getElementById('result-box');
      box.className = 'result-box visible ' + (type || '');
      box.textContent = text;
    }

    document.addEventListener('DOMContentLoaded', () => {
      document.getElementById('audit-url').addEventListener('keydown', e => {
        if (e.key === 'Enter') runAudit();
      });
    });
  </script>
</body>
</html>`);
  });

  app.get("/healthz", (req, res) => {
    res.json({ status: "ok", service: settings.SERVICE_NAME });
  });

  app.get("/v1/config", (req, res) => {
    res.json({
      request_timeout_ms: settings.REQUEST_TIMEOUT_MS,
      max_concurrent_audits: settings.MAX_CONCURRENT_AUDITS,
      cache_ttl_seconds: settings.CACHE_TTL_SECONDS,
      rate_limit_requests: settings.RATE_LIMIT_REQUESTS,
      rate_limit_window_seconds: settings.RATE_LIMIT_WINDOW_SECONDS,
    });
  });

  app.get("/v1/cache/stats", (req, res) => {
    res.json(cache.stats());
  });

  app.post("/v1/audits", async (req, res, next) => {
    try {
      const { url, cache_ttl_seconds: cacheTtlOverride, bypass_cache: bypassCache } =
        req.body ?? {};

      const validatedUrl = validateAuditUrl(url);
      const ttl = cacheTtlOverride ?? settings.CACHE_TTL_SECONDS;

      if (!bypassCache) {
        const cached = cache.get(validatedUrl);
        if (cached !== undefined) {
          logger.info("cache_hit", { url: validatedUrl });
          return res.json({ ...cached, from_cache: true });
        }
      }

      const result = await runAudit(validatedUrl);

      if (ttl > 0) {
        cache.set(validatedUrl, result, ttl);
      }

      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // --- Error handling: structured, sanitized responses ---
  app.use((err, req, res, next) => {
    const requestId = requestContext.getStore()?.requestId ?? "-";

    if (err instanceof PagePulseError) {
      return res.status(err.statusCode).json(errorBody(err.code, err.message, requestId));
    }

    logger.error("unhandled_exception", { path: req.path, error: err.message, stack: err.stack });
    res.status(500).json(errorBody("INTERNAL_ERROR", "An unexpected error occurred.", requestId));
  });

  return app;
}
