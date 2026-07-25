# PagePulse - High-Scale Architecture Specification (Task B)

This document details the production system architecture for **PagePulse** designed to scale up to **10,000+ audits per day**, handle **burst spikes of 500 concurrent audit requests**, and enforce strict customer-facing **Service Level Agreements (SLAs)** on latency and availability.

---

## 1. System Architecture & Data Flow

### 1.1 High-Level Component Topology

To support high concurrency and isolate spike traffic from backend workers, the system decouples synchronous HTTP request intake from asynchronous audit execution using an event-driven queueing pattern.

```mermaid
flowchart TD
    Client([Client / API Consumer]) -->|HTTP POST /v1/audits| LB[Cloud Load Balancer / CDN]
    LB --> Gateways[API Gateway / Ingress Cluster - Express.js]
    
    subgraph Edge & Validation Layer
        Gateways -->|1. Check Rate Limit| RedisCache[(Redis Cluster)]
        Gateways -->|2. Check Cache Hit| RedisCache
    end
    
    Gateways -->|Cache Hit: Return Immediate JSON| Client
    
    subgraph Asynchronous Execution Layer
        Gateways -->|Cache Miss: Enqueue Task| Queue[Redis / BullMQ Queue]
        Queue --> Worker1[Audit Worker 1 Node]
        Queue --> Worker2[Audit Worker 2 Node]
        Queue --> WorkerN[Audit Worker N Node (Auto-scaled)]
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
```

---

### 1.2 Data Flow & Lifecycle of an Audit Request

1. **Ingress & Rate Limiting**:
   - The incoming request `POST /v1/audits` passes through the API Gateway.
   - The Gateway executes sliding-window rate limiting using Redis (`INCRBY` + `EXPIRE`).
   - If the rate limit is exceeded, HTTP `429 Too Many Requests` is returned immediately.

2. **Single-Flight Cache Lookup**:
   - The Gateway checks Redis for a cached result using `url_hash(url)`.
   - **Cache Hit**: Returns HTTP `200 OK` with header `X-Cache: HIT` (< 10ms SLA).
   - **Cache Miss**: Checks if a job for the same URL is already actively processing in the queue (Cache Stampede Prevention). If pending, the Gateway subscribes to a Redis Pub/Sub channel for that URL hash and waits up to `REQUEST_TIMEOUT_MS`.

3. **Asynchronous Task Queueing**:
   - If no job is active, the Gateway pushes an audit payload onto the **BullMQ Audit Queue**.
   - The client receives an HTTP response as soon as worker execution finishes (synchronous-over-async pattern via Redis Pub/Sub wait or WebSockets for streaming).

4. **Worker Execution & Circuit Breaking**:
   - An available audit worker picks up the job.
   - The worker checks the target domain's **Circuit Breaker** status (stored in Redis). If open (downstream failing/tarpit), the job fails fast with a fallback error.
   - The worker executes an isolated fetch with strict timeouts (DNS: 2s, Connect: 3s, Response: 5s).

5. **Persistence & Cache Write**:
   - The worker writes the result to Redis (`SET url_hash result EX ttl_seconds`).
   - The worker logs telemetry to PostgreSQL asynchronously.
   - Publishes completion to Redis channel to unblock waiting Gateway connections.

---

### 1.3 Queueing Strategy & State Management

| State Category | Component | Purpose | Retention / Lifetime |
| :--- | :--- | :--- | :--- |
| **Volatile Cache** | Redis Cluster | Key-value store for audit responses | Configurable TTL (Default: 300s) |
| **Work Queue** | BullMQ (Redis) | Priority FIFO queue for burst buffering | Short-lived (evicted on completion) |
| **Rate Limit State** | Redis Cluster | Sliding window counters per IP/API Key | Window duration (Default: 60s) |
| **Circuit Breakers** | Redis Cluster | Domain failure state & sliding error window | 60s open window |
| **Persistent Data** | PostgreSQL DB | Historical audit records, tenant analytics | Permanent / Cold Storage |

---

## 2. Technology Decision Record (TDR)

### 2.1 Message Queue: BullMQ + Redis
* **Chosen Solution**: **BullMQ** running on a high-availability **Redis Cluster**.
* **Rationale**:
  - Provides sub-millisecond job scheduling latency and zero-overhead setup for Node.js.
  - Supports native rate limiting, concurrency throttling, priority queues, and delayed jobs out of the box.
  - Built-in dead-letter queues (DLQ) for failed job retries.
* **Alternative Rejected**: **Apache Kafka**
  - *Why Rejected*: Excessive operational complexity (ZooKeeper/KRaft cluster, topic partition management, consumer group rebalancing) for 10,000 audits/day scale. Kafka is optimized for multi-consumer event streaming, whereas PagePulse requires point-to-point task queueing.

---

### 2.2 In-Memory Data Store: Redis Cluster
* **Chosen Solution**: **Redis (v7+) in Multi-AZ Cluster Mode** with read replicas.
* **Rationale**:
  - Unifies caching, rate-limiting, job queue storage, and Pub/Sub event distribution in a single high-throughput engine.
  - Atomic Lua scripts prevent race conditions in sliding-window rate limiters and single-flight locks.
* **Alternative Rejected**: **Memcached**
  - *Why Rejected*: Memcached is a pure key-value memory store without support for complex data structures (hashes, sorted sets), Pub/Sub, persistence, or queuing capabilities.

---

### 2.3 Primary Database: PostgreSQL
* **Chosen Solution**: **PostgreSQL (v16+) with Connection Pooling (PgBouncer)**.
* **Rationale**:
  - Rich JSONB support for dynamic audit result payloads combined with relational schema guarantees for customer billing, API keys, and access control.
  - Excellent indexing capabilities (BRIN/GIN) for query analytics over millions of audit log records.
* **Alternative Rejected**: **MongoDB / NoSQL**
  - *Why Rejected*: Lacks ACID multi-document transaction guarantees out of the box without performance trade-offs; relational schema features in PostgreSQL avoid state corruption across tenants.

---

### 2.4 Worker Audit Engine: Node.js + Undici HTTP Client
* **Chosen Solution**: **Node.js (v20+ LTS) with `undici` / native Fetch pool**.
* **Rationale**:
  - Non-blocking I/O model handles thousands of pending socket connections per node with minimal RAM footprint (~50MB per instance).
  - High HTTP client throughput with connection pooling (`Keep-Alive`) and custom socket parsing.
* **Alternative Rejected**: **Headless Chrome (Puppeteer / Playwright)**
  - *Why Rejected*: Spawning headless browser instances consumes ~150-300MB RAM per audit and takes 2-4 seconds per boot. Highly inefficient for HTTP status, header, and light performance audits at 500-burst scale.

---

## 3. Failure Mode Analysis

| Failure Mode | Root Cause | Impact | Mitigation Strategy |
| :--- | :--- | :--- | :--- |
| **1. Downstream Target Tarpit / Slowloris** | External site deliberately holds connection open or sends data at 1 byte/sec. | Worker thread pool starvation, memory leak, HTTP socket depletion. | **Strict Socket Timeouts & Isolation Worker Pool**:<br>• Hard deadline timeout (5s overall max).<br>• Socket idle timeout (2s inactivity abort).<br>• Circuit breaker pattern per target hostname (opens after 5 consecutive failures). |
| **2. Cache Stampede (Thundering Herd)** | Viral URL burst occurs immediately after cache eviction; 500 requests hit simultaneously for un-cached URL. | Backend request flood, worker queue exhaustion, duplicate external audits. | **Single-Flight Lock (Mutex)**:<br>• First request acquires a Redis distributed lock (`SET url:lock NX EX 10`).<br>• Subsequent 499 requests wait on a Redis Pub/Sub channel for the single result.<br>• Stale-While-Revalidate caching pattern serves grace-period cache while background worker updates. |
| **3. Queue Backpressure & Buffer Bloat** | Spike exceeding 500 requests overwhelms worker capacity during target network degradation. | Exponential queue growth, memory exhaustion on Redis, breached customer SLA. | **Adaptive Rate Limiting & HPA Auto-scaling**:<br>• Kubernetes Horizontal Pod Autoscaler (HPA) scales workers dynamically based on `bullmq_queue_depth` metric.<br>• Ingress layer returns HTTP `429 / 503` with `Retry-After` header when queue depth exceeds safety threshold (> 2,000 pending).<br>• Exponential backoff retries with jitter moved to Dead-Letter Queue (DLQ). |

---

## 4. Observability & Rollback Plan

### 4.1 Key SLI / SLO Metrics & Alerting Rules

```
                        +---------------------------------------+
                        |      Prometheus & Grafana Stack       |
                        +---------------------------------------+
                                            ^
                                            | Scrapes /metrics
    +-----------------------+   +-----------+-----------+   +-----------------------+
    |  API Ingress Gateways |   |  BullMQ Worker Nodes  |   |     Redis Cluster     |
    +-----------------------+   +-----------------------+   +-----------------------+
```

#### Core Service Level Objectives (SLOs):
1. **Availability**: 99.9% successful HTTP responses (`2xx` or valid client `4xx`).
2. **P95 Latency (Cached)**: < 20ms.
3. **P95 Latency (Uncached Audit)**: < 3,500ms.
4. **Error Budget**: < 0.1% unhandled system exceptions (`5xx`).

#### Alert Rules Matrix:

| Metric Name | Threshold | Condition Duration | Severity | Action Taken |
| :--- | :--- | :--- | :--- | :--- |
| `http_requests_5xx_ratio` | > 1.0% | 2 minutes | **Critical** | PagerDuty trigger + Auto-Rollback check |
| `bullmq_queue_depth` | > 1,000 jobs | 3 minutes | **Warning** | HPA autoscale + Slack notification |
| `audit_p95_duration_seconds` | > 5.0s | 5 minutes | **Warning** | Worker concurrency inspection |
| `redis_memory_used_bytes` | > 85% capacity | 1 minute | **Critical** | Eviction policy trigger / Redis node scale |

---

### 4.2 Deployment & Automated Rollback Strategy

```mermaid
gitGraph
   commit id: "v1.0.0 (Production)"
   branch feature/canary
   checkout feature/canary
   commit id: "v1.1.0-rc1"
   checkout main
   merge feature/canary id: "Deploy Blue/Green Canary (10% Traffic)"
   commit id: "Automated Health Checks (5 mins)"
   commit id: "Promote 100% Traffic to v1.1.0"
```

1. **Deployment Architecture**:
   - **Blue/Green Deployment pattern** using Kubernetes / AWS ECS target groups.
   - Traffic shifted gradually: 10% Canary -> 50% -> 100% over a 10-minute window.

2. **Automated Rollback Triggers**:
   - If Canary environment `http_requests_5xx_ratio` exceeds **0.5%** during rollout, the ingress traffic router automatically shifts **100% traffic back to Blue environment** in < 5 seconds.
   - If P99 latency degrades by > 50% compared to baseline, rollback triggers immediately.
   - Zero database migrations are executed destructive-first; DB schema changes always follow Expand/Contract (Additive -> Backfill -> Deprecate) pattern.

---

*Document prepared for Digital Heroes SDE Qualification Task B.*
