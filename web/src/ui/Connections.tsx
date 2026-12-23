import { useState } from 'react';
import { cables, labelOf, type Cable, type Design } from '../design.js';

interface Props { id: string; design: Design; may(from: string, to: string): true | string; connect(from: string, to: string): void; select(id: string): void }

/** The cables of one part, and a way to add one without the mouse. */
export function Connections({ id, design, may, connect, select }: Props) {
  const all = cables(design);
  const [chosen, setChosen] = useState('');
  const options = design.nodes.filter((n) => n.id !== id && may(id, n.id) === true);
  const to = options.some((n) => n.id === chosen) ? chosen : options[0]?.id ?? '';
  const list = (title: string, found: Cable[], end: 'from' | 'to') => found.length > 0 && (
    <p>{title} {found.map((c, i) => <span key={c.id}>{i > 0 && ', '}<button className="link" title="Select this cable" onClick={() => select(c.id)}>{labelOf(design, c[end])}</button></span>)}</p>
  );
  return (
    <>
      {list('Receives from', all.filter((c) => c.to === id), 'from')}
      {list('Sends to', all.filter((c) => c.from === id), 'to')}
      {options.length > 0 && (
        <div className="row">
          <select aria-label="Connect to" value={to} onChange={(e) => setChosen(e.target.value)}>
            {options.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
          </select>
          <button className="btn" onClick={() => connect(id, to)}>Connect</button>
        </div>
      )}
    </>
  );
}
