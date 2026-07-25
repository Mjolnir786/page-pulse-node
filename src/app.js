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
      <a class="card" href="/architecture" target="_blank" id="card-arch">
        <span class="method get" style="background: rgba(236,72,153,.18); color: #f472b6;">TASK B</span>
        <div class="path">/architecture</div>
        <div class="desc">High-Scale System Architecture &amp; TDR</div>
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

  app.get("/architecture", (req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>PagePulse – Task B High-Scale Architecture</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;600;700;900&family=Fira+Code:wght@400;600&display=swap" rel="stylesheet" />
  <script src="https://cdn.jsdelivr.net/npm/mermaid@10/dist/mermaid.min.js"></script>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Inter', sans-serif;
      background: #0a0a0f;
      color: #e2e8f0;
      line-height: 1.65;
      padding: 0;
      margin: 0;
    }
    header {
      background: rgba(17, 17, 31, 0.8);
      backdrop-filter: blur(10px);
      border-bottom: 1px solid rgba(255,255,255,.08);
      position: sticky; top: 0; z-index: 10;
      padding: 1rem 2rem;
      display: flex; justify-content: space-between; align-items: center;
    }
    header h1 { font-size: 1.2rem; font-weight: 700; color: #a5b4fc; }
    header a.back-link { color: #94a3b8; text-decoration: none; font-size: .85rem; font-weight: 600; }
    header a.back-link:hover { color: #6366f1; }

    .container {
      max-width: 1000px;
      margin: 2.5rem auto;
      padding: 0 1.5rem;
    }

    .badge {
      display: inline-block;
      background: rgba(236,72,153,.15);
      border: 1px solid rgba(236,72,153,.35);
      color: #f472b6;
      font-size: .75rem; font-weight: 700;
      letter-spacing: .08em; text-transform: uppercase;
      padding: .3rem .8rem; border-radius: 999px; margin-bottom: 1rem;
    }

    h1.title { font-size: 2.5rem; font-weight: 900; margin-bottom: 1rem; color: #f8fafc; }
    p.lead { font-size: 1.1rem; color: #94a3b8; margin-bottom: 2.5rem; }

    h2 { font-size: 1.5rem; color: #a5b4fc; margin: 2.5rem 0 1rem; padding-bottom: .4rem; border-bottom: 1px solid rgba(255,255,255,.08); }
    h3 { font-size: 1.15rem; color: #cbd5e1; margin: 1.8rem 0 .8rem; }

    p, li { color: #94a3b8; font-size: .95rem; margin-bottom: .8rem; }
    ul { padding-left: 1.4rem; }

    .diagram-box {
      background: #11111f;
      border: 1px solid rgba(255,255,255,.08);
      border-radius: 14px;
      padding: 1.5rem;
      margin: 1.5rem 0;
      overflow-x: auto;
      display: flex; justify-content: center;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      margin: 1.5rem 0;
      background: rgba(255,255,255,.02);
      border-radius: 10px;
      overflow: hidden;
      border: 1px solid rgba(255,255,255,.08);
    }
    th, td { padding: .85rem 1rem; text-align: left; font-size: .88rem; }
    th { background: rgba(99,102,241,.12); color: #cbd5e1; font-weight: 600; border-bottom: 1px solid rgba(255,255,255,.08); }
    td { border-bottom: 1px solid rgba(255,255,255,.05); color: #94a3b8; }
    tr:last-child td { border-bottom: none; }

    code { font-family: 'Fira Code', monospace; background: rgba(99,102,241,.12); color: #a5b4fc; padding: .15rem .4rem; border-radius: 4px; font-size: .85rem; }

    .callout {
      background: rgba(99,102,241,.08);
      border-left: 4px solid #6366f1;
      padding: 1.2rem;
      border-radius: 0 10px 10px 0;
      margin: 1.5rem 0;
    }
    .callout h4 { color: #a5b4fc; margin-bottom: .4rem; font-size: .95rem; }
    .callout p { margin: 0; font-size: .9rem; }

    footer {
      text-align: center;
      padding: 2rem 1rem;
      border-top: 1px solid rgba(255,255,255,.06);
      font-size: .85rem; color: #475569;
      margin-top: 4rem;
    }
    footer a { color: #6366f1; text-decoration: none; font-weight: 600; }
    footer a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <header>
    <h1>PagePulse</h1>
    <a href="/" class="back-link">← Back to Live Demo</a>
  </header>

  <div class="container">
    <div class="badge">TASK B - ARCHITECTURE SPECIFICATION</div>
    <h1 class="title">Designing PagePulse for Scale</h1>
    <p class="lead">System design blueprint for handling 10,000+ daily audits, 500 concurrent request bursts, and strict SLAs.</p>

    <h2>1. System Architecture &amp; Data Flow</h2>
    <p>To support high concurrency and isolate burst traffic from backend execution workers, PagePulse decouples synchronous HTTP intake from asynchronous audit processing using an event-driven queueing pattern.</p>

    <div class="diagram-box">
      <pre class="mermaid">
flowchart TD
    Client([Client / API Consumer]) -->|HTTP POST /v1/audits| LB[Cloud Load Balancer / Ingress]
    LB --> Gateways[API Gateway / Ingress Cluster - Express.js]
    
    subgraph Edge & Validation Layer
        Gateways -->|1. Check Rate Limit| RedisCache[(Redis Cluster)]
        Gateways -->|2. Check Cache Hit| RedisCache
    end
    
    Gateways -->|Cache Hit: Return Immediate JSON| Client
    
    subgraph Asynchronous Execution Layer
        Gateways -->|Cache Miss: Enqueue Task| Queue[Redis / BullMQ Queue]
        Queue --> Worker1[Audit Worker Node 1]
        Queue --> Worker2[Audit Worker Node 2]
        Queue --> WorkerN[Audit Worker Node N - Auto-scaled]
    end

    subgraph Downstream Audit Target
        Worker1 -->|HTTP/HTTPS Audit| ExternalTarget[Target Website / URL]
        Worker2 -->|HTTP/HTTPS Audit| ExternalTarget
        WorkerN -->|HTTP/HTTPS Audit| ExternalTarget
    end

    subgraph Persistence & Telemetry Layer
        Worker1 -->|Write Result & Set Cache| RedisCache
        Worker1 -->|Persist Audit Record & Metrics| DB[(PostgreSQL Primary/Replica)]
    end
      </pre>
    </div>

    <h3>Component Summary</h3>
    <ul>
      <li><strong>Ingress &amp; Rate Limiting:</strong> Ingress gateway handles request validation and enforces per-client sliding window rate limits via Redis.</li>
      <li><strong>Distributed Caching &amp; Coalescing:</strong> Prevents redundant fetches using a single-flight mutex lock in Redis.</li>
      <li><strong>Worker Queue (BullMQ + Redis):</strong> Absorbs 500-request burst spikes and manages task allocation across dynamic auto-scaling worker nodes.</li>
      <li><strong>PostgreSQL Telemetry Store:</strong> Persists execution history, performance audit metrics, and analytical records.</li>
    </ul>

    <h2>2. Technology Decision Record (TDR)</h2>
    <table>
      <thead>
        <tr>
          <th>Component</th>
          <th>Chosen Technology</th>
          <th>Rejected Alternative</th>
          <th>Key Rationale</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>Work Queue</strong></td>
          <td><code>BullMQ + Redis</code></td>
          <td>Apache Kafka</td>
          <td>Sub-millisecond job scheduling with zero operational overhead; Kafka adds unnecessary cluster &amp; partition complexity for task queueing.</td>
        </tr>
        <tr>
          <td><strong>Cache &amp; State</strong></td>
          <td><code>Redis Cluster v7+</code></td>
          <td>Memcached</td>
          <td>Redis provides atomic Lua scripts, Pub/Sub channels for single-flight locking, and rich data structures missing in Memcached.</td>
        </tr>
        <tr>
          <td><strong>Primary Database</strong></td>
          <td><code>PostgreSQL v16+</code></td>
          <td>MongoDB</td>
          <td>ACID multi-document guarantees combined with JSONB support for audit telemetry logs without schema drift risk.</td>
        </tr>
        <tr>
          <td><strong>Worker Runtime</strong></td>
          <td><code>Node.js + Undici</code></td>
          <td>Puppeteer / Selenium</td>
          <td>Non-blocking socket pooling (~50MB RAM per worker) vs ~200MB+ per browser tab; dramatically higher audit throughput per dollar.</td>
        </tr>
      </tbody>
    </table>

    <h2>3. Failure Mode Analysis</h2>
    <div class="callout">
      <h4>1. Downstream Target Tarpit / Slowloris Attack</h4>
      <p><strong>Impact:</strong> Target website holds HTTP connection open indefinitely or streams response at 1 byte/sec, consuming worker sockets.<br>
      <strong>Mitigation:</strong> Enforce strict socket timeouts (2s connect, 5s total execution), combined with a host-level Circuit Breaker in Redis that opens after 5 consecutive failures.</p>
    </div>

    <div class="callout">
      <h4>2. Cache Stampede (Thundering Herd)</h4>
      <p><strong>Impact:</strong> Viral URL audit expires and 500 requests hit simultaneously for the un-cached URL.<br>
      <strong>Mitigation:</strong> First request acquires a Redis distributed Mutex lock (<code>SET url:lock NX EX 10</code>). Subsequent requests wait on a Redis Pub/Sub channel for the single result.</p>
    </div>

    <div class="callout">
      <h4>3. Queue Backpressure &amp; Buffer Bloat</h4>
      <p><strong>Impact:</strong> Sudden spike exceeding worker capacity causes queue depth growth and breaches customer SLAs.<br>
      <strong>Mitigation:</strong> HPA autoscales worker pods based on <code>bullmq_queue_depth</code> metric. Ingress returns HTTP 429 / 503 with <code>Retry-After</code> if queue depth > 2,000.</p>
    </div>

    <h2>4. Observability &amp; Rollback Plan</h2>
    <h3>Key SLO Targets &amp; Alert Matrix</h3>
    <table>
      <thead>
        <tr>
          <th>Metric Name</th>
          <th>SLO / Alert Threshold</th>
          <th>Severity</th>
          <th>Automated Action</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><code>http_requests_5xx_ratio</code></td>
          <td>&gt; 1.0% over 2 min</td>
          <td><span style="color:#ef4444; font-weight:700;">Critical</span></td>
          <td>PagerDuty trigger + Automated Blue/Green Rollback</td>
        </tr>
        <tr>
          <td><code>bullmq_queue_depth</code></td>
          <td>&gt; 1,000 jobs over 3 min</td>
          <td><span style="color:#f59e0b; font-weight:700;">Warning</span></td>
          <td>Autoscale worker pod count via Kubernetes HPA</td>
        </tr>
        <tr>
          <td><code>audit_p95_duration_seconds</code></td>
          <td>&gt; 3.5 seconds</td>
          <td><span style="color:#f59e0b; font-weight:700;">Warning</span></td>
          <td>Inspect worker socket pool concurrency</td>
        </tr>
      </tbody>
    </table>

    <h3>Deployment &amp; Rollback Mechanics</h3>
    <p>All production deployments use a <strong>Blue/Green rollout</strong> with automated canary testing:</p>
    <ul>
      <li>10% traffic shifted to Green cluster for 5 minutes of automated health probing.</li>
      <li>If <code>5xx</code> error rate exceeds 0.5% during canary phase, traffic instantly shifts back 100% to Blue cluster in &lt; 5 seconds.</li>
    </ul>

  </div>

  <footer>
    Built for <a href="https://digitalheroesco.com" target="_blank" rel="noopener noreferrer">Digital Heroes Training Task</a>
  </footer>

  <script>
    mermaid.initialize({ startOnLoad: true, theme: 'dark' });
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
