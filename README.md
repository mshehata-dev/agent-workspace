# Agent Workspace

A full-stack coding agent workspace built with React 19, NestJS, AI SDK v7 (`@ai-sdk/harness`), PostgreSQL, Redis, and isolated Docker sandboxes via OpenSandbox.

Chat with `Claude Code` or `OpenCode`, watch reasoning and tool calls stream in real time, answer inline agent questions, inspect workspace files, and preview generated apps live.

---

## Quick Start

### Prerequisites
- **Docker** (with Compose v2) and an **`ANTHROPIC_API_KEY`**
- **For local dev (`pnpm dev`) only:** Node.js `>= 24` (`.nvmrc` = `24`) and `pnpm@9.1.0`

### 1. Environment
```bash
cp .env.example .env
# Add your ANTHROPIC_API_KEY=sk-ant-... inside .env (never committed or baked into images)
```

### 2a. Run Everything in Docker (Production Mode)
```bash
docker compose -f docker-compose.prod.yml up -d --build
# or: pnpm docker:prod
```
- **Web UI:** http://localhost:5173 (Nginx serving the production React app + SSE-safe `/api/` proxy)
- **API & Preview Proxy:** http://localhost:3005/api/health (runs PostgreSQL migrations automatically on boot)
- **Stop:** `docker compose -f docker-compose.prod.yml down`

### 2b. Run Locally in Dev Mode
```bash
docker compose up -d          # Starts Postgres (:5433), Redis (:6380), OpenSandbox (:8090) & sandbox image
pnpm install --frozen-lockfile
pnpm dev                      # Starts NestJS API (:3005) + Vite Web (:5173)
```

### Verification Commands
```bash
pnpm typecheck                # Typechecks shared, api, and web
pnpm build                    # Builds all workspace packages
pnpm test                     # Runs 23 Vitest files (99 unit + Postgres/Redis integration tests)
pnpm bench:sandbox            # Benchmarks OpenSandbox cold boot, warm check, and reconnect latency
```

---

## Architecture & Engineering Approach

I designed and built the system bottom-up before integrating the full stack:
1. **Architecture Design First:** Mapped trust boundaries, turn states, and failure invariants up front in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
2. **Isolated Component Validation:** Tested `@ai-sdk/harness` session lifecycles, `OpenSandbox` networking, Redis `resumable-stream`, and Vite preview proxying independently with targeted tests before wiring them together.
3. **Incremental Delivery:** Assembled the backend control plane, frontend workspace, edge-case handling, and production Docker Compose setup across small, feature-focused commits.

```text
  Browser (React 19 + AI Elements, :5173)
     ├── REST / SSE (/api/chats/*) ────────► Nginx (:5173 prod) / Vite (:5173 dev)
     └── Preview <iframe> + WS HMR (:3005) ──────────┐
                                                     ▼
                                        NestJS Control Plane (:3005)
                                        ├── Chats / Turns / Harness Auth
                                        ├── PreviewProxyService (HTTP + WS HMR)
                                        └── SandboxManager (Warm pool + lifecycle)
                                           │           │              │
                                      Postgres      Redis 7       OpenSandbox
                                      (:5433)       (:6380)       Server (:8090)
                                    chats, msgs,  resumable          │
                                    turns, state   streams           ▼
                                                       Per-Chat Sandbox (non-root `node`)
                                                       ├── Harness Bridge (:4000) + CLIs
                                                       └── App Server (:8080) & /workspace
```

---

## Scope Delivered

### Baseline Must-Haves (All Complete)
- **Chats & Persistence:** Create, open, rename, and delete chats in PostgreSQL with per-chat agent harness and model selection; browser reloads and API restarts lose nothing.
- **Streaming & Clean Stop:** Streams text, reasoning, and collapsible tool calls via AI Elements; clicking Stop aborts safely, resolves dangling tools cleanly, preserves partial output, and unlocks follow-up messages within `500 ms`.
- **Resumable Streams (Redis):** Refreshing mid-answer reconnects seamlessly to the active stream via `resumable-stream` with SSE keepalives during container startup.
- **Inline Agent Questions (`askUserQuestions`):** Suspends execution cleanly (`WAITING_FOR_USER`), persists state across reloads and API restarts, and resumes the exact agent turn once answered.
- **Harnesses & Isolated Sandboxes:** Runs `Claude Code` and `OpenCode` inside per-chat non-root OpenSandbox containers, preserves session context across follow-ups, and recovers cleanly with conversation context if a container resets.
- **Workspace Panel & Smart Preview:** Resizable file explorer with search and syntax-highlighted viewer, file/image attachments, and Smart Preview (live `:8080` app proxy with Vite HMR WebSockets, static HTML fallback, document preview for `.md`/`.txt`/`.svg`/`.json`, and theme-synced waiting cards).

### Selected Stretch Goals (Focused Depth)
1. **Fast First Reply:** Prebuilt Node 24 image (`docker/sandbox/Dockerfile`) with pre-installed CLIs and pre-baked harness bridge artifacts (`prebake-harnesses.mjs`), paired with a warm standby pool that claims healthy containers in `~12 ms` and replenishes asynchronously.
2. **Tokens & Cost Accounting:** Per-step usage normalization separating uncached input (`noCacheTokens`) from cache reads/writes, tiered Anthropic pricing (including Haiku 5.5's `<= 100k` vs `> 100k` per-step rate tier), a per-turn breakdown hover card, and a running chat cost badge in the header.
3. **Active Work Duration:** Net active duration (`"Worked for 1m 12s"`) excluding human wait time while paused on `askUserQuestions`, handled consistently across completed, stopped, and resumed turns.

*Additional stretch areas (host-side LLM credential proxy, idle S3/MinIO snapshotting, extra harnesses, and `/ops`) were intentionally kept out of scope to ensure high reliability and depth across the baseline and the three goals above—see [DECISIONS.md](DECISIONS.md).*

---

## Numbers

Measured locally on macOS Docker Desktop (`agent-workspace-sandbox:latest`, `claude-haiku-5-5`).

| Measurement | Result | How Measured |
|---|---|---|
| **Cold `Sandbox.create` → Healthy** | **`701 ms`** median *(845 / 701 / 692 ms)* | `pnpm bench:sandbox` (3 runs against OpenSandbox `:8090`) |
| **Warm Pool Claim (`isHealthy`)** | **`12 ms`** median *(12 / 10 / 16 ms)* | `pnpm bench:sandbox` against running warm container |
| **Bridge Pre-bake Verification** | **`217 ms`** median *(221 / 217 / 216 ms)* | `pnpm bench:sandbox` verifying pre-baked harness artifacts |
| **Sandbox Reconnect (`connect` + health)** | **`40 ms`** median *(37 / 52 / 40 ms)* | `pnpm bench:sandbox` simulating follow-up turn attach |
| **Minimal Turn (`"Reply OK"`)** | **`5 s`** total active time | Live Claude Code (`claude-haiku-5-5`) run on warm sandbox |
| **Full App Build Duration** | **`73.2 s – 97.7 s`** *(first step persist: `28.5–36.4 s`)* | Persisted Postgres `turns` active time across 3 full-app builds |
| **Cost per Full App Build (`Haiku 5.5`)** | **`$0.0089 – $0.0099`** (`10–12` in, `86k–112k` read, `28k–30k` write, `9k–10k` out) | Persisted Postgres `turns.usage_json` under Anthropic tiered pricing |

*TTFT note:* On `POST /api/chats/:id/messages`, the API flushes `{ type: "start" }` immediately before awaiting sandbox acquisition, while Postgres stores turn `startedAt` and `endedAt` (not a separate `firstTokenAt` timestamp); minimal warm-sandbox replies completed end-to-end in `~5 s`.

---

## How I Used AI

I used AI coding assistants as a force multiplier across the project while keeping architecture, product judgment, and final quality human-driven:

- **Architecture & Proof-of-Concepts First:** Used AI to explore design trade-offs, map out the C4 boundaries ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)), and validate the core building blocks (`OpenSandbox` lifecycle, `@ai-sdk/harness` session resume, Redis stream reconnection, and preview proxying) in isolation before assembling the full application.
- **Accelerated Implementation:** Once interfaces and schemas were locked in, AI helped move quickly through NestJS modules, Drizzle migrations, shadcn / AI Elements UI components, Vitest suites, and Docker packaging across small, focused commits.
- **Where Human Judgment Mattered Most:** AI speeds up implementation, while reliability and polish came from hands-on verification—checking SDK token/cache accounting against Anthropic's live pricing tiers, refining the workspace preview UX so non-web files render cleanly instead of waiting on a dev server, and validating edge cases (mid-tool stops, reloads during agent questions, and clean Docker Compose startup) end to end in a real browser.
