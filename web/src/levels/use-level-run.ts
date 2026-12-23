import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type ActiveLoad, type Build, type Outcome, type RunState, type ServiceRow } from '../api.js';
import type { Graph } from '../design.js';
import { useLive } from '../live-store.js';
import { useLiveFeed } from '../use-live-feed.js';
import { errorText, said, stopRun } from '../use-run.js';

interface Seen { state: RunState | null; services: ServiceRow[] | null; load: ActiveLoad | null; outcome: Outcome | null }
const NOTHING: Seen = { state: null, services: [], load: null, outcome: null };
interface Current { id: string; graph: Graph; key: string }

/** One try at a level. The agent starts it, sends the traffic and judges; this follows along. `key` names the build. */
export function useLevelRun(levelId: number) {
  const [run, setRun] = useState<Current | null>(null);
  const [seen, setSeen] = useState<Seen>(NOTHING);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const turn = useRef(0);                 // a newer start or stop makes the older one void
  const up = useRef<string | null>(null); // what still has containers
  const queue = useRef(Promise.resolve()); // starts and stops, one after the other

  const down = useCallback((tell: (text: string) => void) => {
    turn.current += 1;
    queue.current = queue.current.then(async () => {
      if (!up.current) return;
      try { await stopRun(up.current); up.current = null; } catch (e) { tell(said(e)); }
    });
  }, []);

  function start(graph: Graph, build: Build, key: string): void {
    turn.current += 1;
    const mine = turn.current;
    setBusy(true);
    setError(null);
    setRun(null);
    setSeen(NOTHING);
    useLive.getState().reset();
    queue.current = queue.current.then(async () => {
      if (turn.current !== mine) return;
      try {
        const r = await api.runLevel(levelId, build);
        if ('runId' in r) up.current = r.runId;
        if (turn.current !== mine) return;
        if ('runId' in r) setRun({ id: r.runId, graph, key }); else { setBusy(false); setError(`Could not start: ${errorText(r.errors)}`); }
      } catch (e) { if (turn.current === mine) { setBusy(false); setError(said(e)); } }
    });
  }

  function stop(): void {
    down(setError);
    setBusy(false);
    setRun(null);
    setSeen(NOTHING);
    useLive.getState().reset();
  }

  // Leaving the level removes its containers.
  useEffect(() => {
    useLive.getState().reset();
    return () => { down((text) => console.error(text)); useLive.getState().reset(); };
  }, [down]);

  // Follow it until it ended.
  useEffect(() => {
    if (!run) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const end = (text?: string) => { setBusy(false); if (text) setError(text); };
    const poll = async () => {
      try {
        const s = await api.status(run.id);
        if (!active) return;
        if (!s.state) { setSeen(NOTHING); end('The agent restarted during this run. Run it again.'); return; }
        setError(null);
        setSeen({ state: s.state, services: s.services, load: s.load ?? null, outcome: s.outcome ?? null });
        if (s.state === 'error') { end(s.error ?? 'The containers could not start'); return; }
        if (s.state === 'stopped') { end('This run was stopped from somewhere else.'); return; }
        if (s.outcome) { end(); return; }
      } catch {
        if (!active) return;
        setSeen((old) => ({ ...old, services: null }));
        setError('Cannot reach the agent. Your board is kept.');
      }
      timer = setTimeout(poll, 700);
    };
    poll();
    return () => { active = false; clearTimeout(timer); };
  }, [run]);

  useLiveFeed(run, seen.state === 'running' && !seen.outcome, seen.load?.targets);

  return { ...seen, run, busy, error, start, stop, dismiss: () => setError(null) };
}
