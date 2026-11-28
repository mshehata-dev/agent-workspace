# Engineering Decisions & Trade-Offs (One-Page Summary)

## Architecture & Build Methodology

Before building features, I designed the C4 boundaries ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)), validated core integrations (`@ai-sdk/harness` session lifecycle, OpenSandbox port routing, Redis `resumable-stream`) through isolated POCs and integration tests, and assembled the system across small feature commits.

---

## Key Trade-Offs

1. **Pre-Baked Bridge Image + Warm Standby Pool vs. On-Demand Cold Boot**
   - **Decision:** Pre-install CLIs and `@ai-sdk/harness` bridge artifacts during `docker build` (`prebake-harnesses.mjs`) and keep one warm standby container ready (`SANDBOX_WARM_POOL_SIZE=1`).
   - **Trade-off:** Keeps one idle container running in the background to drop warm claim checks to `~12 ms` (and cold container creation to `~701 ms`) while avoiding 15–20 s of cold `pnpm install` on the first turn.

2. **Direct Host Port Proxying + `aw_preview_chat` Cookie vs. Wildcard Subdomain Routing**
   - **Decision:** Resolve container preview ports via OpenSandbox's direct host-mapped endpoint (`getDirectPortEndpoint`) instead of `/proxy` (which strips `Host` headers and triggers Vite host-check blocks). `PreviewProxyService` normalizes `Host`/`Origin` to `localhost:8080`, proxies WebSocket HMR, and maps root assets (`/@vite/client`, `/src/*`) via `Referer` + `aw_preview_chat` cookie on `:3005`.
   - **Trade-off:** Works out of the box on `localhost` (including Incognito `SameSite=Lax` iframes), with the known constraint that concurrent live previews on `:3005` share one cookie—solved in multi-tenant production via `<chatId>.preview.<domain>` subdomains.

3. **Separate `docker-compose.prod.yml` (`include`) vs. Overwriting `docker-compose.yml`**
   - **Decision:** Keep `docker-compose.yml` focused on infra (`postgres`, `redis`, `opensandbox`, `sandbox-image`) matching `pnpm dev`, and layer production `api` + `web` (Nginx on `:5173`) in `docker-compose.prod.yml`.
   - **Trade-off:** Preserves conflict-free local development while giving clean-machine evaluators a single-command production startup (`pnpm docker:prod`).

4. **Deterministic Per-Step Pricing vs. Raw Provider Cost Metadata**
   - **Decision:** Calculate cost per `StepResult` (`buildNormalizedTurnUsageFromSteps`) using `inputTokenDetails.noCacheTokens` and tiered Anthropic pricing (evaluating Haiku 5.5's `<= 100k` vs `> 100k` threshold per step).
   - **Trade-off:** Guarantees the UI breakdown table (`In / Cache R/W / Out / $`) reconciles consistently across `Claude Code` and `OpenCode` and avoids overcharging multi-step Haiku turns when cumulative sums cross 100k; assumes aggregated `cacheWrite` tokens use Anthropic's 5-minute rate since the harness SDK collapses 5m/1h creation buckets.

5. **Single-Process Active Turn Map + Postgres Partial Index vs. Distributed Pub/Sub**
   - **Decision:** Combine Postgres unique partial index (`turns_one_active_per_chat_idx`) with in-memory `AbortController` maps, a `500 ms` bounded stop lock release, and `chatEpoch` deletion fencing.
   - **Trade-off:** Clean, reliable concurrency safety without extra moving parts on a single API node; multi-replica scaling later requires externalizing aborts to Redis Pub/Sub.

---

## Intentional Scope Decisions

To deliver a solid, well-tested baseline and three deep stretch goals rather than spreading thin across unfinished extras, I kept the following out of scope for now:
- **Host LLM Credential Proxy & Default-Deny Egress:** `HarnessAuthService` keeps API keys out of Git, Docker images, and workspace files, and OpenSandbox configures capability drops (`no_new_privileges`), while `ANTHROPIC_API_KEY` still passes into the harness runtime environment instead of routing through `/api/llm-proxy`.
- **Idle Stop & S3/MinIO Resume, Additional Harnesses (`pi`/`codex`), `/ops` View:** Schema columns (`lastActiveAt`, `snapshotKey`, `HARNESS_CATALOG`) leave clean extension seams for adding background sweepers and extra UI views later.

---

## Next Week's Roadmap

1. **Credential Isolation Proxy:** Replace runtime container env keys with scoped short-lived tokens routed through `ALL /api/llm-proxy/:token/*` plus OpenSandbox default-deny `networkPolicy`.
2. **Idle Sweeper + Object Storage Snapshots:** Archive idle `/workspace` + session state to S3/MinIO after 15 minutes and expire unanswered `WAITING_FOR_USER` turns sooner.
3. **Multi-Replica & Observability:** Externalize turn aborts to Redis Pub/Sub, isolate previews on wildcard subdomains, record explicit `firstTokenAt` TTFT timestamps, and ship an `/ops` dashboard.
