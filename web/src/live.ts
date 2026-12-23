import { GEN, cables, type Graph, type LoadTarget } from './design.js';

/** One part in a metrics frame. Totals count from container start. A part that did not answer has no totals. */
export interface Reading {
  service: string; nodeId?: string; at: number;
  cpuPercent: number; memMB: number;
  finished?: number; busySec?: number; waitSec?: number; inFlight?: number;
  ok?: number; failedOwn?: number; failedCall?: number; failedPublish?: number;
  refused?: number; lineSec?: number; inLine?: number;
  consumed?: number; published?: number; waiting?: number; writes?: number;
}
/** Per second, between two readings. Absent = not known. */
export interface Rates {
  arriving?: number; finished?: number; onward?: number; ok?: number; failed?: number; refused?: number;
  ownMs?: number;
  consumed?: number; published?: number; writes?: number;
}
export interface Live { reading: Reading; rates: Rates; seenAt: number }

const TOTALS = ['finished', 'busySec', 'waitSec', 'ok', 'failedOwn', 'failedCall', 'failedPublish', 'refused', 'lineSec', 'consumed', 'published', 'writes'] as const;

export function rates(prev: Reading | undefined, now: Reading): Rates {
  const sec = prev ? (now.at - prev.at) / 1000 : 0;
  if (!prev || sec <= 0) return {};
  const grew: Partial<Record<(typeof TOTALS)[number], number>> = {};
  for (const k of TOTALS) {
    const [a, b] = [prev[k], now[k]];
    if (a === undefined || b === undefined) continue;
    if (b < a) return {}; // the container restarted in between
    grew[k] = b - a;
  }
  const out: Rates = {};
  for (const k of ['consumed', 'published', 'writes'] as const) if (grew[k] !== undefined) out[k] = grew[k]! / sec;
  if (grew.finished !== undefined && prev.inFlight !== undefined && now.inFlight !== undefined) {
    const own = grew.failedOwn ?? 0;
    out.finished = grew.finished / sec;
    out.refused = (grew.refused ?? 0) / sec;
    out.arriving = Math.max(0, grew.finished + now.inFlight - prev.inFlight) / sec + out.refused;
    out.onward = Math.max(0, grew.finished - own) / sec;
    out.ok = (grew.ok ?? 0) / sec;
    out.failed = (own + (grew.failedCall ?? 0) + (grew.failedPublish ?? 0)) / sec;
    if (grew.finished > 0) out.ownMs = (Math.max(0, (grew.busySec ?? 0) - (grew.waitSec ?? 0) - (grew.lineSec ?? 0)) / grew.finished) * 1000;
  }
  return out;
}

export const num = (x: number): string => Math.round(x).toLocaleString('en-US');
const per = (x: number | undefined): string => (x === undefined ? '—' : x > 0 && x < 0.5 ? 'under 1/s' : `${num(x)}/s`);
const ms = (x: number | undefined): string => (x === undefined ? '—' : `${x < 10 ? x.toFixed(1) : num(x)} ms`);

export interface Facts {
  title: string;
  value: number | null; // null = no live data
  unit: '' | '/s';
  short: string;        // the same number for a label
  cap?: number;         // the most a worker could finish per second
  note?: string;
  rows: [string, string][];
}
export type Now = Record<string, Live | undefined>;

const typeOf = (g: Graph, id: string) => g.nodes.find((n) => n.id === id)?.type;
const readers = (g: Graph, kafka: string) => g.edges.filter((e) => e.target === kafka && typeOf(g, e.source) === 'worker').map((e) => e.source);
/** What a load balancer passes to one service: known only when nothing else calls that service. */
const share = (g: Graph, lb: string, to: string, now: Now, load: LoadTarget[]): number | undefined =>
  load.some((t) => t.nodeId === to) || g.edges.some((e) => e.target === to && e.source !== lb) ? undefined : now[to]?.rates.arriving;
/** What the generator really gets into its target. The requested rate only says which cables carry load. */
const fromGenerator = (g: Graph, to: string, now: Now, load: LoadTarget[]): number | undefined =>
  typeOf(g, to) === 'lb' ? sum(g.edges.filter((e) => e.source === to).map((e) => share(g, to, e.target, now, load)))
    : g.edges.some((e) => e.target === to) ? undefined : now[to]?.rates.arriving;
const sum = (xs: (number | undefined)[]): number | undefined =>
  xs.reduce<number | undefined>((a, x) => (a === undefined || x === undefined ? undefined : a + x), 0);

/** The numbers worth showing for one part of the running system, the most important one first. */
export function facts(g: Graph, id: string, now: Now, load: LoadTarget[]): Facts {
  const node = g.nodes.find((n) => n.id === id);
  const { reading, rates: r = {} } = now[id] ?? {};
  const make = (title: string, value: number | undefined, unit: Facts['unit'], word: string, rows: Facts['rows'], more: Partial<Facts> = {}): Facts =>
    ({ title, value: value ?? null, unit, rows, short: value === undefined ? 'No live data' : `${unit ? per(value) : num(value)}${word}`, ...more });
  switch (node?.type) {
    case 'service': {
      const [places, inLine] = [node.config?.concurrency, reading?.inLine];
      return make('Requests inside right now', reading?.inFlight, '', ' inside', [
        ['Arriving', per(r.arriving)], ['Own time', ms(r.ownMs)],
        ...(places ? [['In line', inLine === undefined ? '—' : num(inLine)], ['Turned away', per(r.refused)]] as Facts['rows'] : []),
        ['Failing', per(r.failed)],
      ], places && reading?.inFlight !== undefined && inLine !== undefined ? { short: `${num(reading.inFlight - inLine)} of ${num(places)} inside${inLine > 0 ? `, ${num(inLine)} in line` : ''}` } : {});
    }
    case 'worker': {
      const delay = node.config?.latencyMs ?? 0;
      const cap = delay > 0 ? 1000 / delay : undefined;
      const kafka = g.edges.find((e) => e.source === id && typeOf(g, e.target) === 'kafka')?.target;
      const waiting = kafka ? now[kafka]?.reading.waiting : undefined;
      const others = kafka ? readers(g, kafka) : [];
      const partitions = g.nodes.find((n) => n.id === kafka)?.config?.partitions ?? 1;
      const idle = r.consumed === 0 && others.length > partitions && others.some((o) => (now[o]?.rates.consumed ?? 0) > 0);
      return make('Events finished', r.consumed, '/s', '', [
        ...(cap ? [['Limit', `at most ${per(cap)}`] as [string, string]] : []),
        ['Waiting in Kafka', waiting === undefined ? '—' : num(waiting)],
      ], { ...(cap ? { cap } : {}), ...(idle ? { note: 'Idle, no partition left' } : {}) });
    }
    case 'kafka':
      return make('Events waiting', reading?.waiting, '', ' waiting', [['Arriving', per(r.published)], ['Leaving', per(sum(readers(g, id).map((w) => now[w]?.rates.consumed)))]]);
    case 'db':
      return make('Writes', r.writes, '/s', '', [['Written in total', reading?.writes === undefined ? '—' : num(reading.writes)]]);
    default: {
      const to = g.edges.filter((e) => e.source === id).map((e) => e.target);
      const shares = to.map((t) => share(g, id, t, now, load));
      return make('Requests passed on', to.length ? sum(shares) : undefined, '/s', '', to.map((t, i) => [`To ${g.nodes.find((n) => n.id === t)?.label ?? t}`, per(shares[i])]),
        // The services answer, but another caller is mixed in: not known, which is not the same as no data.
        to.length && to.every((t) => now[t]?.rates.arriving !== undefined) && sum(shares) === undefined ? { short: '—' } : {});
    }
  }
}

/** What moves on the board: requests per second on each cable, and how many are inside each part. */
export interface Flow { rate: Record<string, number>; inside: Record<string, number> }
export function flow(g: Graph, now: Now, load: LoadTarget[]): Flow {
  const out: Flow = { rate: {}, inside: {} };
  const put = (id: string, v: number | undefined) => { if (v !== undefined) out.rate[id] = v; };
  for (const t of load) put(`${GEN} ${t.nodeId}`, fromGenerator(g, t.nodeId, now, load));
  for (const c of cables(g)) {
    if (c.from === GEN || c.dead) continue;
    const [from, to] = [typeOf(g, c.from), typeOf(g, c.to)];
    const r = now[c.from]?.rates;
    if (from === 'lb') put(c.id, share(g, c.from, c.to, now, load));
    else if (from === 'service') put(c.id, to === 'kafka' ? r?.ok : r?.onward);
    else if (from === 'kafka') put(c.id, now[c.to]?.rates.consumed);
    else if (from === 'worker') put(c.id, g.edges.filter((e) => e.target === c.to).length === 1 ? now[c.to]?.rates.writes : r?.consumed);
  }
  for (const n of g.nodes) {
    const inside = now[n.id]?.reading.inFlight ?? now[n.id]?.reading.waiting;
    if (inside !== undefined) out.inside[n.id] = inside;
  }
  return out;
}
