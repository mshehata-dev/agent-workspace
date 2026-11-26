# Agent Workspace — System Design & Architecture (C4 Model)

Agent Workspace is a full-stack web environment where users chat with real coding agents (`Claude Code`, `OpenCode`) running inside isolated Docker sandboxes (`OpenSandbox`), inspect live workspace files, and preview running web apps in real time.

This document defines the baseline architecture and planned stretch extensions top-down using the **C4 Model (Levels 1–3)** alongside explicit state machines, failure invariants, and trade-offs.

---

## 1. System Design Goals & Guardrails

- **Control & Streaming (`[Baseline]`):** Multi-chat workspaces backed by PostgreSQL; resilient SSE streaming (`useChat`) with Redis stream resumption across browser reloads; clean mid-tool stop; inline `askUserQuestions` pause/continuation; attachment uploads; live app preview + read-only file explorer.
- **Hardening & Observability (`[Stretch]`):** Control-plane Credential Broker keeping real LLM keys outside containers, per-turn active work duration (excluding question pauses), Anthropic 4-tier token/cost accounting (`input`, `cache_write`, `cache_read`, `output`), warm pool / idle stop, and an `/ops` live sandbox view.
- **Execution Isolation:** Untrusted code executes inside a per-chat non-root Docker container (`node`) with dropped capabilities and strict `/workspace` containment.
- **Durability Over Process Memory:** Messages, turn states, and suspended harness resume coordinates persist in PostgreSQL so API restarts or browser reloads never orphan active work.

---

## 2. C4 Level 1 — System Context

High-level view showing who uses Agent Workspace and which external systems cross the trust boundary.

```text
+----------------------------------+
|     [Person] Developer / User    |
|  Chats, reviews files, previews  |
+----------------+-----------------+
                 |  HTTPS / SSE / WebSocket (HMR)
                 v
+-----------------------------------------------------------------------+
|                [Software System] Agent Workspace                      |
|  Manages chat state, sandbox lifecycle, agent streams, & app preview  |
+------------------+----------------------------------+-----------------+
                   |                                  |
     HTTPS API     | (Real API keys                   | Docker Engine API
     (Messages)    |  never cross into containers)    | (Container lifecycle)
                   v                                  v
+----------------------------------+    +-------------------------------+
|  [External System] Anthropic API |    |  [External System] Docker Host|
|   Claude models & token stream   |    |  Local runtime & networking   |
+----------------------------------+    +-------------------------------+
```

- **Boundary Rule:** User prompts and generated code execute inside sandboxed containers managed via Docker; upstream LLM credentials belong strictly inside the Agent Workspace boundary (`Control Plane`), never inside untrusted sandbox environments.

---

## 3. C4 Level 2 — Container Diagram (HLD)

Deployable runtime and storage containers inside Agent Workspace and how data flows between them.

```text
+-------------------------------------------------------------------------+
| [Container: React 19 + Vite SPA (:5173)]                                |
| AI Elements streaming UI, resizable File explorer, Same-Site <iframe>   |
+---------------------+---------------------------------+-----------------+
                      | REST / SSE (/api proxy)         | HTTP + WS (:3005)
                      | JSON / UIMessage chunks         | Same-Site Preview
                      v                                 v
+-------------------------------------------------------------------------+
| [Container: NestJS Control Plane API (:3005, Node 24)]                  |
| Auth/Broker boundary, Turn orchestration, Sandbox manager, Proxy        |
+---+--------------------+----------------------+--------------------+----+
    |                    |                      |                    |
    | Drizzle SQL        | RESP (Pub/Sub)       | HTTP (:8090)       | HTTP/WS
    | TCP :5433          | TCP :6380            | Lifecycle API      | host.docker.internal
    v                    v                      v                    |
+-------------+   +---------------+   +--------------------+         |
| [Database]  |   | [Stream Store]|   | [OpenSandbox Srv]  |         |
| PostgreSQL  |   | Redis 7       |   | Docker orchestrator|         |
| chats,msgs, |   | resumable-    |   | + egress control   |         |
| turns,sbx   |   | stream buffer |   +---------+----------+         |
+-------------+   +---------------+             |                    |
                                      Spawns 1  |                    |
                                      per chat  v                    v
+-------------------------------------------------------------------------+
| [Container: Per-Chat Sandbox Docker Container (non-root user `node`)]   |
|  · @ai-sdk/harness Bridge (:4000) -> CLI Agents + /workspace files      |
|  · User App Dev Server (:8080)    <- Proxied live into Preview <iframe> |
|  · Egress Policy [Stretch]: allow host.docker.internal:3005, deny 0/0   |
+-------------------------------------------------------------------------+
```

| C4 Container | Technology | Responsibility |
|---|---|---|
| **Web SPA** | React 19, Vite, Tailwind v4, `@ai-sdk/react` | Thin reactive client (`useChat`), pane state, file viewer, same-site preview `<iframe>`. |
| **Control Plane API** | NestJS, TypeScript ESM, Drizzle | Single authoritative owner of state, locks, SSE piping, preview proxying, and credential brokering. |
| **Relational Store** | PostgreSQL 16 | Durable source of truth for chats, `UIMessage` parts, turn telemetry, and sandbox coordinates. |
| **Stream Store** | Redis 7 + `resumable-stream` | Buffers live SSE chunks so browser refreshes mid-answer reconnect cleanly. |
| **Sandbox Orchestrator** | OpenSandbox Server (`docker`) | Provisions isolated containers (`node`, Node 24, `pnpm`, CLIs) with capability drops & PID limits. |
| **Chat Sandbox** | Ephemeral Docker container | Untrusted execution plane: runs agent harness bridges (`:4000`), edits `/workspace`, serves previews (`:8080`). |

---

## 4. C4 Level 3 — Component Diagram & LLD (`NestJS Control Plane`)

Zooming inside the NestJS Control Plane and its direct interaction with the Sandbox Container.

```text
                       (From Web SPA :5173 / Preview <iframe> :3005)
                          |                |                  |
              REST/Files  |     SSE/Stop   |    Preview HTTP  | WS HMR
                          v                v                  v
+----------------------------------------------------------------------------------+
|                       NestJS Control Plane (:3005)                               |
|                                                                                  |
|  +--------------------+    Stop/Fence    +------------------------------------+  |
|  |   ChatsModule      | ---------------> |            TurnsModule             |  |
|  | CRUD & Cascade     |                  | State Machine, 409 Lock, `onStep`  |  |
|  +---------+----------+                  +----+-----------+-------------+-----+  |
|            |                                  |           |             |        |
|            | SQL                              | SSE       | Acquire /   | Auth   |
|            v                                  v           | Files       | Config |
|  +--------------------+   Keep-alive  +---------------+   |             |        |
|  |  DatabaseService   |               | StreamsModule |   |             |        |
|  | Drizzle ORM + PG   |               | (Redis pipe)  |   v             v        |
|  +--------------------+               +---------------+ +------------+ +-------+ |
|                                                         | SandboxMgr | |Harness| |
|  +----------------------------------------------------+ | OpenSandbox| |Auth + | |
|  |           PreviewProxyService                      | | Adapter    | |Broker | |
|  | Referer + aw_preview_chat cookie, Host=localhost   | +-----+------+ +---+---+ |
|  +-------------------------+--------------------------+       |            ^     |
+----------------------------|----------------------------------|------------|-----+
                             | HTTP/WS (:8080)                  | Execd      |
                             | (`Host: localhost`)              | (:4000)    | :3005
                             v                                  v            |
               +---------------------------------------------------------------+
               | OpenSandbox Container: Dev Server (:8080) + Bridge (:4000)    |
               +---------------------------------------------------------------+
```

### 4.1 Relational Data Model (PostgreSQL + Drizzle)
- **`chats`**: Chat metadata (`id`, `title`, `defaultHarness`, `defaultModel`, timestamps).
- **`messages`**: Ordered AI SDK `UIMessage` rows (`id`, `chatId`, `turnId`, `role`, `parts` JSONB, `metadata` JSONB). Preserves `text`, `reasoning`, `file`, and `tool-*` UI parts intact across reloads.
- **`turns`**: Execution audit & telemetry (`id`, `chatId`, `harness`, `model`, `status`, `activeStreamId`, `pendingQuestionJson`, `startedAt`, `pausedAt`, `pausedDurationMs`, `endedAt`, `usageJson`, `errorMessage`). Separating `turns` from `messages` tracks active work duration (`(endedAt - startedAt) - pausedDurationMs`, excluding pause time) and reserves `[Stretch]` 4-tier Anthropic pricing fields (`inputTokens`, `cacheWriteTokens`, `cacheReadTokens`, `outputTokens`, `costUsd`, `byModel`).
- **`sandboxes`**: 1:1 per-chat environment record (`chatId` PK, `containerId`, `status`: `'idle' | 'warm' | 'creating' | 'ready' | 'stopping' | 'stopped' | 'error'`, `previewPort`, `agentSessionId`, `harnessResumeState` JSONB discriminated by `harnessId`, `snapshotKey`, `errorMessage`, `lastActiveAt`).

### 4.2 Core API & Module Surface
- **Chats (`ChatsController`):** `GET /api/chats`, `POST /api/chats`, `GET /api/chats/:id`, `PATCH /api/chats/:id`, `DELETE /api/chats/:id`.
- **Turns & Streams (`TurnsController` / `StreamsController`):** `POST /api/chats/:id/messages`, `POST /api/chats/:id/stop`, `POST /api/chats/:id/answer`, `GET /api/chats/:id/stream`.
- **Sandboxes & Files (`SandboxesController`):** `GET /api/chats/:id/sandbox?verify=true|false`, `POST /api/chats/:id/sandbox/recreate`, `GET /api/chats/:id/files`, `GET /api/chats/:id/files/content?path=...`.
- **Preview Proxy:** `ALL /api/preview/:chatId/*` + root-asset middleware on `:3005` + HTTP `upgrade` WebSocket proxy.
- **Health & Planned Stretch Routes:** `GET /api/health`, `GET /api/harnesses`, `[Stretch] GET /api/ops/sandboxes`, `[Stretch] ALL /api/llm-proxy/:token/*`.

### 4.3 Turn State Machine & Edge-Case Invariants

```text
                      POST /messages
                           |
                           v
                 +--------------------+
                 |  STARTING_SANDBOX  |
                 +---+------------+---+
        POST /stop   |            |   Sandbox + Bridge Ready
      +--------------+            +--------------+
      v                                          v
+-----------+   POST /stop             +-------------------+
|  STOPPED  | <----------------------- |      RUNNING      | <----+
+-----------+                          +---+-----------+---+      |
      ^                                    |           |          | User answers
      |         askUserQuestions invoked   |           | Ends     | (continuation)
      |         +--------------------------+           v          |
      |         |                            +-------------------+ |
      |         v                            | COMPLETED / FAILED| |
      |   +--------------------+             +-------------------+ |
      +---+  WAITING_FOR_USER  |----------------------------------+
          +--------------------+
```

1. **Single Active Turn Lock (`409 Conflict`):** Permits at most one active turn (`STARTING_SANDBOX`, `RUNNING`, or `WAITING_FOR_USER`) per chat; concurrent user prompts return `409`.
2. **Deletion Concurrency Fencing:** `DELETE /api/chats/:id` stops any active turn (`TurnsService.stopActiveTurn`) and destroys the sandbox (`SandboxManager.destroyByChatId`) *before* deleting the database record, preventing orphaned Docker containers or cascade FK errors from in-flight streams.
3. **Immediate SSE Handshake & Keep-Alive:** Emits an immediate `start` frame before cold container startup (~10–25s) plus periodic `: keepalive` SSE comments so `resumable-stream` ACKs quickly and proxies never time out idle connections.
4. **Refresh Mid-Stream (Redis):** Disconnecting detaches only the Express HTTP response writer (`StreamsService.pipeToExpressResponse`); the agent turn continues writing to Redis so `GET /api/chats/:id/stream` resumes cleanly on reload.
5. **Deterministic Bridge Cleanup & Stop Mid-Tool-Call:** Clears any orphaned `@ai-sdk/harness` listener on container port `4000` before cold attach (`EADDRINUSE` prevention). On `POST /stop`, dangling `input-available` / `input-streaming` tool parts finalize to an interrupted terminal state (`output-error`) before saving partial text to PostgreSQL.
6. **Restart-Safe `askUserQuestions` Suspension:** `agentSession.suspendTurn()` persists resume coordinates (`harnessResumeState`) in PostgreSQL and records `pausedAt`, releasing in-memory promises so answering works even across browser reloads *and* NestJS API restarts.
7. **Attachment Staging & Path Containment:** Uploaded files (`<= 10 MB`) stage under `/workspace/.attachments/` inside the sandbox; file-browser reads strictly verify resolved POSIX containment inside `/workspace`.
8. **Sandbox Crash Detection & Context Recovery:** `?verify=true` transitions dead containers explicitly to `error` (`Needs reset`); recreating cleans stale session IDs and injects a bounded conversation summary (`buildPriorContextSummary`) on the next turn.

### 4.4 Preview Proxy Design & Known Trade-offs
1. **Host Normalization:** Docker Desktop routes OpenSandbox ports via `host.docker.internal`; Vite rejects non-`localhost` `Host` headers. The proxy sets `changeOrigin: false` and normalizes `Host` (and WS `Origin`) to `localhost:<port>`.
2. **Same-Site Framing:** Dev previews resolve to `http://<window.location.hostname>:3005/api/preview/:chatId/` (`localhost:5173` → `localhost:3005`), keeping `SameSite=Lax` cookies working inside `<iframe>` in Incognito browsers.
3. **Single-Host Multi-Tab Trade-off:** Nested root-relative imports (`/src/App.tsx`) lacking `/api/preview/:chatId/` in `Referer` resolve via the `aw_preview_chat` cookie (`Path=/`). On a single host `:3005`, concurrent previews in separate tabs overwrite that cookie—a conscious local-dev trade-off whose cloud/production fix is wildcard subdomain isolation (`<chatId>.preview.<domain>`).
4. **Theme-Synced Waiting Card:** When port `8080` is not listening, iframe document navigations return a styled theme-synced waiting card instead of raw `502` JSON.

---

## 5. Stretch Extensibility Seams & Verification Strategy

| Planned `[Stretch]` Capability | Prepared C4 Seam |
|---|---|
| **Keys Never Enter Sandbox (`★★★`)** | `HarnessAuthService` swaps env keys for `/api/llm-proxy/:scopedToken` + OpenSandbox `[egress]` allowlisting `host.docker.internal:3005` and denying `0.0.0.0/0`. |
| **Fast First Reply (`★★★`)** | `SandboxStatus` `'warm'` + `SandboxManager.acquire()` allow pre-warmed pool allocation and typing pre-warm. |
| **Idle Stop & Seamless Resume (`★★★`)** | `sandboxes.lastActiveAt` and `snapshotKey` support idle sweeps and S3/MinIO workspace restore without schema changes. |
| **Tokens, Cost & Active Timer (`★★` + `★`)** | `turns` timestamps (`pausedDurationMs`) and 4-tier `usageJson` compute net work time and exact Anthropic model cost. |
| **3+ Harnesses Mid-Project (`★★`)** | `HARNESS_CATALOG` + `harnessId`-keyed `harnessResumeState` let users switch harnesses while keeping `/workspace`. |
| **Ops Admin View (`★`)** | Control-plane tables already expose status, age, active turn, and usage cost for `/ops`. |
| **Multi-Replica Scaling (`★★`)** | In-memory maps (`activeTurnsByChat`, `activeSessions`) stay isolated inside two services; multi-replica deployment externalizes aborts to Redis Pub/Sub and preview routing to subdomains. |

**Verification Alongside Every Commit (`vitest` + Playwright):** Every stage ships with targeted unit and NestJS integration tests covering `409` turn locks, `DELETE` fencing, mid-tool stop cleanup, question timing exclusion, proxy resolution, and end-to-end live browser checks.
