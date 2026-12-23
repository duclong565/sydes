import { useEffect, useState } from 'react';
import { App } from './App.js';
import { api, type Level } from './api.js';
import { Map } from './levels/Map.js';
import { Play } from './levels/Play.js';
import { isOpen, useProgress } from './levels/store.js';
import { said } from './use-run.js';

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
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    const load = async () => {
      try {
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
