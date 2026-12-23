import type { Graph, GraphNode } from '../compiler/types.js';
import { slugify } from '../compiler/util.js';
import { K6_IMAGE } from '../engine/k6-runner.js';
import type { Runner } from '../engine/runner.js';

/** Running totals of one service since it started; times in seconds. */
export interface ServiceSample {
  sum: number; count: number; wait: number; inFlight: number;
  waiting: number; // part of inFlight: in line for a free place
  line: number;    // time spent in that line
  refused: number; // 429: turned away because it was full; not part of count
  ok: number;
  failedOwn: number;     // 500: the service itself failed
  failedCall: number;    // 502: the service it calls failed
  failedPublish: number; // 503: Kafka did not take the event
}
export interface WorkerSample { consumed: number }
/** One reading of a whole run. A part that did not answer is absent, never zero. */
export interface Samples { at: number; services: Map<string, ServiceSample>; workers: Map<string, WorkerSample> }

/** ownMs = time spent in the service itself, without waiting in line or for the services it calls. */
export interface NodeTiming {
  nodeId: string; requests: number; avgMs: number; ownMs: number;
  waitMs: number; // for what it calls, on average; it keeps its place meanwhile
  ok: number; failedOwn: number; failedCall: number; failedPublish: number; refused: number;
}

const SERVICE: Record<keyof ServiceSample, string> = {
  sum: 'http_request_duration_seconds_sum',
  count: 'http_request_duration_seconds_count',
  wait: 'downstream_wait_seconds_total',
  inFlight: 'http_in_flight_requests',
  waiting: 'http_waiting_requests',
  line: 'line_wait_seconds_total',
  refused: 'http_requests_total{status="429"}',
  ok: 'http_requests_total{status="200"}',
  failedOwn: 'http_requests_total{status="500"}',
  failedCall: 'http_requests_total{status="502"}',
  failedPublish: 'http_requests_total{status="503"}',
};
const CONSUMED = ['messages_consumed_total{status="ok"}', 'messages_consumed_total{status="error"}'];

/** Splits the output of `scrape` into the numbers each slug reported. */
export function parseMetrics(stdout: string): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const block of stdout.split(/^# node /m).slice(1)) {
    const [slug, ...lines] = block.split('\n');
    const values = new Map<string, number>();
    for (const line of lines) {
      const cut = line.lastIndexOf(' ');
      const value = Number(line.slice(cut + 1));
      if (cut > 0 && !line.startsWith('#') && Number.isFinite(value)) values.set(line.slice(0, cut), value);
    }
    out.set(slug!.trim(), values);
  }
  return out;
}

export function toSamples(stdout: string, nodes: GraphNode[], at: number): Samples {
  const read = parseMetrics(stdout);
  const samples: Samples = { at, services: new Map(), workers: new Map() };
  for (const n of nodes) {
    const slug = slugify(n.label);
    const values = read.get(slug);
    if (!values) continue;
    if (n.type === 'service') {
      const entries = Object.entries(SERVICE).map(([k, name]) => [k, values.get(name)] as const);
      if (entries.every(([, v]) => v !== undefined)) samples.services.set(slug, Object.fromEntries(entries) as unknown as ServiceSample);
    } else if (n.type === 'worker') {
      const [ok, failed] = CONSUMED.map((name) => values.get(name));
      if (ok !== undefined && failed !== undefined) samples.workers.set(slug, { consumed: ok + failed });
    }
  }
  return samples;
}

// All parts are read at the same moment, so totals of different parts can be compared, and a
// slow one cannot delay the rest. Each answer gets its own file: parallel output would mix.
const READ_ALL = [
  'cd /tmp',
  'for h in "$@"; do (wget -T 2 -qO "$h" "http://$h:8080/metrics" && mv "$h" "$h.ok") & done; wait',
  'for h in "$@"; do if [ -f "$h.ok" ]; then echo "# node $h"; cat "$h.ok"; fi; done',
].join('; ');

/** Reads /metrics of every service and worker from inside the experiment's network. Best-effort. */
export async function scrape(runner: Runner, runId: string, graph: Graph): Promise<Samples> {
  const nodes = graph.nodes.filter((n) => n.type === 'service' || n.type === 'worker');
  if (nodes.length === 0) return toSamples('', [], Date.now());
  const r = await runner.run([
    'docker', 'run', '--rm', '--network', `sds-${runId}_sds-${runId}-net`, '--entrypoint', 'sh', K6_IMAGE, '-c',
    READ_ALL, 'sh', ...nodes.map((n) => slugify(n.label)),
  ]);
  return toSamples(r.code === 0 ? r.stdout : '', nodes, Date.now());
}

/** What each service did between two readings. `complete` is false when any service could not be judged. */
export function diffTimings(before: Samples, after: Samples, nodes: GraphNode[]): { perNode: NodeTiming[]; complete: boolean } {
  let complete = true;
  const perNode = nodes.filter((n) => n.type === 'service').flatMap((n) => {
    const a = before.services.get(slugify(n.label));
    const b = after.services.get(slugify(n.label));
    // Totals only shrink when the service restarted, which makes the difference meaningless.
    if (!a || !b || (Object.keys(SERVICE) as (keyof ServiceSample)[]).some((k) => k !== 'inFlight' && k !== 'waiting' && b[k] < a[k])) {
      complete = false;
      return [];
    }
    const requests = b.count - a.count;
    const refused = b.refused - a.refused;
    if (requests === 0 && refused === 0) {
      if (b.inFlight > 0) complete = false; // so slow that nothing finished
      return [];
    }
    const total = b.sum - a.sum;
    return [{
      nodeId: n.id,
      requests,
      avgMs: requests ? (total / requests) * 1000 : 0,
      ownMs: requests ? (Math.max(0, total - (b.wait - a.wait) - (b.line - a.line)) / requests) * 1000 : 0,
      waitMs: requests ? ((b.wait - a.wait) / requests) * 1000 : 0,
      ok: b.ok - a.ok,
      failedOwn: b.failedOwn - a.failedOwn,
      failedCall: b.failedCall - a.failedCall,
      failedPublish: b.failedPublish - a.failedPublish,
      refused,
    }];
  });
  return { perNode: perNode.sort((x, y) => y.ownMs - x.ownMs), complete };
}
