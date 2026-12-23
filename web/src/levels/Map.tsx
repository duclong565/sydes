import type { Level } from '../api.js';
import { isOpen, useProgress } from './store.js';

/** Every level as a brick. */
export function Map({ levels, error }: { levels: Level[] | null; error: string | null }) {
  const marks = useProgress((s) => s.marks);
  const next = levels?.find((l) => !marks[l.id]?.done && isOpen(levels, marks, l))?.id;
  const chapters = [...new Set(levels?.map((l) => l.chapter))];
  return (
    <div className="app mapped">
      <header className="top"><b className="brand">sydes</b><button className="btn" onClick={() => { location.hash = ''; }}>Free building</button></header>
      <main className="map">
        <h1>Levels</h1>
        <p>{levels?.every((l) => marks[l.id]?.done) ? `You solved all ${levels.length} levels. Now build a system of your own in free building.` : 'Each level is a real system under real traffic. Build it from the bricks you get.'}</p>
        {!levels && <p role="status">{error ?? 'Loading the levels.'}</p>}
        {chapters.map((c) => (
          <section key={c} aria-label={c}>
            <h2>{c}</h2>
            <div className="wall">
              {levels!.filter((l) => l.chapter === c).map((l) => {
                const { done, called } = marks[l.id] ?? {};
                const open = isOpen(levels!, marks, l);
                return (
                  <button key={l.id} className="lvl" data-state={done ? 'done' : l.id === next ? 'next' : 'shut'} disabled={!open} onClick={() => { location.hash = `level-${l.id}`; }}>
                    <span className="studs" aria-hidden="true"><i /><i /><i /><i /></span>
                    <b>{l.id}</b><span>{l.title}</span>
                    <small>{done ? `Solved${called ? ', called it' : ''}` : open ? `Play${called ? ', called it' : ''}` : 'Solve an earlier level first'}</small>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </main>
    </div>
  );
}
