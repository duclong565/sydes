# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

**System Design Sandbox (sydes)** — drag-and-drop system-architecture simulation. Users wire services visually, press Run, and real Docker containers spin up under k6 load with live per-service status/logs.

Status: 🟢 **Engine + full UI epic complete.** The orchestration engine + two Go images + the **agent + browser SPA** (not Electron — see Architecture) are all done and merged. The UI is a **3D brick workbench** (three.js): build on a board, start, send traffic, and see every part's real live number and log. Several post-epic features have also shipped: edge-legality (default-deny), service→service upstream cascade, live DB writes, and a Kafka partitions field. Post-epic remaining: cloud hosting + WebSocket relay + `npx sds-agent` packaging.

## Architecture

**Agent-first, local-only, hybrid-ready** (this replaced the original Electron plan). The engine needs the local Docker socket + subprocesses + filesystem, which a browser can't touch — so a local Node **agent** wraps the engine and exposes it over HTTP+JSON to a browser SPA.

```
web/  — browser SPA (React + three.js board + Zustand)
   │  HTTP + JSON   (dev: Vite :5173 proxies /api → agent :8787)
src/agent/  — Fastify "sds-agent" wrapping the engine
   │  in-process calls
src/engine/ + src/compiler/  — the orchestration engine:
   - Graph Compiler (src/compiler): graph JSON → docker-compose (+ nginx + k6)
   - Docker Controller (src/engine/controller.ts): docker compose up/down/ps/logs via a Runner seam
   - k6 Runner (src/engine/k6-runner.ts): one-shot `grafana/k6:0.49.0` load run — one tagged `constant-arrival-rate` scenario per load target
   - Metrics Collector (src/engine/metrics.ts): dockerode container.stats → CPU%/mem
   - sim CLI (src/engine/cli.ts): run an experiment from the terminal
   │  dockerode + `docker compose` CLI
Docker runtime (isolated bridge network per experiment)
   apache/kafka (KRaft), postgres, nginx LB, grafana/k6
   + sds/microservice (Go), sds/worker (Go)
```

**Hybrid future (NOT built):** the SPA could be cloud-hosted and reach a local `npx sds-agent` through a WebSocket relay + token pairing. The transport boundary (HTTP+JSON, injectable `buildServer(deps)`) is kept clean for this; nothing cloud exists yet.

## Tech Stack

| Layer | Choice |
|-------|--------|
| Browser SPA | React + three.js + Zustand + one plain stylesheet (in `web/`, its own package) |
| Local agent | Fastify (`src/agent/`), runs via `tsx` |
| Engine | TypeScript (ESM, Node) — compiler + controller + k6 runner + metrics |
| Docker integration | dockerode + `docker compose` CLI (spawned via a `Runner` seam) |
| Custom service images | Go (scratch, `CGO_ENABLED=0`) — `sds/microservice`, `sds/worker` |
| Load generator | k6 (one-shot `grafana/k6:0.49.0`); load targets are per-node `config.loadRate` (service/lb only); one tagged scenario per target; results are per-target (target vs achieved RPS + dropped iterations, saturation-highlighted) + a total row |
| Metrics | dockerode `container.stats` (CPU%/mem) + per-db write count, **streamed to the board over a `@fastify/websocket` channel** (`GET /api/metrics/:runId`). **No Prometheus/cAdvisor.** |
| Tests | vitest (root engine/agent + `web/`), gated real-Docker smokes |

## Repo Layout

- `src/compiler/` — Graph Compiler (`compile(graph, load?)` → `{compose, nginx?, k6?}`), node handlers + generators.
- `src/engine/` — `ExperimentController`, `K6Runner`, `MetricsCollector`, `Runner` seam, `sim` CLI.
- `src/agent/` — Fastify `buildServer(deps)` + run lifecycle (in-memory `RunStore`).
- `web/` — Vite/React SPA (separate `package.json`):
  - `design.ts` + `store.ts` — the drawing: parts, places, cables, goal, undo. The traffic generator is a part only here; its cables are stored as `loadRate` on the target. `toGraph` / `fromGraph` translate to the engine's graph.
  - `live.ts` + `live-store.ts` — turns two frames into rates and each part's main number. Unknown is `null` and shown as "No live data", never 0.
  - `use-run.ts`, `use-compile.ts`, `verdict.ts` — run lifecycle, the compiler as the only judge of what may start, the sentence under Result.
  - `board/` — the three.js board; knows nothing of React. `ui/` — the panels around it.
- `src/levels/` — the puzzle levels: `levels.ts` + `level-NN.ts` (data, written with `kit.ts`), `check.ts` (may this build run), `judge.ts` (passed / failed / unclear from measured numbers), `author.ts` (arithmetic + exhaustive search for `levels.test.ts`; players never see it).
- `web/src/levels/` — map, play screen, own store (`sydes-levels`, never the free drawing). `Root.tsx` picks the screen from the address (`#levels`, `#level-2`).
- `images/microservice`, `images/worker` — Go images.
- `examples/` — bundled graph JSON (saga, saga-db, lb-scaling, service-pair).
- `docs/superpowers/{specs,plans}/`, `docs/prd/` — design specs + implementation plans (per brick).

## Graph Compiler — Core Logic

Reads a graph JSON (nodes + typed edges) and emits:
- `docker-compose.yml` — services, env vars, healthchecks, network.
- `nginx.conf` — upstream config for LB nodes; always includes `client_max_body_size 2m` so large LB-path bodies don't 413.
- k6 script — one tagged `constant-arrival-rate` scenario per load target (only when a load config is supplied); `LoadConfig` is `{ durationSec, targets: [{nodeId, rate, bodyKb?}] }` — targets come from nodes with `config.loadRate` set (service/lb only). A load-source node's `config.loadBodyKb` (1–1024 KB, validated fail-loud) attaches a constant ≈N-KB body to every k6 request at that target; omit → `{"ping":true}` (tiny).

**Payload sensitivity** — a service node's `config.msPerKb` (≥ 0 float, default 0) is emitted as `MS_PER_KB` into the compose env. The microservice adds `bytesReceived/1024 × msPerKb` ms to its sleep on every request. **Cascade limitation**: `msPerKb` fires on direct HTTP hits and LB-forwarded traffic, but NOT on a `service → service` cascade — that downstream call uses `http.NoBody`, so the target receives zero bytes and incurs no extra latency.

Node types: `service | kafka | worker | db | lb` (no Redis node).

**Edge semantics** (inferred from source+target node types):
- `Service → Kafka` = publish (`PUBLISH_TOPIC` + `KAFKA_BROKER`)
- `Worker → Kafka` = subscribe (`SUBSCRIBE_TOPIC` + `KAFKA_BROKER`, plus `LATENCY_MS`/`ERROR_RATE` from the worker's config)
- `Service → Service` = upstream cascade (`UPSTREAM_HTTP` — the source calls the target)
- `LB → [Service, Service]` = round-robin nginx upstream
- `Service → DB` / `Worker → DB` = sets `DB_URL` (a full DSN: `postgres://postgres:sds@<slug>:5432/postgres?sslmode=disable`). The **worker** persists to it (pgx); the microservice does not read it.

A `kafka` node carries a `config.partitions` (default 1) → wires `--partitions N` on topic create; validated as a positive int.

**Edge legality — default-deny allowlist** (`src/compiler/index.ts`): only the edge shapes above are legal. The compiler fails loud — it rejects dangling refs, self-loops, and any non-allowlisted source→target pair rather than emitting best-effort output.

It also rejects designs that cannot work, with sentences the UI shows as they are: a loop of services, a service with two downstream services or two Kafkas, a worker with two Kafkas, more than one LB, a label with no a–z/0–9, an `experimentId` Docker does not accept, and latency/error settings the images refuse at boot. A service with `loadRate` needs no cable.

## Image Env-Var APIs

Both images log failures at most once per second and kind (`error: 40 requests failed in the last second (500)`), never per request or event. Request status tells whose failure it was: 429 the service was full, 500 the service itself, 502 the service it calls, 503 Kafka.

`sds/microservice` (Go HTTP sim) — reads: `PORT, LATENCY_MS, LATENCY_JITTER_MS, ERROR_RATE, UPSTREAM_HTTP, KAFKA_BROKER, PUBLISH_TOPIC, MS_PER_KB, CONCURRENCY` (per-KB body latency: adds `bytesReceived/1024 × msPerKb` ms to the simulated sleep; default 0 = byte-identical to before). Exposes `/metrics` (Prometheus text, incl. `downstream_wait_seconds_total` = time spent waiting on upstream/Kafka) + `/health`; handles HTTP, optional upstream cascade, optional Kafka publish.

`sds/worker` (Go consumer) — reads: `PORT, LATENCY_MS, LATENCY_JITTER_MS, ERROR_RATE, KAFKA_BROKER, SUBSCRIBE_TOPIC, DB_URL`. Consumes a Kafka consumer group, simulates work, persists to postgres via pgx (on the ok path); `/health` + `/metrics`.

## Agent HTTP API (`src/agent/`)

`GET /api/examples` · `POST /api/compile` (preview) · `POST /api/run` (async → `runId`, runs in background) · `GET /api/runs` (live runs with their graph, so the SPA reattaches after a refresh) · `GET /api/status/:runId` (poll) · `POST /api/load/:runId` (k6 result + `perNode` own/total ms per service, from each service's `/metrics` before and after the load) · `POST /api/stop` (also works on an **errored** run, to clean up a partial stack) · `GET /api/logs/:runId` · `POST /api/load/:runId/stop` (ends k6; the pending load answers `{stopped: true}`) · `GET /api/metrics/:runId` (**WebSocket**). One `Sampler` per run (`sampler.ts`) reads every service's and worker's `/metrics` every 1.5 s through a throwaway k6-image container, only while someone watches or a load runs, and shares the result with all sockets. Frames carry CPU/mem plus running totals (`ok`, `failedOwn/Call/Publish`, `inFlight`, `busySec`, `waitSec`, `consumed`, Kafka `published`/`waiting`, db `writes`); **a part that did not answer has no numbers, never zeros**. A load result adds `perNodeComplete` and `queues` (did the workers keep up). Stop and re-run end the load and the sampler before `compose down`. Logs come back as `lines` and as `entries` with node id, time and an error flag. Built via `buildServer(deps)` with the engine `Runner` injected (a `FakeRunner` is used in tests, so the whole agent is testable without Docker). DB writes come from `dbWrites()` (`src/agent/db-rows.ts`): `docker exec psql` → `sum(n_tup_ins)` over `pg_stat_user_tables`.

## Levels (`src/levels/`)

The browser sends only which bricks and which cables (`{parts, cables}`); the agent takes every setting from its own level, builds the graph, runs it as `lv_<id>` (no drawing can get that name), sends the traffic and judges. `GET /api/levels` (without solutions) · `POST /api/levels/:id/check` · `POST /api/levels/:id/run`; `/api/status` then carries `outcome`. A level nobody polls for 90 s is removed; one level runs at a time.

- **Capacity** (`config.concurrency` → `CONCURRENCY`): N requests at once plus a line of N, then 429 at once. A request keeps its place while its service waits for the next one. Empty = no limit.
- **`unclear` is not `failed`**: too little traffic, missing readings, or bad numbers in fewer than half of the seconds mean this computer was busy, so the run does not count. The same for a queue left at the end that is short (under 5% of the events) or that only started to grow late.
- **Margins**: a solution uses at most 85% of any part and is 25% faster than the goal; a wrong build needs 120% of a part or misses by 25%. `levels.test.ts` tries every possible build and fails on anything in between, and on any winning build the author did not list.
- New or changed level: `RUN_DOCKER=1 LEVEL=7 TIMES=3 npx vitest run src/levels/levels.smoke.test.ts`. Two runs of one level at the same time collide on container names.
- Level texts state facts, never advice: that would give the answer away.

## Key Technical Constraints

- **Kafka cold start ~15–30s**: the kafka healthcheck blocks `docker compose up --wait` until every worker joined the group and every partition has a reader; after that it only checks the port, so it costs nothing during a load. The SPA shows a "Warming up…" run-state while the agent run is `starting`.
- **apache/kafka:3.7.2** (NOT `latest`/4.x — 4.x breaks kafka-go v0.4.51 consumer groups); KRaft single-node env.
- **Isolated networks**: each experiment gets its own Docker bridge network; container names are the DNS hostnames. Compose network name is doubled: `sds-<id>_sds-<id>-net`.
- **Go not on PATH** in this env: prefix Go commands with `export PATH="$PATH:/usr/local/go/bin"`. Worker module is `go 1.25` (pgx); microservice `go 1.23`.
- **Metrics mapping**: running totals of each service, worker, Kafka and db → live numbers on the board and in the side panel; `container.stats` CPU%/mem → "CPU and memory" in the side panel; k6 per-target results → Result and its Details table. Numbers show only when the drawing on the board is the design that is running (`experimentId`).

## Commands

```bash
npm test                 # engine + agent unit tests (vitest; gated Docker smokes skip)
npm run typecheck        # tsc --noEmit (root)
npm run sim <graph.json> [--load --metrics --keep]   # run an experiment from the CLI
npm run dev              # agent (tsx watch) + Vite SPA together (Vite proxies /api → :8787)
npm run agent:dev        # just the agent on :8787
npm --prefix web run test    # SPA component tests (RTL)
npm --prefix web run typecheck   # tsc --noEmit (web)
npm --prefix web run build   # build the SPA → web/dist (agent serves it when present)
docker build -t sds/microservice:4 ./images/microservice
docker build -t sds/worker:2 ./images/worker
RUN_DOCKER=1 npx vitest run <file>.smoke.test.ts     # gated real-Docker smokes
```

## Workflow & Conventions

- Per-brick flow: `superpowers:brainstorming` → spec (`docs/superpowers/specs/`) → `superpowers:writing-plans` → plan (`docs/superpowers/plans/`) → `superpowers:subagent-driven-development` → `superpowers:finishing-a-development-branch`. Branch per brick off `main`, one PR.
- **NEVER add a `Co-Authored-By` trailer to commits** (user preference). PR bodies end with the Claude Code footer; commit messages do not.
- Seam/DI everywhere: `Runner` (subprocess), `Publisher`/`Consumer`/`Sink`/`StatsSource`/`RandSource` are injected interfaces with a real impl + a fake for tests. Go images are scratch-static, pure-Go.
- Gated Docker smokes: `describe.skipIf(!process.env.RUN_DOCKER)`; default `npm test` skips them.

## Roadmap

- ✅ Engine: Graph Compiler, Docker Controller, LB routing, k6 Runner, Metrics Collector, Go images, Saga (kafka→worker→postgres) chain, robustness cleanup.
- ✅ UI epic bricks 1–4: agent HTTP API + SPA shell; React Flow canvas → graph JSON; run/teardown UX + warmup + Logs tab; **live per-node metric badges over WebSocket** (Metrics drawer tab, the project's first WebSocket).
- ✅ Post-epic features: edge-legality (default-deny allowlist) + service→service upstream cascade; DB write-visibility badges (`n_tup_ins` over the metrics WS); Kafka partitions field (`--partitions N` + consumer-balance hint); Stop works on an errored run; **per-service load targeting** (`config.loadRate` on service/lb nodes, one tagged k6 scenario per target, per-target results table with saturation highlight).
- ✅ 3D brick workbench: replaces the React Flow canvas, Inspector and drawer; live numbers per part, log per part, goal and verdict.
- ✅ Puzzle levels: limited, pre-configured bricks, three chapters, judged on real runs.
- ⬜ Post-epic remaining: cloud SPA hosting + WebSocket relay + token pairing + `npx sds-agent` packaging.
