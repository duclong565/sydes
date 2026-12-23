<div align="center">

# SyDes

**Build a system out of bricks. Send it real traffic. See which part holds it back.**

[Website](https://duclong565.github.io/sydes/) · [Levels](#levels) · [Quick start](#quick-start) · [How it works](#how-it-works) · [Development](#development)

<img src="docs/media/level.gif" width="960" alt="Level 1 of SyDes. One desk is too small and turns requests away. With a second desk and a balancer the level is solved.">

<sub>Level 1 on real containers. One Desk turns away 53 of 150 requests a second. Two behind a balancer answer them all. Some waiting is cut out.</sub>

</div>

SyDes is a system design sandbox. You assemble an architecture on a 3D board, and it runs as real Docker containers on your computer, under real load from k6. The numbers on the board are measured from the containers. When a part cannot be read, it says so.

## What you can do

- **Build** by dragging bricks and pulling cables, with the mouse or only the keyboard. A design that cannot run is refused, with the reason.
- **Set** how long a service takes, how many requests it handles at once, how often it fails, how many partitions Kafka has, and how many requests arrive each second.
- **Watch** requests inside each service, events waiting in Kafka, worker speed and database writes, with a 60-second chart per part.
- **Read** the log of every container in one place, by part or errors only.
- **Play** 13 puzzle [levels](#levels) with a limited set of bricks.
- **Reach a goal**: set an average response time. The result says whether you met it, which part is in the way, and how the run before did.

## Levels

Each level is a system in trouble. You get a few bricks with fixed settings, a small budget, and a goal. SyDes runs your build, says which part filled up, and leaves the fix to you. The right build is just enough to pass.

| Chapter | Levels | What they are about |
|---|---|---|
| **Hold the rush** | 0 to 4 | Capacity, load balancing, chains of calls, scaling the bottleneck |
| **Later is fine** | 5 to 8 | Background work, partitions, two jobs for every event |
| **Everything at once** | 9 to 12 | Flash sale, isolation, large requests, a jam that moves |

Press **Levels** in the app. Level 0 is a short tutorial, and you can leave one level per chapter unsolved and move on. If your computer was too busy to measure fairly, the run does not count.

## Build your own

<img src="landing/media/app.webp" width="960" alt="The free board with six running parts. 200 requests a second go through a load balancer to two services, and events pile up in Kafka.">

On the free board you choose the parts, the cables and every number. Here 200 requests a second enter six containers. Billing cannot keep up, so orders pile up in Kafka.

## The parts

| | Part | What really runs |
|:-:|---|---|
| <img src="landing/media/gen.webp" width="72" alt=""> | **Traffic generator** | [k6](https://k6.io), at a constant number of requests per second |
| <img src="landing/media/lb.webp" width="72" alt=""> | **Load balancer** | nginx, round robin over two or more services |
| <img src="landing/media/service.webp" width="72" alt=""> | **Service** | A small Go HTTP server with the delay, capacity and failure rate you set |
| <img src="landing/media/kafka.webp" width="72" alt=""> | **Kafka** | Apache Kafka 3.7 (KRaft, one broker) |
| <img src="landing/media/worker.webp" width="72" alt=""> | **Worker** | A Go consumer that handles one event at a time |
| <img src="landing/media/db.webp" width="72" alt=""> | **Database** | Postgres, storing what the workers write |

## Quick start

You need **Docker** running and **Node.js 22** or newer. Ports 5173 and 8787 must be free.

```bash
git clone https://github.com/duclong565/sydes.git
cd sydes

# Build the two service images (once)
docker build -t sds/microservice:4 ./images/microservice
docker build -t sds/worker:2 ./images/worker

# Install and run
npm install
npm --prefix web install
npm run dev
```

Open <http://localhost:5173>, and press **Levels** to play. To look around freely, choose **Open example**, press **Start**, then **Send traffic**. The first start also downloads the Kafka, Postgres, nginx and k6 images. Kafka usually needs 10 to 30 seconds to get ready.

**A first experiment.** Open the example `service-pair`, set Edge B to 480 ms and the traffic to 200 requests/s. About 96 requests sit inside Edge B at any moment (200 × 0.48). Set it to 20 ms, restart, and only about 4 are left.

## How it works

```mermaid
flowchart TB
  B["Browser: React + three.js"] <-->|"HTTP and WebSocket"| A["Local agent: Fastify"]
  A -->|"Compose, nginx and k6 files"| D["Docker: one private network per design"]
  D -->|"counters every 1.5 s, logs"| A
```

A browser cannot start containers, so a small Node.js agent does it on your machine. It checks the design, writes the Compose file, starts the containers, runs k6, and reads the counters of every part.

**What it is not.** The services wait for the time you set; they do not run your code. Everything shares one computer, so compare designs with each other, not with production servers.

## Without the browser

```bash
npm run sim examples/saga.json -- --load --metrics
```

Example designs are in [`examples/`](examples/).

## Development

| Command | What it does |
|---|---|
| `npm run dev` | Agent on `:8787` and web app on `:5173`, both reloading |
| `npm test` | Compiler, engine and agent tests, without Docker |
| `npm --prefix web test` | Web app tests |
| `npm run typecheck` | Types of the root; `npm --prefix web run typecheck` for the web app |
| `RUN_DOCKER=1 npx vitest run --no-file-parallelism` | Also the tests that start real containers |

| Folder | Contents |
|---|---|
| [`src/compiler`](src/compiler/) | Checks a design and writes Compose, nginx and k6 files |
| [`src/engine`](src/engine/) | Drives Docker and k6 |
| [`src/levels`](src/levels/) | The puzzle levels, and how a run is judged |
| [`src/agent`](src/agent/) | The local HTTP and WebSocket API |
| [`web`](web/) | The 3D board and its panels |
| [`images`](images/) | The Go service and worker |
| [`docs/superpowers`](docs/superpowers/) | Design documents and plans |

The architecture, API and rules are described in [`CLAUDE.md`](CLAUDE.md). Next on the list: a packaged `npx` agent and a hosted web app.
