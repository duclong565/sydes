import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type ActiveRun, type Brick, type Build, type Level, type Outcome } from '../api.js';
import type { BoardScene } from '../board/board.js';
import { pictures } from '../board/models.js';
import { GEN, KIND_NAME, cables, canConnect, cut, fits, labelOf, moved, resized, smallest, targets, without, type Design } from '../design.js';
import { useClock, useKeys } from '../hooks.js';
import { useLive } from '../live-store.js';
import { facts, flow, num } from '../live.js';
import { lampOf, noteOf } from '../scene.js';
import { Connections } from '../ui/Connections.js';
import { Dialog } from '../ui/Dialog.js';
import { Stage, type BoardActions, type StageHandle } from '../ui/Stage.js';
import { useCheck, type Check } from '../use-compile.js';
import { isLevelRun, said, stopRun } from '../use-run.js';
import { brickOf, buildOf, graphOf, keyOf, left, put, reopen, setting, spent, startBoard, wire } from './board.js';
import { useProgress } from './store.js';
import { useLevelRun } from './use-level-run.js';

const [MAX_REFUSED, ALL] = [0.01, 0.95]; // the agent decides with the same numbers
const nameOf = (level: Level, key: string): string => level.bricks.find((b) => b.key === key)?.name ?? key;
const NONE: string[] = [];
const WAIT = 'Wait until this run is over, or stop it.';
const HINT_NAMES = ['Where to look', 'The idea', 'Show me one step'];
const percent = (share: number): string => `${share > 0 && share < 0.01 ? '<1' : num(share * 100)}%`;
const Icon = ({ d }: { d: string }) => <svg viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;

/** What happened, in facts. No advice: that would give the answer away. */
function story(level: Level, d: Design, o: Outcome): [title: string, detail: string] {
  if (o.result === 'unclear') return ['Not measured', o.problem ?? 'Your computer was too busy to measure this fairly. This run does not count.'];
  if (o.result === 'passed') return ['Goal reached', `${num(level.traffic.rate * level.traffic.durationSec)} requests sent. ${level.sources?.some((s) => s.mayFail) ? 'The ones that count were' : 'They were'} answered in ${num(o.avgMs ?? 0)} ms on average.`];
  const { jam, behind } = o;
  if (behind) return [`${labelOf(d, behind.nodeId)} fell behind`, `It finished ${num(behind.perSec)} events a second. ${num(behind.waiting)} were still waiting in the queue.${behind.idle ? ` ${behind.idle === 1 ? 'One worker' : `${behind.idle} workers`} got nothing to do.` : ''}`];
  const missed = o.work?.filter((w) => w.done < w.of * ALL).sort((a, b) => a.done - b.done)[0];
  if (missed) return [`${nameOf(level, missed.brick)} did not see every request`, `It handled ${num(missed.done)} of ${num(missed.of)}.`];
  const full = (o.refused ?? 0) > MAX_REFUSED;
  if (jam && full && jam.refusedPerSec > 0) {
    const calls = cables(d).filter((c) => c.from === jam.nodeId).map((c) => labelOf(d, c.to)).join(' and ');
    const held = calls && jam.waitMs > jam.ownMs ? ` Each one kept its place for ${num(jam.ownMs + jam.waitMs)} ms, and ${num(jam.waitMs)} ms of that was waiting for ${calls}.` : '';
    return [`${labelOf(d, jam.nodeId)} was full`, `${num(jam.perSec)} requests came in each second. It turned away ${num(Math.max(1, jam.refusedPerSec))} of them.${held}`];
  }
  const title = full || o.avgMs === null ? `${percent(o.refused ?? 1)} of the requests failed` : `${num(o.avgMs)} ms. The goal is under ${num(level.goalMs)}`;
  return [title, !jam ? 'Not every part could be measured.' : full ? '' : `${labelOf(d, jam.nodeId)} keeps every request for ${num(jam.ownMs)} ms.`];
}

/** Level 0 says one thing at a time, and moves on when it is done. */
function coach(d: Design, check: Check, run: ReturnType<typeof useLevelRun>, outcome: Outcome | null, failedBefore: boolean): string {
  const has = (key: string) => d.nodes.some((n) => keyOf(n.id) === key);
  if (run.busy) return run.load ? 'Each cube is a request. The ones on the brick are waiting for an answer.' : 'Starting a real container on your computer.';
  if (outcome?.result === 'passed') return '';
  if (has('slow')) return failedBefore ? 'Too slow. Click the brick of Slow menu, then press Remove part.' : 'This menu page already works. Press Run it and see how fast it is.';
  if (!has('quick')) return 'Drag Quick menu onto the board. It takes 40 ms.';
  return check.ok ? 'Same traffic as before. Run it again.' : 'Pull a cable from the white plug on the traffic generator to Quick menu.';
}

export function Play({ level, next }: { level: Level; next: Level | null }) {
  const { keep, mark, seen } = useProgress();
  const failed = useProgress((s) => s.failed[level.id]) ?? NONE;
  const saved = useProgress((s) => s.boards[level.id]);
  const d = useMemo(() => reopen(level, saved), [level, saved]);
  const [selected, select] = useState<string | null>(null);
  const [hints, setHints] = useState(0);
  const [call, setCall] = useState<string | null>(null);
  const [asking, setAsking] = useState<ActiveRun[] | null>(null); // the person's own systems that would have to stop
  const [problem, setProblem] = useState<string | null>(null);
  const [previous, setPrevious] = useState<Outcome | null>(null);
  const run = useLevelRun(level.id);
  const now = useLive((s) => s.now);
  const stage = useRef<StageHandle>(null);
  const held = useRef<Brick | null>(null);
  const images = useMemo(() => pictures(['service', 'lb', 'kafka', 'worker', 'db']), []);

  const build = useMemo(() => buildOf(d), [d]);
  const key = JSON.stringify(build);
  const check = useCheck(key, (k) => api.checkLevel(level.id, JSON.parse(k) as Build));
  const live = run.run !== null && run.run.key === key; // the board is what ran
  const outcome = live ? run.outcome : null;
  const time = useClock(run.busy);
  const busy = useRef(false);
  busy.current = run.busy;

  /** Moving parts around is always fine. Anything that changes the build waits for the run to end. */
  const board = () => reopen(level, useProgress.getState().boards[level.id]);
  const edit = (change: (d: Design) => Design) => { const old = board(); const next = change(old); if (next !== old) keep(level.id, next); };
  const rebuild = (change: (d: Design) => Design) => { if (!busy.current) edit(change); };
  const remove = (id: string) => { if (id !== GEN && !busy.current) { rebuild((o) => without(o, id)); select(null); } };
  const drop = (id: string) => { if (busy.current) return; if (cables(board()).some((c) => c.id === id)) { rebuild((o) => cut(o, id)); select(null); } else remove(id); };
  const actions: BoardActions = {
    select, remove,
    move: (id, x, z) => edit((o) => moved(o, id, x, z)),
    add: (_kind, x, z) => { const b = held.current; if (b) rebuild((o) => put(level, o, b, { x, z })); },
    connect: (from, to) => rebuild((o) => wire(level, o, from, to)),
    resize: (w, h) => edit((o) => resized(o, w, h)),
    free: (id, kind, x, z) => fits(board(), id ?? '', x, z, kind),
    may: (from, to) => busy.current ? WAIT
      : from === GEN && level.sources && !level.sources.some((s) => to === `${s.brick}-1`) ? `In this level the traffic goes to ${level.sources.map((s) => nameOf(level, s.brick)).join(' and ')}.`
      : from === GEN && !level.sources && cables(board()).some((c) => c.from === GEN) ? 'The traffic has one cable in this level. Cut the old one first.' : canConnect(board(), from, to),
    smallest: () => smallest(board()),
  };
  useKeys(stage, selected, { select, drop });

  const go = () => { setProblem(null); select(null); if (outcome) setPrevious(outcome); run.start(graphOf(level, d), build, key); };
  async function tryIt(): Promise<void> {
    try {
      const own = (await api.runs()).filter((r) => !isLevelRun(r.runId));
      if (own.length > 0) setAsking(own); else go();
    } catch (e) { setProblem(said(e)); }
  }
  async function stopOwn(): Promise<void> {
    const own = asking!;
    setAsking(null);
    try { for (const r of own) await stopRun(r.runId); go(); } catch (e) { setProblem(said(e)); }
  }

  // Once per run: remember what it proved.
  const judged = useRef<Outcome | null>(null);
  useEffect(() => {
    if (!outcome || judged.current === outcome) return;
    judged.current = outcome;
    if (outcome.result === 'passed') { mark(level.id, { done: true }); stage.current?.celebrate(); }
    if (outcome.result === 'failed') {
      if (call && culprit && keyOf(culprit) === call) mark(level.id, { called: true });
      seen(level.id, key);
    }
  }, [outcome]);
  useEffect(() => { if (!run.busy && !live) { setCall(null); } if (run.outcome && !live) setPrevious(run.outcome); }, [key]);

  const graph = run.run?.graph;
  const running = live && run.state === 'running';
  const culprit = outcome?.behind?.nodeId ?? outcome?.jam?.nodeId;
  const scene = useMemo((): BoardScene => ({
    parts: [
      { id: GEN, kind: 'gen', label: KIND_NAME.gen, note: `${num(level.traffic.rate)} requests/s`, ...d.places[GEN]!, dial: level.traffic.rate / 1000 },
      ...d.nodes.map((n) => ({
        id: n.id, kind: n.type, label: n.label, ...d.places[n.id]!,
        ...(n.type === 'kafka' ? { lanes: n.config?.partitions ?? 1 } : {}),
        note: running && run.busy ? noteOf(d, n.id, facts(graph!, n.id, now, run.load?.targets ?? [])) : setting(brickOf(level, n.id)!),
        lamp: culprit === n.id ? 'bad' as const : live ? lampOf(n, run.run!.id, run.state, run.services) : run.busy ? 'wait' as const : 'off' as const,
      })),
    ],
    cables: cables(d), board: d.board, selected,
    flow: running && run.busy ? flow(graph!, now, run.load?.targets ?? targets(d.nodes)) : null,
  }), [d, selected, now, live, running, run.busy, run.state, run.services, run.load, outcome, level, graph]);

  const { durationSec, rate } = level.traffic;
  const gone = run.load ? Math.min(durationSec, Math.max(0, Math.floor((time - run.load.startedAt) / 1000))) : 0;
  const status = !run.busy ? (check.ok ? 'Ready.' : check.message)
    : run.load ? (gone < durationSec ? `Sending traffic, ${gone} of ${durationSec} s` : 'Collecting the results')
    : run.state === 'running' ? 'Collecting the results' : d.nodes.some((n) => n.type === 'kafka') ? 'Starting containers. The queue needs about 15 seconds' : 'Starting containers';
  const hint = level.id === 0 ? coach(d, check, run, outcome, failed.length > 0)
    : run.busy ? (run.load ? 'Watch where the cubes pile up.' : 'Starting your containers.')
    : d.nodes.length === 0 ? 'Drag a brick onto the board, then pull a cable from its white plug.' : '';

  const part = selected && selected !== GEN ? d.nodes.find((n) => n.id === selected) : undefined;
  const links = selected && (part || selected === GEN) ? <Connections id={selected} design={d} may={actions.may} connect={actions.connect} select={select} /> : null;
  const cable = cables(d).find((c) => c.id === selected);
  const limit = level.budget ?? level.maxParts;
  const used = level.budget ? spent(level, d) : d.nodes.length;
  const callable = level.bricks.filter((b) => (b.type === 'service' || b.type === 'worker') && d.nodes.some((n) => keyOf(n.id) === b.key));
  const measured = outcome && outcome.result !== 'unclear' ? outcome : null;
  const answers = measured ? measured.avgMs !== null && measured.avgMs <= level.goalMs && (measured.refused ?? 1) <= MAX_REFUSED || null : null;
  const safe = level.sources?.filter((s) => !s.mayFail).map((s) => nameOf(level, s.brick)).join(' and ');
  const goals: [text: string, ok: boolean | null, now: string][] = [
    [`${level.sources?.some((s) => s.mayFail) ? `${safe} answers` : 'Answers'} in under ${num(level.goalMs)} ms`, measured && measured.avgMs !== null && measured.avgMs <= level.goalMs, measured ? (measured.avgMs === null ? 'none' : `${num(measured.avgMs)} ms`) : ''],
    ['At most 1% refused', measured && (measured.refused ?? 1) <= MAX_REFUSED, measured ? percent(measured.refused ?? 1) : ''],
    // Looked at only when the answers were fine.
    ...(level.keepUp ? [['Workers keep up', answers && !outcome?.behind, answers ? (outcome?.behind ? `${num(outcome.behind.waiting)} left` : '') : '']] as typeof goals : []),
    ...(level.every ?? []).map((k): (typeof goals)[0] => { const w = answers ? outcome?.work?.find((x) => x.brick === k) : undefined; return [`${nameOf(level, k)} sees every request`, w ? w.done >= w.of * ALL : null, w ? percent(Math.min(1, w.done / w.of)) : '']; }),
  ];
  const [title, detail] = outcome ? story(level, d, outcome) : ['', ''];
  const called = outcome?.result === 'failed' && call ? level.bricks.find((b) => b.key === call)?.name : undefined;
  const right = culprit !== undefined && keyOf(culprit) === call;
  const alert = problem ?? run.error;
  return (
    <div className="app level">
      <header className="top">
        <b className="brand">sydes</b>
        <button className="btn" onClick={() => { location.hash = 'levels'; }}>All levels</button>
        <h1>{level.id}. {level.title}</h1>
      </header>
      <nav className="shelf" aria-label="Bricks">
        <h2>Your bricks</h2>
        <div className="bricks">
          {level.bricks.map((b) => (
            <button key={b.key} disabled={left(d, b) < 1 || run.busy} onClick={() => rebuild((o) => put(level, o, b))}
              onPointerDown={(e) => { if (e.button !== 0) return; e.preventDefault(); e.currentTarget.releasePointerCapture?.(e.pointerId); held.current = b; stage.current?.take(b.type, e); }}>
              {images[b.type] && <img src={images[b.type]} alt="" />}<b>{b.name}</b><small>{setting(b)}</small><small>{b.cost ? `Costs ${b.cost}, ` : ''}{left(d, b)} left</small>
            </button>
          ))}
        </div>
      </nav>
      <div className="middle">
        {alert && <div className="alert" role="alert"><span>{alert}</span><button className="btn small" onClick={() => { setProblem(null); run.dismiss(); }}>Dismiss</button></div>}
        <Stage ref={stage} scene={scene} actions={actions} hint={hint} />
      </div>
      <aside className="side" aria-label="The order">
        <h2>The order</h2>
        <p>{level.story}</p>
        {level.sources
          ? level.sources.map((s) => <div className="row" key={s.brick}><span>To {nameOf(level, s.brick)}{s.mayFail && ', may fail'}</span><b>{num(s.rate)} requests/s{s.bodyKb ? `, ${s.bodyKb} KB each` : ''}</b></div>)
          : <div className="row"><span>Traffic</span><b>{num(rate)} requests/s{level.traffic.bodyKb ? `, ${level.traffic.bodyKb} KB each,` : ''} for {durationSec} s</b></div>}
        <ul className="goals">
          {goals.map(([text, ok, value]) => (
            <li key={text} data-ok={ok ?? undefined}>
              <i role="img" aria-label={ok === null ? 'Not measured yet' : ok ? 'Met' : 'Missed'}>{ok !== null && <Icon d={ok ? 'm5 13 5 5 9-11' : 'M6 6l12 12M18 6 6 18'} />}</i><span>{text}</span><b>{value}</b>
            </li>
          ))}
        </ul>
        {limit !== undefined && (
          <div>
            <div className="row"><span>{level.budget ? 'Budget used' : 'Bricks used'}</span><b>{used} of {limit}</b></div>
            <div className="meter" aria-hidden="true">{Array.from({ length: Math.max(limit, used) }, (_, i) => <i key={i} data-on={i < used || undefined} data-over={i >= limit || undefined} />)}</div>
          </div>
        )}
        {part && <><h2>{part.label}</h2><p>{setting(brickOf(level, part.id)!)}. Bricks cannot be changed in a level.</p>{links}<button className="btn" disabled={run.busy} onClick={() => remove(part.id)}>Remove part</button></>}
        {selected === GEN && <><h2>{KIND_NAME.gen}</h2>{links}</>}
        {cable && <><h2>Cable</h2><p>From {labelOf(d, cable.from)} to {labelOf(d, cable.to)}</p><button className="btn" disabled={run.busy} onClick={() => drop(cable.id)}>Cut cable</button></>}
        {!part && !cable && selected !== GEN && (
          <>
            <h2>Stuck?</h2>
            {level.hints.slice(0, hints).map((h) => <p key={h}>{h}</p>)}
            {hints < level.hints.length && <button className="btn" onClick={() => setHints(hints + 1)}>{HINT_NAMES[hints]}</button>}
          </>
        )}
        <p><button className="btn" disabled={run.busy} onClick={() => { rebuild(() => startBoard(level)); select(null); }}>{level.start ? 'Start over' : 'Clear board'}</button></p>
      </aside>
      <footer className="dock">
        <section aria-labelledby="dock-run">
          <h2 id="dock-run">Run</h2>
          <p role="status" className={check.ok || run.busy ? undefined : 'problem'}>{status}</p>
          {run.load && <progress aria-label="Traffic sent" max={durationSec} value={gone} />}
          <div className="act">
            <button className={`btn${outcome?.result === 'passed' ? '' : ' main'}`} disabled={!check.ok || run.busy || asking !== null} onClick={tryIt}>{outcome ? 'Run it again' : 'Run it'}</button>
            {run.busy && <button className="btn" onClick={run.stop}>Stop</button>}
          </div>
        </section>
        <section aria-labelledby={level.id === 0 ? undefined : 'dock-call'}>
          {level.id > 0 && (
            <>
              <h2 id="dock-call">Call it</h2>
              <p>{failed.includes(key) ? 'You have seen this build fail. Change it to call again.' : callable.length === 0 ? 'Build something first.' : callable.length < 2 ? 'With one kind of brick there is nothing to guess.' : 'Think it will jam? Say where first. A right call is marked on the map.'}</p>
              <div className="act calls">{callable.map((b) => <button key={b.key} className="btn small" aria-pressed={call === b.key} disabled={run.busy || failed.includes(key) || callable.length < 2} onClick={() => setCall(call === b.key ? null : b.key)}>{b.name}</button>)}</div>
            </>
          )}
        </section>
        <section aria-labelledby="dock-result" className="result" data-pass={outcome?.result === 'passed' || undefined}>
          <div className="head">
            <h2 id="dock-result">Result</h2>
            <span>{called ? (right ? `You called it: ${called}.` : `You said ${called}.`) : !outcome && previous?.avgMs ? `Last run: ${num(previous.avgMs)} ms, ${percent(previous.refused ?? 0)} refused` : ''}</span>
          </div>
          {outcome ? (
            <div className="big">
              <div className="figure" role="status">{outcome.result === 'passed' ? 'Solved' : outcome.result === 'failed' ? 'Not yet' : 'No result'}</div>
              <div className="why"><b>{title}</b><span>{detail}</span></div>
              <div className="act">
                {outcome.result === 'passed'
                  ? <button className="btn main" onClick={() => { location.hash = next ? `level-${next.id}` : 'levels'; }}>{next ? 'Next level' : 'All levels'}</button>
                  : culprit && <button className="btn" onClick={() => select(culprit)}>Show {labelOf(d, culprit)}</button>}
              </div>
            </div>
          ) : <p>{run.busy ? 'Measuring.' : 'Run your build to see how it does.'}</p>}
        </section>
      </footer>
      {asking && (
        <Dialog title="Your own system is running" onClose={() => setAsking(null)}>
          <p>A level needs the computer to itself, or the numbers are not fair. Stop {asking.map((r) => r.runId).join(', ')} and run this level? Your drawing is kept.</p>
          <p className="act"><button className="btn main" onClick={stopOwn}>Stop it and run the level</button></p>
        </Dialog>
      )}
    </div>
  );
}
