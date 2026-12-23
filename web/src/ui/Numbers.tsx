import { useState } from 'react';
import { PART_COLOR } from '../board/models.js';
import type { NodeType } from '../design.js';
import type { Point } from '../live-store.js';
import { num, type Facts, type Reading } from '../live.js';

const [W, FLOOR, SPAN] = [236, 78, 60];

/** The last 60 seconds of one number. */
export function Chart({ facts, history, marks, now, kind }: { facts: Facts; history: Point[]; marks: number[]; now: number; kind: NodeType }) {
  const [probe, setProbe] = useState<number | null>(null); // seconds ago
  const known = history.filter((p): p is [number, number] => p[1] !== null && now - p[0] <= SPAN * 1000);
  const high = Math.max(0, ...known.map((p) => p[1]));
  const top = Math.max(facts.cap ?? 0, high, 4) * 1.08;
  const x = (t: number) => Math.max(0, W - ((now - t) / 1000) * (W / SPAN));
  const y = (v: number) => FLOOR - (v / top) * 66;
  const runs: [number, number][][] = [[]];
  for (const [t, v] of history) {
    if (v === null) runs.push([]);
    else if (now - t <= SPAN * 1000) runs.at(-1)!.push([t, v]);
  }
  const near = probe === null ? null : known.reduce<[number, number] | null>((a, p) => (!a || Math.abs((now - p[0]) / 1000 - probe) < Math.abs((now - a[0]) / 1000 - probe) ? p : a), null);
  return (
    <svg className="chart" viewBox={`0 0 ${W} 96`} role="img" aria-label={`${facts.title}, last 60 seconds. Now ${facts.value === null ? 'not known' : num(facts.value)}, highest ${num(high)}.`}
      onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setProbe(SPAN * (1 - (e.clientX - r.left) / r.width)); }} onPointerLeave={() => setProbe(null)}>
      <path d={`M0 ${FLOOR}H${W}`} className="ink" />
      {runs.filter((r) => r.length > 1).map((r) => {
        const line = r.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)} ${y(v).toFixed(1)}`).join('');
        return (
          <g key={r[0]![0]}>
            <path d={`${line}L${x(r.at(-1)![0]).toFixed(1)} ${FLOOR}L${x(r[0]![0]).toFixed(1)} ${FLOOR}Z`} fill={PART_COLOR[kind]} opacity={0.55} />
            <path d={line} className="ink line" />
          </g>
        );
      })}
      {facts.cap !== undefined && <><path d={`M0 ${y(facts.cap)}H${W}`} className="cap" /><text x={0} y={y(facts.cap) - 4}>limit {num(facts.cap)}</text></>}
      {marks.filter((t) => now - t <= SPAN * 1000).map((t) => {
        const late = x(t) > 185;
        return <g key={t}><path d={`M${x(t)} 6V${FLOOR}`} className="ink" /><text x={x(t) + (late ? -4 : 4)} y={14} textAnchor={late ? 'end' : 'start'}>restart</text></g>;
      })}
      <text x={0} y={93}>60 s ago</text>
      <text x={W} y={93} textAnchor="end">now</text>
      {near && (
        <g>
          <path d={`M${x(near[0])} 0V${FLOOR}`} className="ink" />
          <circle cx={x(near[0])} cy={y(near[1])} r={4.5} />
          <text x={W / 2} y={93} textAnchor="middle" className="strong">{Math.round((now - near[0]) / 1000)} s ago: {num(near[1])}</text>
        </g>
      )}
    </svg>
  );
}

export function Numbers({ facts, reading, history, marks, now, kind, old, onLog }: {
  facts: Facts; reading?: Reading; history: Point[]; marks: number[]; now: number; kind: NodeType; old: boolean; onLog(): void;
}) {
  return (
    <section className="numbers" aria-label="Live numbers">
      <p>{facts.title}</p>
      {facts.value === null ? <p className="hero quiet">{facts.short}</p> : <p className="hero">{num(facts.value)}{facts.unit && <small>{facts.unit}</small>}</p>}
      <Chart facts={facts} history={history} marks={marks} now={now} kind={kind} />
      {facts.note && <p><strong>{facts.note}</strong></p>}
      {facts.rows.map(([name, value]) => <div className="row" key={name}><span>{name}</span><b>{value}</b></div>)}
      {old && <p className="note">Still running with the old settings.</p>}
      <details>
        <summary>CPU and memory</summary>
        <div className="row"><span>CPU</span><b>{reading ? `${reading.cpuPercent.toFixed(1)}%` : '—'}</b></div>
        <div className="row"><span>Memory</span><b>{reading ? `${reading.memMB.toFixed(0)} MB` : '—'}</b></div>
        {kind === 'service' && <p className="note">A slow service here only waits, so its CPU stays low.</p>}
      </details>
      <button className="btn small" onClick={onLog}>Open its log</button>
    </section>
  );
}
