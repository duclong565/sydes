# Live numbers and real logs: implementation plan (PR 1 of 2)

> Executed inline (superpowers:executing-plans) with one Opus supervisor reviewing the plan and each milestone. Steps use `- [ ]`.

**Goal:** the agent reports live, trustworthy per-part numbers and readable logs, and the compiler refuses designs that cannot work.

**Architecture:** one sampler per run reads every service's and worker's `/metrics` through the existing `scrape` container and feeds all sockets and the load handler. Pure functions derive waiting events and per-part results. The Go images log failures once per second. The current UI keeps working.

**Spec:** `docs/superpowers/specs/2026-12-23-brick-workbench-design.md`, sections 1, 4 and 7.

## Global constraints

- No `Co-Authored-By` in commits. No push.
- Never show a number that was not measured: missing input gives `undefined`, not 0 or a partial sum.
- Image tags: `sds/microservice:3`, `sds/worker:2`. No new dependencies.
- Existing response fields keep their meaning; new fields are optional for the current UI.
- Go needs `export PATH="$PATH:/usr/local/go/bin"`.

## Review focus

1. Stop pressed at any moment of a load (before k6 exists, during, after) leaves no container and no 500.
2. Two tabs, or a tab plus a load, share one sampler.
3. A slow or dead service costs only its own numbers, and nobody else gets blamed for being slowest.
4. A worker at 95% of the needed speed is reported as behind; a healthy one is not.
5. Old drawings (loops, spare cables, odd names) are refused with a sentence that names the part.

---

### Task 1: Compiler rules

**Files:** `src/compiler/index.ts`, `src/compiler/types.ts`, `src/compiler/handlers/{service,worker,kafka,lb}.ts`, `src/compiler/generators/nginx.ts`, `examples/{saga,saga-db,service-pair}.json`, tests beside them.

**Produces:** worker compose env has `LATENCY_MS`, `ERROR_RATE`; images `sds/microservice:3`, `sds/worker:2`; nginx has `access_log off;`.

- [ ] Failing tests, one rejected and one accepted case each:
  - loop A→B→A rejected, message names a part in the loop; chain A→B→C accepted
  - label `订单` rejected; `Đơn 1` accepted
  - experimentId `My Shop` rejected; `my-shop_2` accepted
  - `latencyMs` -1.5 and 2.5 rejected; `errorRate` 5 and -0.1 rejected, for service and worker
  - service → 2 services, service → 2 Kafkas, worker → 2 Kafkas rejected; service → 1 service + 1 Kafka accepted
  - lone service with `loadRate: 100` accepted; without it rejected
  - two load balancers: message says one load balancer at most
  - every file in `examples/` compiles
- [ ] Implement. Messages are plain sentences starting with the part's name, because PR 2 shows them to learners.
- [ ] Remove the multi-topic loops: worker takes its one Kafka; Kafka's healthcheck group is `sds-<own slug>`.
- [ ] Add `loadRate: 100` to the entry service of the three examples without one.
- [ ] `npm test`, `npm run typecheck`, commit.

### Task 2: Go images log failures, not traffic

**Files:** create `images/{microservice,worker}/failures.go` and `failures_test.go`; modify `server.go`, `main.go`, `worker.go`, `consumer.go`, `config.go` and tests.

**Produces:** `type Failures struct`; `(*Failures) Add(kind string)`; `(*Failures) Flush()`; `(*Failures) Run(ctx)` flushing every second and once at the end. Log text:
- `error: 40 requests failed in the last second (500)`
- `… (502, the service it calls failed)` and `… (503, could not send to Kafka)`
- `error: 40 events failed in the last second (simulated)`
- `error: 3 database writes failed in the last second (<last error>)`

- [ ] Failing tests: 40 adds flush to one line; an empty flush writes nothing; two kinds give two lines; the worker writes no line per consumed event; a failed write is counted, not logged per event.
- [ ] Implement; replace `SUBSCRIBE_TOPICS` list handling with one topic, and drop `GroupTopics`.
- [ ] `go vet ./... && go test ./...` in both; build both images; commit.

### Task 3: Read every part, keep what is missing missing

**Files:** `src/agent/node-timing.ts` + test; create `src/agent/backlog.ts` + test.

**Produces:**
```ts
interface ServiceSample { sum; count; wait; inFlight; ok; failedOwn; failedCall; failedPublish: number }
interface WorkerSample { consumed: number }
interface Samples { at: number; services: Map<slug, ServiceSample>; workers: Map<slug, WorkerSample> }
scrape(runner, runId, graph): Promise<Samples>
diffTimings(before, after, nodes): { perNode: NodeTiming[]; complete: boolean }  // NodeTiming gains the four status counts
queues(graph, s: Samples): Map<kafkaId, { published: number; waiting: number }>   // a queue missing any input is absent
keptUp(graph, before: Samples, during: Samples[]): { nodeId; grew; published; behind }[] | undefined
```
- [ ] Failing tests: labelled counters parsed; a node with half its lines is absent and the others survive; `complete` is false when any service is missing or was reset; a queue sums two publishers and two workers; missing one input removes the queue; `behind` uses `grew > max(10, 1% of published)` over the larger of the last two samples; 950/s against 1000/s for 10 s is behind; no sample during the load gives `undefined`; no Kafka gives `[]`.
- [ ] Implement. The scrape command reads all parts in parallel (`wget … & … wait`) so one slow part cannot delay the rest and the totals belong to the same moment.
- [ ] Commit.

### Task 4: One sampler per run

**Files:** create `src/agent/sampler.ts` + test; modify `src/agent/server.ts`, `types.ts`, `metrics-ws.test.ts`.

**Produces:** `class Sampler { subscribe(fn: (f: Tick) => void): () => void; stop(): Promise<void>; resume(): void }`, `Tick = { frame: FrameEntry[]; samples: Samples }`. Ticks every 1500 ms only while someone is subscribed; a tick is skipped while the previous one is running; `stop()` resolves after the running tick ends. CPU stats refresh on their own loop, because Docker takes over a second to answer; the first frame waits for them.

Frame entries keep `service, nodeId, cpuPercent, memMB, writes` and add `at, inFlight, busySec, waitSec, ok, failedOwn, failedCall, failedPublish` (service), `consumed` (worker), `published, waiting` (Kafka).

- [ ] Failing tests with fake timers: two subscribers give one scrape per tick; no subscriber gives none; no overlap; `stop()` waits and nothing runs after it; a failed read leaves the fields out.
- [ ] Implement, use it in the metrics socket, commit.

### Task 5: Loads that can be stopped and explained

**Files:** `src/engine/k6-runner.ts`, `src/agent/server.ts`, `types.ts`, tests; `web/src/{api.ts,App.tsx,Drawer.tsx}`.

**Produces:**
- k6 container named `sds-<id>-k6`.
- `POST /api/load/:runId/stop` → `{ stopped: true }`; 409 when nothing is running.
- The pending `POST /api/load` answers `{ stopped: true }`. `/api/status` and `/api/runs` gain `load?: { startedAt, durationSec, targets }` while in flight and `loadStopped: boolean`.
- `lastLoad` gains `perNodeComplete: boolean` and `queues?: …keptUp result`.
- `/api/stop` and a re-run: refuse new loads, stop k6, stop the sampler, then `down`. If `down` fails, the sampler resumes and the run stays controllable.

- [ ] Failing tests: stop before k6 starts means k6 never runs, or is removed if it just did; stop during k6 gives `{stopped:true}` and no 500; `down` is called only after k6 and the sampler ended; `load` is reported mid-load; a failed `down` leaves live numbers working.
- [ ] Implement. Stopping repeats `docker rm -f` until the load has ended, which covers the moment between the check and the container existing.
- [ ] Web: treat `{stopped:true}` as no result; tag "Slowest" only when `perNodeComplete` is not false.
- [ ] Commit.

### Task 6: Structured logs

**Files:** `src/engine/controller.ts`, create `src/agent/logs.ts` + test, `src/agent/server.ts`.

**Produces:** `parseLogs(stdout, graph): { nodeId; at: string; text; error: boolean }[]`, sorted by time, Go's own date prefix removed. `error` when the text has `error:` as a word, `ERROR`/`FATAL`/`PANIC` in capitals, or nginx `[error]` and worse. `GET /api/logs/:runId` returns `{ runId, lines, entries }`.

- [ ] Failing tests with real sample lines from Go, Kafka, Postgres and nginx, including an INFO line that contains the word "errors".
- [ ] Implement, commit.

### Task 7: Prove it on real Docker

- [ ] Smokes (`RUN_DOCKER=1`): waiting grows and `behind` is true with a slow worker; `behind` is false with a fast one; A→B with B failing puts 500s on B and only 502s on A; stop during a load leaves no `sds-*-k6`; the worker's log has no per-event lines.
- [ ] Measure average latency with and without a subscriber, three runs each on `service-pair` at 200/s. Over 5% apart: switch to one long-lived container and `docker exec`.
- [ ] Run all smokes serially, both suites and typecheck. Update `CLAUDE.md`. Commit.
