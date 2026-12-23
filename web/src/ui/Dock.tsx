import { useState } from 'react';
import { GEN, cables, targets, type Graph } from '../design.js';
import { hasDrifted } from '../drift.js';
import { num } from '../live.js';
import { useDesign } from '../store.js';
import type { Check } from '../use-compile.js';
import type { Measured, Run } from '../use-run.js';
import { judge } from '../verdict.js';
import { Dialog } from './Dialog.js';
import { NumberField } from './NumberField.js';
import { Rate } from './Panel.js';

interface Props { run: Run; graph: Graph; check: Check; drifted: boolean; ready: number | null; last: Measured | null; previous: Measured | null; time: number }

export function Dock(props: Props) {
  return <footer className="dock"><System {...props} /><Traffic {...props} /><Result {...props} /></footer>;
}

const containers = (n: number) => `${n} container${n === 1 ? '' : 's'}`;

function System({ run, graph, check, drifted, ready }: Props) {
  const { select, restore } = useDesign();
  const [compose, setCompose] = useState<string | null>(null);
  const { state, runGraph, launching } = run;
  const total = runGraph?.nodes.length ?? 0;
  const running = state === 'running';
  const starting = state === 'starting';
  const canStart = !starting && (!running || drifted);
  const problem = canStart && !check.ok ? check : null;
  const text = starting ? (ready === null ? 'Starting' : `${ready} of ${total} containers ready`)
    : running && drifted ? 'Your changes are not running yet'
    : running ? (ready === null ? `${containers(total)}, state not known` : ready < total ? `${ready} of ${total} containers running` : `${containers(total)} running`)
    : state === 'error' ? 'The system did not start'
    : `${containers(graph.nodes.length)}, not running`;
  return (
    <section aria-labelledby="dock-system">
      <div className="head">
        <h2 id="dock-system">System</h2>
        {runGraph && <button className="btn small" disabled={launching} onClick={run.stop}>{starting ? 'Cancel' : 'Stop system'}</button>}
      </div>
      {problem?.nodeId
        ? <p><button className="link problem" onClick={() => select(problem.nodeId!)}>{problem.message}</button></p>
        : <p>{problem?.message ?? text}{check.ok && <>. <button className="link" onClick={() => setCompose(check.compose)}>View compose file</button></>}</p>}
      {starting && <progress aria-label="Containers ready" max={total || 1} value={ready ?? 0} />}
      <div className="act">
        {canStart && (
          <button className="btn main" disabled={!check.ok || launching} onClick={run.start}>
            {launching ? 'Working' : running ? 'Restart with changes' : state === 'error' ? 'Start again' : graph.nodes.length ? `Start ${containers(graph.nodes.length)}` : 'Start'}
          </button>
        )}
        {running && drifted && <button className="btn" disabled={launching} onClick={() => restore(runGraph!)}>Discard</button>}
      </div>
      {compose !== null && <Dialog title="Compose file" onClose={() => setCompose(null)}><pre tabIndex={0}>{compose}</pre></Dialog>}
    </section>
  );
}

function Traffic({ run, drifted }: Props) {
  const { design, select } = useDesign();
  const [seconds, setSeconds] = useState(10);
  const fed = design.nodes.filter((n) => n.config?.loadRate !== undefined);
  const to = targets(design.nodes);
  const loading = run.load !== null;
  const ready = run.state === 'running' && !drifted && !run.launching;
  const why = loading ? '' : run.state !== 'running' ? 'Start the system first' : drifted ? 'Restart first' : to.length === 0 ? 'Connect the generator first' : '';
  return (
    <section aria-labelledby="dock-traffic" className="traffic">
      <h2 id="dock-traffic">Traffic</h2>
      <div className="fields">
        {fed.length === 1 ? <Rate node={fed[0]!} disabled={loading} />
          : fed.length === 0 ? <p>Pull a cable from the generator to a service or a load balancer.</p>
          : <p><b>{num(to.reduce((s, t) => s + t.rate, 0))} requests/s</b> over {fed.length} cables. Change one: {cables(design).filter((c) => c.from === GEN).map((c, i) => (
              <span key={c.id}>{i > 0 && ', '}<button className="link" onClick={() => select(c.id)}>{design.nodes.find((n) => n.id === c.to)!.label}</button></span>))}</p>}
        <NumberField label="For" unit="s" value={seconds} min={1} max={120} disabled={loading} onChange={setSeconds} />
      </div>
      <div className="act">
        {loading
          ? <button className="btn" onClick={run.stopTraffic}>Stop traffic</button>
          : <button className={`btn${ready ? ' main' : ''}`} disabled={!ready || to.length === 0} onClick={() => run.send(seconds, to)}>Send traffic</button>}
        {why && <span>{why}</span>}
      </div>
    </section>
  );
}

const ms = (v: number | null): string => (v === null ? '– ms' : `${v < 10 ? v.toFixed(1) : num(v)} ms`);

function Result({ run, graph, last, previous, time }: Props) {
  const { design, edit, select } = useDesign();
  const [details, setDetails] = useState(false);
  const { goal } = design;
  const verdict = last && judge(last.result, last.graph, goal);
  const before = previous && judge(previous.result, previous.graph, goal);
  const stale = last !== null && hasDrifted(last.graph, graph);
  const { load } = run;
  const gone = load ? Math.max(0, Math.floor((time - load.startedAt) / 1000)) : 0;
  const earlier = load || run.loadStopped ? verdict : before;
  return (
    <section aria-labelledby="dock-result" className="result">
      <div className="head">
        <h2 id="dock-result">Result</h2>
        <span className="earlier">{earlier && `${load || run.loadStopped ? 'Last run' : 'Run before'}: ${ms(earlier.avg)}`}</span>
        {last && <button className="link" onClick={() => setDetails(true)}>Details</button>}
        <NumberField label="Goal: average under" unit="ms" value={goal} min={1} max={60_000} onChange={(v) => edit((d) => ({ ...d, goal: v }), 'goal')} />
      </div>
      <div className="big">
        {load ? (
          <>
            <span className="figure">– ms</span>
            <span className="under" role="status">{gone < load.durationSec ? `Measuring, ${gone} of ${load.durationSec} s` : 'Collecting the results'}</span>
            <div className="why"><b>Watch where the cubes pile up</b><span>That is the part everything else waits for.</span></div>
          </>
        ) : run.loadStopped ? (
          <>
            <span className="figure">– ms</span>
            <span className="under" role="status">Stopped early, no average</span>
            <div className="why"><b>No result for this run</b><span>Let the traffic run to the end to get one.</span></div>
          </>
        ) : verdict ? (
          <>
            <span className="figure">{ms(verdict.avg)}</span>
            <span className="under" role="status">{verdict.status}{stale && <strong> Before your changes</strong>}</span>
            <div className="why">
              {verdict.nodeId && design.nodes.some((n) => n.id === verdict.nodeId) ? <button className="link" onClick={() => select(verdict.nodeId!)}>{verdict.title}</button> : <b>{verdict.title}</b>}
              <span>{verdict.detail}</span>
            </div>
          </>
        ) : (
          <>
            <span className="figure">– ms</span>
            <span className="under">average</span>
            <div className="why"><b>No result yet</b><span>Send traffic to see how long each request takes.</span></div>
          </>
        )}
      </div>
      {details && last && <Details measured={last} stale={stale} onClose={() => setDetails(false)} />}
    </section>
  );
}

function Details({ measured: { result, graph }, stale, onClose }: { measured: Measured; stale: boolean; onClose(): void }) {
  const name = (id: string) => graph.nodes.find((n) => n.id === id)?.label ?? id;
  const { total } = result;
  return (
    <Dialog title="Load results" onClose={onClose}>
      {stale && <p><strong>Before your changes</strong></p>}
      <table>
        <thead><tr><th>Target</th><th>Asked, /s</th><th>Reached, /s</th><th>Never sent, /s</th><th>Failed</th><th>Average, ms</th><th>95% under, ms</th><th>Slowest, ms</th></tr></thead>
        <tbody>
          {result.perTarget.map((t) => (
            <tr key={t.slug} className={t.saturated ? 'full' : undefined}>
              <th>{t.slug}{t.saturated && ' (could not take more)'}</th><td>{num(t.targetRps)}</td><td>{num(t.achievedRps)}</td><td>{num(t.droppedRps)}</td>
              <td>{(t.errorRate * 100).toFixed(1)}%</td><td>{t.latencyAvgMs.toFixed(1)}</td><td>{num(t.latencyP95Ms)}</td><td>{num(t.latencyMaxMs)}</td>
            </tr>
          ))}
          <tr className="total"><th>Total</th><td>{num(total.targetRps)}</td><td>{num(total.achievedRps)}</td><td>{num(total.droppedRps)}</td><td>{(total.errorRate * 100).toFixed(1)}%</td><td>—</td><td>—</td><td>—</td></tr>
        </tbody>
      </table>
      <h3>Time per service</h3>
      {!result.perNodeComplete && <p>Not every service could be measured.</p>}
      {result.perNode.length > 0 && (
        <table>
          <thead><tr><th>Service</th><th>Requests</th><th>Failed itself</th><th>Turned away</th><th>Own time, ms</th><th>With waiting, ms</th></tr></thead>
          <tbody>{result.perNode.map((t) => <tr key={t.nodeId}><th>{name(t.nodeId)}</th><td>{num(t.requests)}</td><td>{num(t.failedOwn)}</td><td>{num(t.refused)}</td><td>{t.ownMs.toFixed(1)}</td><td>{t.avgMs.toFixed(1)}</td></tr>)}</tbody>
        </table>
      )}
    </Dialog>
  );
}
