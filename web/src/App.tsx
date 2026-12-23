import { useEffect, useMemo, useRef, useState } from 'react';
import type { BoardScene } from './board/board.js';
import { GEN, KIND_NAME, cables, targets, toGraph } from './design.js';
import { hasDrifted } from './drift.js';
import { useLive } from './live-store.js';
import { facts as factsOf, flow } from './live.js';
import { lampOf, noteOf } from './scene.js';
import { useDesign } from './store.js';
import { Dock } from './ui/Dock.js';
import { LogDrawer } from './ui/LogDrawer.js';
import { Panel } from './ui/Panel.js';
import { Shelf } from './ui/Shelf.js';
import { Stage, type StageHandle } from './ui/Stage.js';
import { TopBar } from './ui/TopBar.js';
import { useCompile } from './use-compile.js';
import { useRun, type Measured } from './use-run.js';
import { judge } from './verdict.js';

/** The time, renewed every second while something on screen counts. */
function useClock(on: boolean): number {
  const [time, setTime] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    setTime(Date.now());
    const timer = setInterval(() => setTime(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return time;
}

export function App() {
  const { design, selected, unreadable } = useDesign();
  const now = useLive((s) => s.now);
  const run = useRun();
  const stage = useRef<StageHandle>(null);
  const [log, setLog] = useState<string | null>(null); // the part whose lines are shown, '' = all, null = closed

  const graph = useMemo(() => toGraph(design), [design]);
  const check = useCompile(graph);
  const { state, runGraph, runId, services, load } = run;
  const running = state === 'running';
  // Parts are matched by id, and two designs can share ids, so numbers show only on the design that is running.
  const live = runGraph !== null && runGraph.experimentId === graph.experimentId;
  const drifted = useMemo(() => runGraph !== null && hasDrifted(runGraph, graph), [runGraph, graph]);
  const time = useClock(running || load !== null);
  const loadTargets = load?.targets ?? NONE;

  const facts = (id: string) =>
    live && running && runGraph.nodes.some((n) => n.id === id && n.type === design.nodes.find((m) => m.id === id)?.type)
      ? factsOf(runGraph, id, now, loadTargets) : null;
  const lamp = (id: string) => {
    const node = live ? runGraph.nodes.find((n) => n.id === id) : undefined;
    return node ? lampOf(node, runId!, state, services) : 'off';
  };
  const ready = services === null || (running && services.length === 0) ? null
    : runGraph?.nodes.filter((n) => lampOf(n, runId!, state, services) === 'on').length ?? 0;

  const scene = useMemo((): BoardScene => ({
    parts: [
      { id: GEN, kind: 'gen', label: KIND_NAME.gen, note: noteOf(design, GEN, null), ...design.places[GEN]!, dial: targets(design.nodes).reduce((s, t) => s + t.rate, 0) / 1000 },
      ...design.nodes.map((n) => ({
        id: n.id, kind: n.type, label: n.label, note: noteOf(design, n.id, facts(n.id)), ...design.places[n.id]!,
        ...(n.type === 'kafka' ? { lanes: n.config?.partitions ?? 1 } : {}), lamp: lamp(n.id),
      })),
    ],
    cables: cables(design),
    board: design.board,
    selected,
    flow: live && running ? flow(runGraph, now, loadTargets) : null,
  }), [design, selected, now, live, running, runGraph, loadTargets, state, services, runId]);

  const ours = (m: Measured | null) => (m && m.graph.experimentId === graph.experimentId ? m : null);
  const last = ours(run.last);

  // A goal reached on the design that is still on the board deserves a party, once.
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (!last || seen.current === last.result.startedAt) return;
    const fresh = seen.current !== null; // null: it was already there when the page opened
    seen.current = last.result.startedAt;
    if (fresh && !drifted && judge(last.result, last.graph, design.goal).met) stage.current?.celebrate();
  }, [last, drifted, design.goal]);
  useEffect(() => { if (load) seen.current ??= 0; }, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.matches('input:not([type=range]), select, textarea');
      if (typing || document.querySelector('dialog[open]')) return;
      const s = useDesign.getState();
      if (e.metaKey || e.ctrlKey) {
        if (e.key.toLowerCase() !== 'z') return;
        e.preventDefault();
        if (e.shiftKey) s.redo(); else s.undo();
      } else if (e.key === 'Escape') s.select(null);
      else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selected) {
        e.preventDefault();
        if (cables(s.design).some((c) => c.id === s.selected)) s.cut(s.selected); else s.remove(s.selected);
      } else if (e.key === '0') stage.current?.view('fit');
      else if (e.key === '+' || e.key === '=') stage.current?.view('in');
      else if (e.key === '-') stage.current?.view('out');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const hint = unreadable && design.nodes.length === 0 ? 'Your last drawing could not be read, so this is a new board.'
    : design.nodes.length === 0 ? 'Drag a part onto the board, then pull a cable from its white plug.'
    : state === 'starting' ? 'Containers are starting. Kafka can take up to 30 seconds.'
    : running && !drifted ? 'Everything is running. Send traffic and watch where it piles up.'
    : `Your goal: an average under ${design.goal} ms. Build, start, then send traffic.`;

  return (
    <div className="app">
      <TopBar run={run} />
      <Shelf take={(kind, e) => stage.current?.take(kind, e)} />
      <div className="middle">
        {run.error && <div className="alert" role="alert"><span>{run.error}</span><button className="btn small" onClick={run.dismiss}>Dismiss</button></div>}
        <Stage ref={stage} scene={scene} hint={hint} logOpen={log !== null} onLog={() => setLog(log === null ? '' : null)} />
        {log !== null && <LogDrawer run={run} part={log} onPart={setLog} onClose={() => setLog(null)} />}
      </div>
      <Panel run={run} live={live} now={now} facts={facts} last={last} time={time} openLog={setLog} />
      <Dock run={run} graph={graph} check={check} drifted={drifted} ready={ready} last={last} previous={ours(run.previous)} time={time} />
    </div>
  );
}
const NONE: never[] = [];
