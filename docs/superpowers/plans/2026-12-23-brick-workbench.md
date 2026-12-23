# Brick Workbench Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Replace the React Flow UI with a 3D board where people build a system from bricks, run it, and read real numbers and logs.

**Architecture:** `web/src/board/` is a plain three.js class: design in, user actions out; it never imports React, the stores or the API. Everything that decides something (rates, verdict, layout, legality, saved data) is a pure function with tests. React renders the panels around the board; run lifecycle moves from `App.tsx` into `use-run.ts` unchanged in behaviour.

**Tech Stack:** React 18, Zustand 5, three 0.188, Vite, vitest. `@xyflow/react` goes. Tailwind goes too: the new screen is one small stylesheet taken from the approved mockup, and nothing would use the utilities.

**Spec:** `docs/superpowers/specs/2026-12-23-brick-workbench-design.md`. Branch `feat/brick-workbench` from `feat/live-numbers`.

## Global Constraints

- No number on screen that was not measured. Unknown is "—" or "No live data" (nothing new for 5 s), never 0 and never the last value.
- The graph sent to the agent keeps its format. `experimentId` = slug of the free display name.
- Generator: exactly one, cannot be removed. Cable to a service or LB = that node's `loadRate`; connecting sets 100, removing deletes `loadRate` and `loadBodyKb`.
- Kafka → worker is drawn that way and stored `worker → kafka`. `service → db` cannot be drawn; saved ones open and explain themselves.
- Goal default 100 ms, minimum 1. Verdict order: 500 culprit, 503 → Kafka, worker behind, slowest (only when `perNodeComplete`), none.
- At most one solid red button at a time. Cubes: 1/10 speed, at most 600.
- Everything the pointer can do, the keyboard can do. Reduced motion respected. No WebGL → a message.
- No `Co-Authored-By` in commits. Nothing is pushed.

## Review Focus

- The saved drawing has settings the fields cannot show (rate 5000, latency 2.5): it opens, the value is visible, nothing is silently changed.
- A part is renamed or removed while its run is live: numbers stay with the node id; the panel does not crash on a missing part.
- A compile reply arrives after a newer edit: ignored. The agent is down: Start is locked and says why, the drawing stays.
- The live socket drops mid-run: it reconnects, the chart shows a gap, rates are not computed across the gap from a restarted container.
- A slow machine or hidden tab: a frame step is capped, so parts do not jump.

## Added after the supervisor's check of this plan

- A 1 s tick drives staleness: old values become null, the chart gets a gap, `Flow` is cleared.
- The agent puts `startedAt` in every load result; `last` moves to `previous` only when it changes.
- A result is kept with the graph it was measured on (`{result, graph}`); "Before your changes" and the lock on sending after a change stay.
- Part ids are random and never reused. Live numbers show only when the board is the running design (same `experimentId`) and id and type match `runGraph`.
- `flow(runGraph, readings, loadTargets)` turns rates into cable rates: service → service = finished − failedOwn, service → Kafka = ok. Unknown means no cubes. Generator cables use the active load's `targets`; the generator counts as another caller for LB totals.
- The status poll retries after a failed request; lamps are unknown meanwhile. `mark()` clears `readings`.
- Also in Task 5: CPU/RAM under "More" with its sentence, the slow-motion note, board size buttons, arrow keys, notice for unreadable saved data.
- `web/` gets a `typecheck` script. Tailwind also leaves `vite.config.ts` and `index.css`.

## Files

| File | Holds |
|---|---|
| `web/src/design.ts` | Types, `GEN`, `cables()`, `canConnect()`, `connect()`, `cut()`, `layout()`, `fits()`, `targets()`, `toGraph()`, `readSaved()` |
| `web/src/store.ts` | Zustand: `design`, `selected`, undo/redo, persist v2 |
| `web/src/live.ts`, `live-store.ts` | Rates between two frames, `facts()`; history and restart marks |
| `web/src/verdict.ts` | Average, goal, culprit |
| `web/src/use-run.ts`, `use-compile.ts` | Run lifecycle; debounced compile check |
| `web/src/board/{board,parts,cables,traffic,labels,camera,spring}.ts` | The 3D scene |
| `web/src/ui/{TopBar,Shelf,Stage,Panel,Numbers,Dock,LogDrawer,Details,NumberField}.tsx` | Panels |

Deleted: `Canvas`, `edges/FlowEdge`, `nodes/*`, `Drawer`, `Inspector`, `Palette`, `RunBadge`, `metrics-store` and their tests.

### Task 1: The drawing (`design.ts`, `store.ts`)

**Produces:**
```ts
type PartKind = NodeType | 'gen';  const GEN = '@generator';
interface Design { name: string; nodes: GraphNode[]; edges: GraphEdge[]; places: Record<string, {x:number; z:number}>; board: {w:number; h:number}; goal: number }
interface Cable { id: string; from: string; to: string; kind: 'request'|'event'|'write'; dead?: boolean } // flow direction; dead = service → db
cables(d): Cable[]; canConnect(d, from, to): true | string; connect(d, from, to): Design; cut(d, cableId): Design
layout(nodes, edges): { places; board }; fits(d, id, x, z): boolean; freeSpot(d, kind): {x,z}|null; targets(nodes): LoadTarget[]; toGraph(d): Graph; fromGraph(graph, name?): Design; readSaved(raw): Design|null
store: design, selected, edit(change, mergeKey?), undo(), redo(), open(design), select(id)
```

- [ ] Tests first: `layout` puts service → kafka → worker → db in increasing columns with a one-cell gap, LB children stacked, no overlap for every example and for a 12-part graph with a loop; `connect` with Kafka → worker stores `worker→kafka`; generator connect sets 100 and cut clears rate and body; only the kinds of parts are checked while drawing (how many cables a part may have stays the compiler's rule); service → db refused but listed as `dead` when present; `toGraph(name 'My Shop')` gives `my-shop`; v1 data keeps nodes and edges and gets places; damaged data gives null; undo/redo covers parts, cables, settings, board; edits with the same key within 1 s undo as one; saved state is version 2.
- [ ] Implement, tests green, commit.

### Task 2: Numbers (`live.ts`, `live-store.ts`, `verdict.ts`)

**Consumes:** agent `FrameEntry`, `LoadResult`. **Produces:**
```ts
type Reading = FrameEntry; interface Rates { arriving?; finished?; ownMs?; failed?; consumed?; published?; writes? } // undefined = not known
rates(prev: Reading|undefined, now: Reading): Rates
facts(graph, nodeId, view): { title; value: number|null; unit; short: string; cap?: number; rows: [string,string][] }
live-store: readings, rates, seenAt, history: Record<id,[t, number|null][]>, marks; push(frame, now), mark(now), reset()
judge(result, graph, goal): { avg: number|null; met: boolean; status: string; title: string; detail: string; nodeId?: string }
```

- [ ] Tests first: arriving = (Δfinished + ΔinFlight)/dt from `at`; same `at` twice gives no new rate; a total that shrinks gives undefined for that step; own time undefined when nothing finished; a Kafka with one silent worker has no "Leaving"; LB total "—" if a child has another caller; a stale reading (5 s) gives null; history survives `mark()`; worker with 0 ms has no cap; idle worker text when workers > partitions. Judge: each rule, 502 never blamed, incomplete timing names nobody slow, workers unknown → "Could not check the workers" and not met, saturated → not met, average weighted by requests.
- [ ] Implement, commit.

### Task 3: Run lifecycle (`use-run.ts`, `use-compile.ts`, agent `services` while starting)

**Produces:** `useRun(): { state, runGraph, services, load, loading, last, previous, error, dismiss, launching, start(), stop(), send(sec), stopTraffic(), stopped }`, `useCompile(graph): { ok, message, nodeId?, compose? , checking }`.

- [ ] Port every lifecycle case of `App.test.tsx` to the hook through `renderHook` (reattach, matching run preferred, agent unreachable, load already running, recover after a failed run, rename stops the old run after compile, compile failure leaves it alone, failed stop, unknown runId text). New: `last` moves to `previous` and both survive a restart; stopped load → `stopped`, no error; the socket reopens 1 s after closing while running; late compile reply ignored; compile waits 300 ms; an empty board makes no call.
- [ ] Agent: `/api/status` lists containers while `starting` too, so the lamps can come on one by one; test with `FakeRunner`; a failing `ps` during start does not fail the request.
- [ ] Implement, commit.

### Task 4: The board (`web/src/board/`)

**Produces:**
```ts
class Board { constructor(host: HTMLElement, on: BoardEvents, calm: boolean); show(scene: BoardScene): void; view(k:'fit'|'in'|'out'|'full'): void; tool(t:'turn'|'move'): void; take(kind, ev: PointerEvent): void; dispose(): void }
interface BoardScene { parts: {id, kind, label, note, x, z, lanes?, lamp:'off'|'wait'|'on'|'bad'}[]; cables: Cable[]; w; h; selected: string|null; flow: Flow|null }
interface Flow { rate: Record<cableId, number>; inside: Record<nodeId, number>; perCube: number }
interface BoardEvents { select(id|null); move(id,x,z); add(kind,x,z); connect(from,to); remove(id); resize(w,h); say(text|null); zoom(percent) ; may(from,to): true|string }
```
- [ ] Pure parts with tests: `cubesPer(flow)` keeps total ≤ 600 with 1, 2, 5, 10… per cube; `placeLabels()` leaves no two names overlapping and drops the unselected note first; `path()` starts and ends at the plugs.
- [ ] Port the mockup scene to typed modules. The drag position lives in the board; the store only hears about the drop, so one drag is one undo.
- [ ] Commit.

### Task 5: The screen (`ui/*`, `App.tsx`, `index.css`)

- [ ] Component tests (board mocked at the module boundary, as jsdom has no WebGL): Start locked with the compiler's sentence, clicking it selects the part; each state shows at most one solid button; one generator cable → slider changes that `loadRate`; two → total and per-cable edit; "Connect to" works by keyboard; percent shown, 0–1 stored; Kafka balance hint; "Restart with changes" and "Discard"; "Measuring, 12 of 30 s"; "Stopped early, no average"; Details table; log filters, pause; no-WebGL message; compose file view.
- [ ] Implement, delete the old UI, drop the two dependencies, `npm --prefix web run build`, commit.

### Task 6: Prove it

- [ ] Real browser and Docker, 1440×900 and 1100×720: the six "Done when" points of the spec, every row of its section 5, keyboard only build, reduced motion, 20 parts/600 cubes ≥ 50 fps.
- [ ] Drop `lines` from `/api/logs` and `withoutTimestamps`; update `CLAUDE.md`, README, run-app skill, UI report. All suites. Commit. Supervisor review, one fix pass.
