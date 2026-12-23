import { useState } from 'react';
import {
  BOARD, GEN, KIND_NAME, cables, canConnect, kindOf, labelOf, smallest,
  type Cable, type Design, type GraphNode, type PartKind,
} from '../design.js';
import type { Facts, Now } from '../live.js';
import { num } from '../live.js';
import { useLive } from '../live-store.js';
import { sameSettings } from '../scene.js';
import { useDesign } from '../store.js';
import type { Measured, Run } from '../use-run.js';
import { NumberField } from './NumberField.js';
import { Numbers } from './Numbers.js';

interface Props {
  run: Run;
  live: boolean;                         // the board is the running system
  now: Now;
  facts(id: string): Facts | null;       // null = not part of the running system
  last: Measured | null;
  time: number;
  openLog(nodeId: string): void;
}

const ABOUT: Record<PartKind, string> = {
  gen: 'Sends requests to your system, the way real users would.',
  lb: 'Takes turns: each request goes to the next service in line.',
  service: 'Answers requests. A request keeps its place inside until it is answered, also while this service waits for another one.',
  kafka: 'Keeps events until a worker is ready. More partitions let more workers share the job.',
  worker: 'Takes events from Kafka one at a time.',
  db: 'Stores what your workers write.',
};
const CABLE: Record<Cable['kind'], string> = { request: 'Requests cable', event: 'Events cable', write: 'Writes cable' };

export function Panel(props: Props) {
  const { design, selected } = useDesign();
  const cable = cables(design).find((c) => c.id === selected);
  const node = design.nodes.find((n) => n.id === selected);
  return (
    <aside className="side" aria-label="Settings">
      {cable ? <CableBox key={cable.id} cable={cable} busy={props.run.load !== null} />
        : node ? <PartBox key={node.id} node={node} {...props} />
        : selected === GEN ? <GeneratorBox last={props.last} busy={props.run.load !== null} />
        : <Overview {...props} />}
    </aside>
  );
}

function Overview({ run, live, facts }: Props) {
  const { design, select, resize } = useDesign();
  const { w, h } = design.board;
  const [full, setFull] = useState(false);
  const change = (dw: number, dh: number) => {
    const least = smallest(design);
    setFull(w + dw < least.w || h + dh < least.h);
    resize(w + dw, h + dh);
  };
  const size = (name: string, value: number, max: number, by: (d: number) => void) => (
    <div className="row">
      <span>{name}</span>
      <span className="stepper">
        <button className="btn square" aria-label={`${name} smaller`} onClick={() => by(-2)}>−</button>
        <output>{value}</output>
        <button className="btn square" aria-label={`${name} larger`} disabled={value >= max} onClick={() => by(2)}>+</button>
      </span>
    </div>
  );
  return (
    <>
      <h2>Live numbers</h2>
      {live && run.state === 'running'
        ? run.runGraph!.nodes.map((n) => {
            const f = facts(n.id);
            if (!design.nodes.some((m) => m.id === n.id)) return <div className="row" key={n.id}><span>{n.label}</span><b>Removed</b></div>;
            return <div className="row" key={n.id}><button className="link" onClick={() => select(n.id)}>{labelOf(design, n.id)}</button><b>{f?.note ?? f?.short ?? 'Not running yet'}</b></div>;
          })
        : <p className="note">{run.state === 'starting' ? 'Starting. Numbers appear when every container is ready.' : 'Start the system to see live numbers for every part.'}</p>}
      <h2>Board</h2>
      {size('Width', w, BOARD.maxW, (d) => change(d, 0))}
      {size('Depth', h, BOARD.maxH, (d) => change(0, d))}
      {full && <p className="wrong">Parts are in the way. Move them first.</p>}
      <p>Or drag the white grips on the board edge. Click a part or a cable to change it.</p>
    </>
  );
}

function CableBox({ cable, busy }: { cable: Cable; busy: boolean }) {
  const { design, cut } = useDesign();
  const fed = cable.from === GEN ? design.nodes.find((n) => n.id === cable.to) : undefined;
  return (
    <>
      <h2>{CABLE[cable.kind]}</h2>
      <p>From {labelOf(design, cable.from)} to {labelOf(design, cable.to)}</p>
      {cable.dead && <p><strong>This cable does nothing: services do not write to databases.</strong></p>}
      {fed && <Rate node={fed} disabled={busy} />}
      {fed && <BodySize node={fed} disabled={busy} />}
      <button className="btn" onClick={() => cut(cable.id)}>Remove cable</button>
    </>
  );
}

/** Requests per second into one part; the same number as `loadRate` in the graph. */
export function Rate({ node, label = 'Requests/s', disabled }: { node: GraphNode; label?: string; disabled?: boolean }) {
  const config = useDesign((s) => s.config);
  return <NumberField label={label} value={node.config?.loadRate} min={1} max={100_000} slider={{ min: 0, max: 1000, step: 10 }} disabled={disabled} onChange={(loadRate) => config(node.id, { loadRate })} />;
}
function BodySize({ node, disabled }: { node: GraphNode; disabled: boolean }) {
  const config = useDesign((s) => s.config);
  return (
    <details>
      <summary>More</summary>
      <NumberField label="Size of each request" unit="KB" value={node.config?.loadBodyKb} min={1} max={1024} disabled={disabled}
        onChange={(loadBodyKb) => config(node.id, { loadBodyKb })} onClear={() => config(node.id, { loadBodyKb: undefined })} />
      <p className="note">Leave empty for tiny requests. Size only matters to a service with extra time per KB.</p>
    </details>
  );
}

function Connections({ id }: { id: string }) {
  const { design, connect, select } = useDesign();
  const all = cables(design);
  const [chosen, setChosen] = useState('');
  const options = design.nodes.filter((n) => n.id !== id && canConnect(design, id, n.id) === true);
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

function GeneratorBox({ last, busy }: { last: Measured | null; busy: boolean }) {
  const { design } = useDesign();
  const fed = design.nodes.filter((n) => n.config?.loadRate !== undefined);
  const total = last?.result.total;
  return (
    <>
      <h2>{KIND_NAME.gen}</h2>
      {total
        ? <section className="numbers"><p>Last run</p><p className="hero">{num(total.achievedRps * (1 - total.errorRate))}<small> of {num(total.targetRps)} requests/s answered</small></p></section>
        : <p className="note">How many requests were answered shows here after the first run.</p>}
      <p>{ABOUT.gen}</p>
      {fed.map((n) => <Rate key={n.id} node={n} disabled={busy} label={`To ${n.label}, requests per second`} />)}
      <Connections id={GEN} />
    </>
  );
}

/** What the number of partitions means for the workers that read them. */
function balance(d: Design, id: string): string {
  const partitions = d.nodes.find((n) => n.id === id)?.config?.partitions ?? 1;
  const workers = cables(d).filter((c) => c.from === id).length;
  if (workers === 0) return 'No worker reads this yet.';
  const spare = Math.abs(workers - partitions);
  if (workers > partitions) return `${spare} worker${spare === 1 ? '' : 's'} will sit idle: a partition feeds only one worker.`;
  if (workers < partitions) return `${partitions} partitions shared by ${workers} worker${workers === 1 ? '' : 's'}. There is room for ${spare} more.`;
  return `Each worker reads one partition.`;
}

function PartBox({ node, run, live, now, facts, time, openLog }: Props & { node: GraphNode }) {
  const { design, rename, config, remove } = useDesign();
  const { history, marks } = useLive();
  const { id, type } = node;
  const c = node.config ?? {};
  const set = (patch: NonNullable<GraphNode['config']>) => config(id, patch);
  const f = live && run.state === 'running' ? facts(id) : null;
  return (
    <>
      <h2>{KIND_NAME[kindOf(design, id)!]}</h2>
      <input type="text" className="text" aria-label="Name" value={node.label} maxLength={40} onChange={(e) => rename(id, e.target.value)} />
      {type === 'service' && <NumberField label="Time per request" unit="ms" value={c.latencyMs ?? 0} min={0} max={60_000} slider={{ max: 1000, step: (c.latencyMs ?? 0) < 50 ? 1 : 10 }} onChange={(latencyMs) => set({ latencyMs })} />}
      {type === 'worker' && <NumberField label="Time per event" unit="ms" value={c.latencyMs ?? 0} min={0} max={60_000} slider={{ max: 50, step: 1 }} onChange={(latencyMs) => set({ latencyMs })} />}
      {(type === 'service' || type === 'worker') && (
        <NumberField label={type === 'service' ? 'Requests that fail' : 'Events that fail'} unit="%" whole={false} value={Math.round((c.errorRate ?? 0) * 10_000) / 100} min={0} max={100} slider={{ max: 100, step: 1 }}
          onChange={(percent) => set({ errorRate: Math.round(percent * 100) / 10_000 })} />
      )}
      {type === 'service' && <NumberField label="Handles at once" value={c.concurrency} min={1} max={1000} onChange={(concurrency) => set({ concurrency })} onClear={() => set({ concurrency: undefined })} />}
      {type === 'service' && <p className="note">{c.concurrency ? `As many again can wait in line. The rest is turned away.` : 'Leave empty for no limit.'}</p>}
      {type === 'service' && (
        <details>
          <summary>More</summary>
          <NumberField label="Extra time per KB received" unit="ms" whole={false} value={c.msPerKb ?? 0} min={0} max={1000} onChange={(msPerKb) => set({ msPerKb })} />
        </details>
      )}
      {type === 'kafka' && <><NumberField label="Partitions" value={c.partitions ?? 1} min={1} max={100} slider={{ max: 8, step: 1 }} onChange={(partitions) => set({ partitions })} /><p className="note">{balance(design, id)}</p></>}
      {f
        ? <Numbers facts={f} reading={now[id]?.reading} history={history[id] ?? []} marks={marks} now={time} kind={type} old={!sameSettings(run.runGraph!, node)} onLog={() => openLog(id)} />
        : <p className="note">{live && run.state === 'running' ? 'This part is not running yet. Restart to include it.' : run.state === 'starting' ? 'Starting. Live numbers appear when every container is ready.' : 'Start the system to see live numbers for this part.'}</p>}
      <p>{ABOUT[type]}</p>
      <Connections id={id} />
      <button className="btn" onClick={() => remove(id)}>Remove part</button>
    </>
  );
}
