# Trustworthy Runs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Con số tải luôn đúng với sơ đồ trên màn hình, và người dùng luôn dừng được thứ họ đã chạy.

**Architecture:** Sửa image microservice (gom lô Kafka, đo thời gian chờ phía sau). Agent tính bão hòa và thời gian từng service, công khai danh sách run. Web lưu canvas, nối lại run và so canvas với graph đang chạy.

**Tech Stack:** Go 1.23, TypeScript ESM, Fastify, React 18, Zustand 5 (`persist` có sẵn), vitest. Không thêm dependency.

**Spec:** [2026-12-23-trustworthy-runs-design.md](../specs/2026-12-23-trustworthy-runs-design.md)

## Global Constraints

- Nhánh `fix/trustworthy-runs`, tách từ `feat/blueprint-theme`. Không có trailer `Co-Authored-By` trong commit.
- Chạy Go cần `export PATH="$PATH:/usr/local/go/bin"`.
- `BatchTimeout` = `10 * time.Millisecond`. Tag image = `sds/microservice:2`; `sds/worker` giữ nguyên.
- Bão hòa: `expected − requests > max(1, 5% × expected)`, `expected = targetRps × durationSec`.
- "Slowest": `ownMs ≥ 10` và `≥ 2 ×` dòng kế, hoặc chỉ có một dòng.
- Copy trên UI, giữ nguyên chữ: `Drawing has changed since this run started.`, `Restart with changes`, `Discard changes`, `Before your changes`, `Time per service`, `Slowest`, `Per-service times unavailable`.
- Mọi subprocess đi qua `Runner`; unit test không cần Docker.

## Review Focus

1. Đổi tên experiment thành graph **không hợp lệ** rồi Run: run cũ phải còn sống (Task 6).
2. localStorage đúng phiên bản nhưng sai cấu trúc (`nodes: null`): canvas trống, không trắng trang (Task 4).
3. Refresh khi agent tắt: canvas còn nguyên, có báo lỗi (Task 5).
4. Service khởi động lại giữa lúc tải làm counter tụt: bỏ dòng đó, không hiện số âm (Task 3).
5. Refresh khi tải đang chạy: Run load bị khóa, kết quả hiện khi xong (Task 5).

---

### Task 1: Image microservice đo đúng

**Files:** Modify `images/microservice/{publisher,metrics,server}.go`, `src/compiler/handlers/service.ts`, `src/engine/k6-runner.smoke.test.ts`, `README.md`, `CLAUDE.md`, `AGENTS.md`, `.claude/skills/run-app/SKILL.md`, `.agents/skills/run-app/SKILL.md` · Create `images/microservice/publisher_test.go` · Test `server_test.go`, `src/compiler/handlers/service.test.ts`

**Interfaces — Produces:** counter Prometheus `downstream_wait_seconds_total` (field `Metrics.DownstreamWait prometheus.Counter`); image `sds/microservice:2`.

- [ ] **Step 1: Viết test Go**

```go
func TestKafkaPublisher_ShortBatchTimeout(t *testing.T) {
	p := NewKafkaPublisher("broker:9092", "t")
	if p.w.BatchTimeout != 10*time.Millisecond {
		t.Fatalf("BatchTimeout = %v, want 10ms", p.w.BatchTimeout)
	}
}
```

Trong `server_test.go`, `TestRoot_DownstreamWait`, dạng bảng, đọc counter bằng `testutil.ToFloat64(m.DownstreamWait)`:

| Trường hợp | Kỳ vọng |
|---|---|
| upstream trả 200 sau 30 ms | `>= 0.03` |
| upstream trả 500 sau 30 ms | `>= 0.03` |
| publisher giả mất 30 ms rồi lỗi | `>= 0.03` |
| không upstream, không publisher, `LatencyMS: 30` | `== 0` |

- [ ] **Step 2:** `cd images/microservice && go test ./...` → FAIL (`DownstreamWait` chưa có). Nếu `testutil` kéo thêm module, đọc counter từ `/metrics` như `TestRoot_RecordsMetric`.
- [ ] **Step 3:** Thêm `BatchTimeout` kèm comment lý do (mặc định 1 giây cộng khoảng 0,5 giây vào mỗi request). Đăng ký counter. Trong `handleRoot`, cộng thời gian quanh `client.Post` và `publisher.Publish`, trước khi rẽ nhánh lỗi.
- [ ] **Step 4:** `go test ./...` → PASS.
- [ ] **Step 5:** Đổi kỳ vọng ở `service.test.ts:40` thành `sds/microservice:2`, chạy `npx vitest run src/compiler/handlers/service.test.ts` → FAIL; sửa `service.ts` → PASS. Đổi tag trong smoke test và các lệnh build trong docs.
- [ ] **Step 6:** `docker build -t sds/microservice:2 ./images/microservice` → thành công.
- [ ] **Step 7:** Commit `fix(microservice): stop Kafka batching from inflating latency`.

### Task 2: Bão hòa có dung sai

**Files:** Modify `src/engine/k6-runner.ts`, `web/src/api.ts`, `web/src/Drawer.tsx` · Test `src/engine/k6-runner.test.ts`, `web/src/Drawer.test.tsx`, `web/src/App.test.tsx`

**Interfaces — Produces:** `TargetResult.saturated: boolean`, ở cả engine và web.

- [ ] **Step 1: Test `parseSummary`**, dùng `it.each` với summary một target `a`:

```ts
it.each([
  // targetRps, durationSec, requests, saturated
  [1000, 5, 4965, false], // 993/s
  [1000, 5, 4700, true],  // 940/s
  [1000, 5, 4750, false], // đúng 5%
  [1, 5, 4, false],       // thiếu 1 request
])('target %i/s for %is with %i requests → saturated %s', …)
```

- [ ] **Step 2:** `npx vitest run src/engine/k6-runner.test.ts` → FAIL.
- [ ] **Step 3:** Tính `saturated` trong `parseSummary` → PASS.
- [ ] **Step 4: Test Drawer:** target 1000, đạt 993, `saturated: false` không có `⚠`; `saturated: true` có `⚠`. FAIL → bỏ phép so `achievedRps < targetRps`, đọc `t.saturated` → PASS.
- [ ] **Step 5:** Thêm `droppedRps: 0` vào `total` ở fixture `Run load posts targets…`, và một `total` đầy đủ ở fixture `includes bodyKb…`. `npm --prefix web run test` → PASS, **không còn dòng `Unhandled Errors`**.
- [ ] **Step 6:** Commit `fix(load): only flag saturation beyond a 5% shortfall`.

### Task 3: Thời gian từng service

**Files:** Create `src/agent/node-timing.ts`, `src/agent/node-timing.test.ts` · Modify `src/engine/k6-runner.ts` (export `K6_IMAGE`), `src/agent/{server,types}.ts`, `web/src/{api.ts,Drawer.tsx}` · Test `src/agent/load.test.ts`, `web/src/Drawer.test.tsx`

**Interfaces — Consumes:** `downstream_wait_seconds_total` (Task 1). **Produces:**

```ts
export interface Sample { sum: number; count: number; wait: number }          // giây
export interface NodeTiming { nodeId: string; requests: number; avgMs: number; ownMs: number }
export type LoadResult = K6Result & { perNode: NodeTiming[] };
export function parseSamples(stdout: string): Map<string, Sample>;             // khóa: slug
export function scrape(runner: Runner, runId: string, slugs: string[]): Promise<Map<string, Sample>>;
export function diffTimings(before: Map<string, Sample>, after: Map<string, Sample>, nodes: GraphNode[]): NodeTiming[];
```

`RunRecord.lastLoad` đổi sang `LoadResult`. Web `K6Result` thêm `perNode?: NodeTiming[]`.

- [ ] **Step 1: Test**
  - `parseSamples`: hai khối `# node edge-a`, `# node edge-b` trả đúng ba số mỗi slug.
  - `diffTimings`: a `{sum 0→10.05, count 0→10, wait 0→10}`, b `{0→10, 0→10, 0→0}` → sắp theo `ownMs` giảm dần: b `ownMs 1000`, a `avgMs 1005, ownMs 5` (`toBeCloseTo`).
  - `diffTimings`: `count` không tăng hoặc bị tụt → bỏ node; thiếu trong một lần đọc → bỏ node.
  - `scrape`: runner trả `code: 1` → Map rỗng, không throw; `slugs` rỗng → không gọi runner.
- [ ] **Step 2:** `npx vitest run src/agent/node-timing.test.ts` → FAIL.
- [ ] **Step 3:** Viết module. Lệnh của `scrape`:

```ts
['docker', 'run', '--rm', '--network', `sds-${runId}_sds-${runId}-net`, '--entrypoint', 'sh', K6_IMAGE, '-c',
 'for h in "$@"; do echo "# node $h"; wget -T 2 -qO- "http://$h:8080/metrics" || exit 1; done', 'sh', ...slugs]
```

- [ ] **Step 4:** → PASS.
- [ ] **Step 5: Test route `/api/load`** (`load.test.ts`): `FakeRunner` hiện tại coi mọi lệnh có image k6 là lệnh tải, nên phải nhận ra lệnh đọc nhờ `--entrypoint` **trước** nhánh đó, trả hai lần đọc khác nhau → `perNode` có số; khi lệnh đọc lỗi → vẫn 200 và `perNode: []`. FAIL → gọi `scrape` ngay trước và sau `k6.run` cho mọi node `service` của `rec.graph` → PASS.
- [ ] **Step 6: Test Drawer:** Drawer nhận thêm prop `nodeLabels: Record<string, string>` (App dựng từ `nodes`; thiếu nhãn thì hiện `nodeId`).
  - b 1000 ms, a 5 ms → heading `Time per service`, dòng đầu là b và có `Slowest`.
  - 12 ms và 11 ms → không có `Slowest`.
  - `perNode: []` → `Per-service times unavailable`.

  FAIL → làm bảng (cột: service, requests, own ms, total ms) → PASS.
- [ ] **Step 7:** Commit `feat(load): show how long each service takes`.

### Task 4: Canvas sống qua refresh

**Files:** Modify `web/src/store.ts` · Test `web/src/store.test.ts`

**Interfaces — Produces:** localStorage key `sydes-graph`, `version: 1`; `restoreGraph(graph: Graph): void` trên store.

- [ ] **Step 1: Test**
  - Sau `addNode('service')`, `localStorage['sydes-graph']` chứa node với đúng `id, type, position, data`, và không chứa `selectedId`.
  - Khôi phục (`useGraphStore.persist.rehydrate()`) canvas có `n1`, `n3` rồi `addNode` → id `n4`.
  - `rehydrate()` với `{"state":{"nodes":null},"version":1}` và với chuỗi `{hỏng` → `nodes` là `[]`.
  - `restoreGraph`: node còn trên canvas giữ vị trí; node đã xóa trở lại; node thừa biến mất; `toGraph()` bằng graph đưa vào.
- [ ] **Step 2:** `npm --prefix web run test -- store.test.ts` → FAIL.
- [ ] **Step 3:** Bọc store bằng `persist` với `partialize`, và `merge` chỉ nhận khi `nodes` và `edges` là mảng. Bỏ `idCounter`; id mới = số lớn nhất dạng `n<số>` trên canvas, cộng 1. `restoreGraph` dùng chung phần dựng node với `loadExample`.
- [ ] **Step 4:** → PASS. Commit `feat(web): keep the drawing across refreshes`.

### Task 5: Nối lại run sau refresh

**Files:** Modify `src/agent/{runs,server}.ts`, `web/src/{api.ts,App.tsx}` · Test `src/agent/run.test.ts`, `web/src/App.test.tsx`

**Interfaces — Consumes:** `LoadResult` (Task 3). **Produces:**

```ts
// GET /api/runs → ActiveRun[]; api.runs()
interface ActiveRun { runId: string; state: RunState; error?: string; graph: Graph; lastLoad?: LoadResult; loadInFlight: boolean }
// RunStatus thêm: lastLoad?, loadInFlight?   |   RunStore.active(): RunRecord[]
// App state: runGraph: Graph | null, runSeq: number
```

- [ ] **Step 1: Test agent:** `/api/runs` có run đang chạy kèm `graph`; sau `/api/stop` thì `[]`. `/api/status` có `loadInFlight: false`. FAIL → làm → PASS.
- [ ] **Step 2: Test App**
  - `/api/runs` có run `saga` đang chạy, canvas trống → canvas nhận graph, `Stop` bật, WebSocket mở tới `/api/metrics/saga`.
  - Hai run, canvas là `b` → gắn vào `b`.
  - Canvas có sẵn node, `/api/runs` lỗi mạng → node còn, có banner lỗi.
  - Status trả `loadInFlight: true` → nút tải hiện `Running load…` và bị khóa; lần poll sau có `lastLoad` → bảng kết quả hiện.
  - Run bị lỗi, rồi Run lại **cùng `runId`** và status trả `running` → badge `Running` (hiện đang kẹt ở `Warming up`).
- [ ] **Step 3:** `npm --prefix web run test -- App.test.tsx` → FAIL.
- [ ] **Step 4:** Effect mở trang gọi `api.runs()`; phản hồi không phải mảng coi như rỗng (mock cũ trả `{}`); bỏ qua nếu người dùng đã bấm Run trước. Effect poll và WebSocket phụ thuộc thêm `runSeq`; `onRun` tăng `runSeq`, đặt `runGraph`, xóa `lastLoad`.
- [ ] **Step 5:** → PASS. Commit `feat: reattach to a running experiment after refresh`.

### Task 6: Báo lệch

**Files:** Create `web/src/drift.ts`, `web/src/drift.test.ts` · Modify `web/src/{App.tsx,Drawer.tsx,metrics-store.ts,nodes/SdsNode.tsx}`, `src/agent/server.ts` · Test các file tương ứng, `src/agent/metrics-ws.test.ts`

**Interfaces — Consumes:** `runGraph` (Task 5), `restoreGraph` (Task 4). **Produces:** `hasDrifted(running: Graph, drawing: Graph): boolean`; metric frame thêm `nodeId?: string`; `useMetricsStore.byNode: Record<string, MetricEntry & { service: string }>` thay `byService`, khóa `nodeId ?? service`.

- [ ] **Step 1: Test `hasDrifted`**

| Thay đổi | Lệch |
|---|---|
| không đổi; đảo thứ tự node và cạnh | không |
| đổi `loadRate`, `loadBodyKb` | không |
| thiếu `config` so với `{latencyMs: 0, errorRate: 0}`; `partitions` thiếu so với 1 | không |
| đổi latency, tên, `experimentId`; thêm node; bỏ cạnh; đảo chiều cạnh | có |

- [ ] **Step 2:** FAIL → viết `drift.ts` → PASS.
- [ ] **Step 3: Test metric theo id:** WS frame có `nodeId: 'o'` cho `order-service`; đổi tên node `o` trong store vẫn hiện `cpu`. FAIL → agent tra slug → id từ `rec.graph`, web đổi sang `byNode` → PASS.
- [ ] **Step 4: Test App khi đang chạy**
  - Đổi latency → có câu báo lệch, `Run load` bị khóa. `Discard changes` → câu báo mất, latency về cũ.
  - `Restart with changes` → gọi `/api/run` với graph mới, câu báo mất.
  - Đổi experiment `a` thành `b` rồi Run → thứ tự gọi: `/api/compile`, `/api/stop` (`a`), `/api/run` (`b`).
  - Như trên nhưng compile trả 400 → **không** gọi `/api/stop`, có lỗi. Stop thất bại → không gọi `/api/run`.
  - Có `lastLoad` và bị lệch → Drawer hiện `Before your changes`.
- [ ] **Step 5:** FAIL → làm → PASS. `Restart with changes` dùng lại `onRun`; khóa khi đang warm-up hoặc đang tải.
- [ ] **Step 6:** Commit `feat(web): warn when the drawing no longer matches the run`.

### Task 7: Chứng minh trên Docker thật

**Files:** Create `src/agent/saga-latency.smoke.test.ts`, `src/agent/slowest-service.smoke.test.ts` · Modify `CLAUDE.md`, `AGENTS.md` (mục Agent HTTP API)

- [ ] **Step 1:** Hai smoke test theo mẫu `agent.smoke.test.ts`, mỗi file một `experimentId` riêng để chạy song song, dọn stack trong `finally`:
  - `saga-db`, target `o` 20 req/s trong 5 giây → `perTarget[0].latencyAvgMs < 50`.
  - `service-pair`, node `b` latency 1000, target `a` 50 req/s trong 5 giây → `perNode[0].nodeId === 'b'`, `ownMs` của `a` `< 100`, `saturated === false`.
- [ ] **Step 2:** `RUN_DOCKER=1 npx vitest run src/agent/saga-latency.smoke.test.ts src/agent/slowest-service.smoke.test.ts` → PASS.
- [ ] **Step 3:** Chạy song song `npm test`, `npm run typecheck`, `npm --prefix web run test`, `npm --prefix web run build` → tất cả PASS.
- [ ] **Step 4:** Trên trình duyệt: chạy `lb-scaling`, refresh, Stop → `docker ps` không còn container `sds-lbdemo-*`.
- [ ] **Step 5:** Ghi `GET /api/runs` và `perNode` vào docs. Commit `test: prove latency and slowest service on real Docker`.
