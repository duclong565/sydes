import { useEffect, useState } from 'react';
import { api, type ExampleEntry } from '../api.js';
import { emptyDesign, fromGraph } from '../design.js';
import { useDesign } from '../store.js';
import type { Run } from '../use-run.js';

const Icon = ({ d }: { d: string }) => <svg viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;

export function stateText(run: Pick<Run, 'state' | 'load'>): string {
  if (run.state === 'starting') return 'Starting';
  if (run.state === 'error') return 'Did not start';
  if (run.state !== 'running') return 'Not running';
  return run.load ? 'Running, receiving traffic' : 'Running';
}

export function TopBar({ run }: { run: Run }) {
  const { design, edit, open, undo, redo, past, future } = useDesign();
  const [examples, setExamples] = useState<ExampleEntry[]>([]);
  useEffect(() => { api.examples().then((e) => { if (Array.isArray(e)) setExamples(e); }).catch(() => { /* useRun reports an agent that is away */ }); }, []);
  return (
    <header className="top">
      <h1 className="unseen">sydes, system design sandbox</h1>
      <input className="name" aria-label="Design name" value={design.name} maxLength={40} onChange={(e) => edit((d) => ({ ...d, name: e.target.value }), 'title')} />
      <span role="status" className="state" data-state={run.state ?? 'none'}><i />{stateText(run)}</span>
      <select className="btn" aria-label="Open example" value="" onChange={(e) => { const ex = examples.find((x) => x.id === e.target.value); if (ex) open(fromGraph(ex.graph)); }}>
        <option value="" disabled>Open example</option>
        {examples.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
      </select>
      <button className="btn" onClick={() => open(emptyDesign())}>New board</button>
      <button className="btn" onClick={() => { location.hash = 'levels'; }}>Levels</button>
      <div className="group">
        <button className="btn square" aria-label="Undo" title="Undo" disabled={past.length === 0} onClick={undo}><Icon d="M9 6 4 11l5 5M4 11h10a6 6 0 0 1 0 12" /></button>
        <button className="btn square" aria-label="Redo" title="Redo" disabled={future.length === 0} onClick={redo}><Icon d="m15 6 5 5-5 5M20 11H10a6 6 0 0 0 0 12" /></button>
      </div>
    </header>
  );
}
