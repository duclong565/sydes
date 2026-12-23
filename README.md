# SysDes — System Design Sandbox

Draw a service architecture. Press Run. Watch real Docker containers spin up under load.

SysDes lets you assemble a system from bricks on a 3D board, cable the parts together, and run them as real Docker containers — load-tested with k6, with live numbers and logs from every part. It runs as a **local agent + browser UI**: a small Node process drives Docker on your machine while a React app in the browser is the board.

## What it does

- **3D board** — drag Service, Kafka, Worker, Database and Load balancer bricks from the shelf, pull coloured cables between them, turn, zoom and resize the board. Everything also works from the keyboard.
- **Graph Compiler** — translates your design into a `docker-compose.yml` (+ nginx config + k6 load script), and says in plain words why a design cannot run.
- **Real Docker runtime** — containers spin up in an isolated bridge network; the Saga chain (service → Kafka → worker → Postgres) runs end-to-end. Each part's lamp turns green when its container is healthy.
- **Real traffic** — pull a cable from the traffic generator to any service or load balancer, choose requests per second and seconds, press **Send traffic**. Set a goal; the result says whether you met it and which part holds the system back.
- **Live numbers** — requests inside a service, events waiting in Kafka, events per second of a worker, rows written, measured every 1.5 s. The cubes on the board are drawn from the same numbers, at 1/10 speed. A part that cannot be read says "No live data".
- **Logs** — all parts in one place, by part or errors only.
- **Payload** — a cable's **size of each request** (1–1024 KB) and a service's **extra time per KB received**, both under "More". The visible effect is best at **16–128 KB**; near 1 MB transport overhead dominates.

## Architecture

Browser SPA ⇄ HTTP/JSON ⇄ local Node **agent** (Fastify) ⇄ Docker. The agent wraps the engine (compiler + controller + k6 runner + metrics) because driving Docker needs local socket/subprocess/filesystem access a browser can't have. (Originally planned as Electron; switched to agent + SPA — lower friction and hybrid-ready.)

## Stack

| Layer | Tech |
|-------|------|
| Browser SPA | React + three.js + Zustand (`web/`) |
| Local agent | Fastify (`src/agent/`) |
| Engine | TypeScript — Graph Compiler, Docker Controller, k6 Runner, Metrics Collector |
| Docker integration | dockerode + `docker compose` CLI |
| Service images | Go (`sds/microservice`, `sds/worker`) |
| Load generation | k6 |
| Metrics | counters of every service, worker, Kafka and database + CPU/memory, streamed over a `@fastify/websocket` channel |

## Quick start

```bash
# 1. Build the Go service images (once)
docker build -t sds/microservice:3 ./images/microservice
docker build -t sds/worker:2 ./images/worker

# 2. Install deps (root engine/agent + the web SPA package)
npm install
npm --prefix web install

# 3. Run the agent + SPA together (Vite proxies /api → the agent on :8787)
npm run dev
# open the printed Vite URL, build a design (or open an example), press Start

# Or drive an experiment from the CLI:
npm run sim examples/saga.json --load --metrics
```

## Status

🟢 **Working end-to-end.** The engine (Graph Compiler → Docker → k6 → metrics) and both Go images are complete, and the Saga chain runs end-to-end. The browser UI is a 3D brick workbench with live numbers, logs and a goal to reach. Next up is post-epic packaging — cloud SPA hosting + WebSocket relay + `npx sds-agent`.

## Docs

- Project guidance: [`CLAUDE.md`](CLAUDE.md)
- Graph Compiler PRD: [`docs/prd/2026-06-19-graph-compiler.md`](docs/prd/2026-06-19-graph-compiler.md)
- Per-brick design specs + implementation plans: [`docs/superpowers/specs/`](docs/superpowers/specs/) and [`docs/superpowers/plans/`](docs/superpowers/plans/)
