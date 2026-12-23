import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type ActiveLoad, type LoadResult, type Problem, type RunState, type RunStatus, type ServiceRow } from './api.js';
import { fromGraph, toGraph, type Graph, type LoadTarget } from './design.js';
import { useLive } from './live-store.js';
import { useDesign } from './store.js';

/** A result together with the system it was measured on, which may no longer be the one on the board. */
export interface Measured { result: LoadResult; graph: Graph }

const errorText = (errors: Problem[] = []): string => errors.map((e) => e.message).join('; ') || 'unknown reason';
const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const UNREACHABLE = 'Cannot reach the agent. Your drawing is kept.';
const drawing = (): Graph => toGraph(useDesign.getState().design);

async function stopRun(id: string): Promise<void> {
  const r = await api.stop(id);
  if (r.error === 'unknown runId') throw new Error(`The agent restarted and no longer tracks this system. Start "${id}" again, then stop it to remove its containers.`);
  if (r.state !== 'stopped') throw new Error(`Could not stop ${id}: ${r.error ?? 'unknown reason'}`);
}

/** The system behind the board: starting and stopping it, sending traffic, and following what the agent says about it. */
export function useRun() {
  const [run, setRun] = useState<{ id: string; graph: Graph; seq: number } | null>(null); // seq: a restart keeps the id
  const [state, setState] = useState<RunState | null>(null);
  const [services, setServices] = useState<ServiceRow[] | null>([]); // null = not known right now
  const [load, setLoad] = useState<ActiveLoad | null>(null);
  const [loadStopped, setLoadStopped] = useState(false);
  const [results, setResults] = useState<{ last: Measured | null; previous: Measured | null }>({ last: null, previous: null });
  const [error, setError] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);
  const seq = useRef(0);
  const touched = useRef(false); // started something here, so an older run is no longer of interest
  const sending = useRef(false);
  const targets = useRef<LoadTarget[]>([]);
  targets.current = load?.targets ?? [];

  const remember = useCallback((result: LoadResult, graph: Graph) => setResults((old) =>
    old.last && result.startedAt <= old.last.result.startedAt ? old : { last: { result, graph }, previous: old.last }), []);
  const follow = useCallback((s: Omit<Partial<RunStatus>, 'runId'>, graph: Graph) => {
    if (s.lastLoad) remember(s.lastLoad, graph);
    if (sending.current && !s.load) return; // our own request ends the load
    setLoad(s.load ?? null);
    setLoadStopped(s.loadStopped ?? false);
  }, [remember]);

  // After a refresh, pick up the run the agent still has.
  useEffect(() => {
    api.runs().then((found) => {
      if (!Array.isArray(found) || touched.current) return;
      const { design, open } = useDesign.getState();
      const mine = found.find((r) => r.runId === toGraph(design).experimentId) ?? found[0];
      if (!mine) return;
      if (design.nodes.length === 0) open(fromGraph(mine.graph));
      setState(mine.state);
      follow(mine, mine.graph);
      setRun({ id: mine.runId, graph: mine.graph, seq: seq.current });
    }).catch(() => setError(`${UNREACHABLE} Start the agent, then reload.`));
  }, [follow]);

  // Status, until the run ends.
  useEffect(() => {
    if (!run) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      let next = 2000;
      try {
        const s = await api.status(run.id);
        if (!active) return;
        if (!s.state) {
          setState('error');
          setError(`The agent restarted and no longer tracks this system. Start "${run.id}" again, then stop it to remove its containers.`);
          return;
        }
        setState(s.state);
        setServices(s.services);
        follow(s, run.graph);
        setError((e) => (e === UNREACHABLE ? null : e));
        if (s.state === 'error') setError(s.error ?? 'The system could not start');
        if (s.state !== 'starting' && s.state !== 'running') return;
        if (s.state === 'starting') next = 1000;
      } catch {
        if (!active) return;
        setServices(null);
        setError(UNREACHABLE);
      }
      timer = setTimeout(poll, next);
    };
    poll();
    return () => { active = false; clearTimeout(timer); };
  }, [run, follow]);

  // Live numbers, for as long as the system runs.
  const up = state === 'running';
  useEffect(() => {
    if (!run || !up) return;
    let active = true;
    let socket: WebSocket;
    let timer: ReturnType<typeof setTimeout>;
    const open = () => {
      socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/metrics/${run.id}`);
      socket.onmessage = (ev) => {
        try { useLive.getState().push(run.graph, JSON.parse(ev.data), targets.current, Date.now()); } catch { /* a broken frame: wait for the next */ }
      };
      socket.onclose = () => { if (active) timer = setTimeout(open, 1000); };
    };
    open();
    return () => { active = false; clearTimeout(timer); socket.close(); };
  }, [run, up]);
  useEffect(() => {
    const timer = setInterval(() => useLive.getState().tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  async function start(): Promise<void> {
    touched.current = true;
    setLaunching(true);
    try {
      const graph = drawing();
      const restart = run?.id === graph.experimentId;
      // The agent replaces a run of the same name. Under a new name the old containers would be left
      // behind, so stop them first, but only once the new drawing is known to compile.
      if (run && !restart) {
        const c = await api.compile(graph);
        if (!c.ok) { setError(errorText(c.errors)); return; }
        await stopRun(run.id);
        setRun(null);
        setState('stopped');
      }
      const r = await api.run(graph);
      if (!('runId' in r)) { setError(`Could not start: ${errorText(r.errors)}`); return; }
      if (restart) useLive.getState().mark(Date.now()); else useLive.getState().reset();
      sending.current = false;
      seq.current += 1;
      setError(null);
      setLoad(null);
      setLoadStopped(false);
      setServices([]);
      setState('starting');
      setRun({ id: r.runId, graph, seq: seq.current });
    } catch (e) { setError(said(e)); }
    finally { setLaunching(false); }
  }

  async function stop(): Promise<void> {
    if (!run) return;
    setLaunching(true);
    try {
      await stopRun(run.id);
      setRun(null);
      setState('stopped');
      setLoad(null);
      setServices([]);
      setError(null);
      useLive.getState().reset();
    } catch (e) { setError(said(e)); }
    finally { setLaunching(false); }
  }

  async function send(durationSec: number, to: LoadTarget[]): Promise<void> {
    if (!run) return;
    const mine = run.seq;
    sending.current = true;
    setLoad({ startedAt: Date.now(), durationSec, targets: to });
    setLoadStopped(false);
    setError(null);
    try {
      const r = await api.load(run.id, durationSec, to);
      if (seq.current !== mine) return; // restarted meanwhile
      if ('perTarget' in r) remember(r, run.graph);
      else if ('stopped' in r) setLoadStopped(true);
      else setError(`The traffic failed: ${r.error ?? errorText(r.errors)}`);
    } catch (e) { setError(said(e)); }
    finally {
      if (seq.current === mine) { sending.current = false; setLoad(null); }
    }
  }

  async function stopTraffic(): Promise<void> {
    if (!run) return;
    try { await api.stopLoad(run.id); } catch (e) { setError(said(e)); }
  }

  return {
    state, runGraph: run?.graph ?? null, runId: run?.id ?? null, services, load, loadStopped, ...results,
    error, dismiss: () => setError(null), launching, start, stop, send, stopTraffic,
  };
}
export type Run = ReturnType<typeof useRun>;
