import { useEffect, useState } from 'react';
import { App } from './App.js';
import { api, type Level } from './api.js';
import { Map } from './levels/Map.js';
import { Play } from './levels/Play.js';
import { isOpen, useProgress } from './levels/store.js';
import { isLevelRun, said, stopRun } from './use-run.js';

/** Containers of a level that was still running when the page was closed. */
const clearLeftovers = async (): Promise<void> => {
  const found = await api.runs();
  if (Array.isArray(found)) await Promise.all(found.filter((r) => isLevelRun(r.runId)).map((r) => stopRun(r.runId)));
};

/** Free building, the list of levels, or one level, by the address. */
export function Root() {
  const [hash, setHash] = useState(location.hash);
  const [levels, setLevels] = useState<Level[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const marks = useProgress((s) => s.marks);
  const playing = /^#level(s$|-\d+$)/.test(hash);
  useEffect(() => {
    const onHash = () => setHash(location.hash);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  // Before the levels appear, so a run started there is never taken for an old one.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    const load = async () => {
      try {
        await clearLeftovers();
        const found = await api.levels();
        if (active && Array.isArray(found)) { setLevels(found); setError(null); }
      } catch (e) {
        if (!active) return;
        setError(`The levels could not be loaded: ${said(e)}. Is the agent running?`);
        timer = setTimeout(load, 3000);
      }
    };
    load();
    return () => { active = false; clearTimeout(timer); };
  }, []);

  if (!playing) return <App />;
  const level = levels?.find((l) => hash === `#level-${l.id}`);
  if (!levels || !level || !isOpen(levels, marks, level)) return <Map levels={levels} error={error} />;
  return <Play key={level.id} level={level} next={levels[levels.indexOf(level) + 1] ?? null} />;
}
