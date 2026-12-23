import { describe, it, expect, beforeEach } from 'vitest';
import type { Graph } from './design.js';
import { GEN } from './design.js';
import { facts, flow, rates, type Live, type Reading } from './live.js';
import { useLive } from './live-store.js';

const read = (nodeId: string, at: number, over: Partial<Reading> = {}): Reading => ({ service: nodeId, nodeId, cpuPercent: 1, memMB: 10, at, ...over });
const http = (over: Partial<Reading> = {}): Partial<Reading> =>
  ({ finished: 0, busySec: 0, waitSec: 0, inFlight: 0, ok: 0, failedOwn: 0, failedCall: 0, failedPublish: 0, refused: 0, lineSec: 0, inLine: 0, ...over });
const live = (prev: Reading, now: Reading): Live => ({ reading: now, rates: rates(prev, now), seenAt: 0 });

// gateway → a, b; a → k → w, v; w → d
const graph: Graph = {
  experimentId: 'x',
  nodes: [
    { id: 'l', type: 'lb', label: 'Gateway' }, { id: 'a', type: 'service', label: 'A' }, { id: 'b', type: 'service', label: 'B' },
    { id: 'k', type: 'kafka', label: 'Events', config: { partitions: 1 } },
    { id: 'w', type: 'worker', label: 'W', config: { latencyMs: 4 } }, { id: 'v', type: 'worker', label: 'V' }, { id: 'd', type: 'db', label: 'D' },
  ],
  edges: [
    { source: 'l', target: 'a' }, { source: 'l', target: 'b' }, { source: 'a', target: 'k' },
    { source: 'w', target: 'k' }, { source: 'v', target: 'k' }, { source: 'w', target: 'd' },
  ],
};
const now: Record<string, Live> = {
  a: live(read('a', 0, http()), read('a', 2000, http({ finished: 100, ok: 80, failedOwn: 20, inFlight: 40, busySec: 10, waitSec: 4 }))),
  b: live(read('b', 0, http()), read('b', 2000, http({ inFlight: 10 }))),
  k: live(read('k', 0, { published: 0, waiting: 0 }), read('k', 2000, { published: 80, waiting: 30 })),
  w: live(read('w', 0, { consumed: 0 }), read('w', 2000, { consumed: 50 })),
  v: live(read('v', 0, { consumed: 0 }), read('v', 2000, { consumed: 0 })),
  d: live(read('d', 0, { writes: 5 }), read('d', 2000, { writes: 45 })),
};
const row = (id: string, name: string, from = now, load: Parameters<typeof facts>[3] = []) => facts(graph, id, from, load).rows.find(([l]) => l === name)?.[1];

describe('rates', () => {
  it('come from the two totals and the time between the readings', () => {
    expect(now.a!.rates).toMatchObject({ arriving: 70, finished: 50, onward: 40, ok: 40, failed: 10, ownMs: 60 });
    expect(now.d!.rates.writes).toBe(20);
  });
  it('have no own time when nothing finished', () => expect(now.b!.rates.ownMs).toBeUndefined());
  it('are unknown when a total shrank, because the container restarted', () => {
    expect(rates(read('w', 0, { consumed: 90 }), read('w', 2000, { consumed: 10 })).consumed).toBeUndefined();
    expect(rates(read('a', 0, http({ finished: 90 })), read('a', 2000, http({ finished: 10 })))).toEqual({});
  });
  it('are unknown when either reading has no number', () => {
    expect(rates(read('a', 0), read('a', 2000, http({ finished: 10 }))).arriving).toBeUndefined();
    expect(rates(undefined, read('a', 2000, http({ finished: 10 }))).arriving).toBeUndefined();
  });
});

describe('facts', () => {
  it('lead with the number that matters for each kind of part', () => {
    expect(['a', 'w', 'k', 'd'].map((id) => { const f = facts(graph, id, now, []); return [f.value, f.unit]; })).toEqual([[40, ''], [25, '/s'], [30, ''], [20, '/s']]);
    expect(row('a', 'Arriving')).toBe('70/s');
    expect(row('a', 'Own time')).toBe('60 ms');
    expect(row('b', 'Own time')).toBe('—');
    expect(row('d', 'Written in total')).toBe('45');
    expect(row('k', 'Leaving')).toBe('25/s');
  });
  it('state the worker limit as a ceiling, and none for a worker with no delay', () => {
    expect(facts(graph, 'w', now, []).cap).toBe(250);
    expect(row('w', 'Limit')).toBe('at most 250/s');
    expect(facts(graph, 'v', now, []).cap).toBeUndefined();
    expect(row('v', 'Limit')).toBeUndefined();
  });
  it('explain a worker that gets nothing because the partitions ran out', () => {
    expect(facts(graph, 'v', now, []).note).toBe('Idle, no partition left');
    expect(facts(graph, 'w', now, []).note).toBeUndefined();
  });
  it('never add up what is only partly known', () => {
    const { w: _silent, ...rest } = now;
    expect(row('k', 'Leaving', rest)).toBe('—');
    const { a: _gone, ...noA } = now;
    expect(facts(graph, 'l', noA, []).value).toBeNull();
    expect(facts(graph, 'a', noA, []).value).toBeNull();
  });
  it('count a load balancer by its services, unless something else calls them too', () => {
    expect(facts(graph, 'l', now, [{ nodeId: 'l', rate: 100 }]).value).toBe(75);
    expect(facts(graph, 'l', now, [{ nodeId: 'a', rate: 100 }]).value).toBeNull();
    expect(row('l', 'To A', now, [{ nodeId: 'a', rate: 100 }])).toBe('—');
    expect(row('l', 'To B', now, [{ nodeId: 'a', rate: 100 }])).toBe('5/s');
  });
});

describe('a service with a limit', () => {
  const limited: Graph = { experimentId: 'x', nodes: [{ id: 'a', type: 'service', label: 'A', config: { concurrency: 4 } }], edges: [] };
  const at = (over: Partial<Reading>) => ({ a: live(read('a', 0, http()), read('a', 2000, http(over))) });
  const full = at({ finished: 100, ok: 100, busySec: 10, lineSec: 6, inFlight: 7, inLine: 3, refused: 40 });
  it('says how many are inside and in line, and how many it turns away', () => {
    const f = facts(limited, 'a', full, []);
    expect(f.short).toBe('4 of 4 inside, 3 in line');
    expect(f.rows).toEqual([['Arriving', '74/s'], ['Own time', '40 ms'], ['In line', '3'], ['Turned away', '20/s'], ['Failing', '0/s']]);
    expect(facts(limited, 'a', at({ inFlight: 2 }), []).short).toBe('2 of 4 inside');
  });
  it('shows no line for a service without a limit', () => { expect(facts(graph, 'a', now, []).rows.map(([n]) => n)).toEqual(['Arriving', 'Own time', 'Failing']); });
  it('has no numbers when it did not answer', () => { expect(facts(limited, 'a', {}, []).short).toBe('No live data'); });
});

describe('flow', () => {
  it('uses what was measured, also for the generator', () => {
    expect(flow(graph, now, [{ nodeId: 'l', rate: 100 }])).toEqual({
      rate: { [`${GEN} l`]: 75, 'l a': 70, 'l b': 5, 'a k': 40, 'k w': 25, 'k v': 0, 'w d': 20 },
      inside: { a: 40, b: 10, k: 30 },
    });
  });
  it('never draws the requested rate of the generator as if it was measured', () => {
    expect(flow(graph, {}, [{ nodeId: 'l', rate: 100 }]).rate).toEqual({});
    expect(flow(graph, now, [{ nodeId: 'k', rate: 100 }]).rate).not.toHaveProperty(`${GEN} k`);
    const alone = { ...graph, edges: graph.edges.filter((e) => e.target !== 'a') };
    expect(flow(alone, now, [{ nodeId: 'a', rate: 1000 }]).rate[`${GEN} a`]).toBe(70);
  });
  it('leaves out what is unknown', () => {
    expect(flow(graph, {}, [])).toEqual({ rate: {}, inside: {} });
  });
});

describe('live store', () => {
  const s = () => useLive.getState();
  const push = (at: number, inFlight: number, finished = 0) => s().push(graph, [read('a', at, http({ inFlight, finished }))], [], at);
  beforeEach(() => s().reset());

  it('keeps 60 seconds of the leading number', () => {
    for (let t = 0; t <= 90_000; t += 1500) push(t, t / 1500);
    const h = s().history.a!;
    expect(h.at(-1)).toEqual([90_000, 60]);
    expect(h[0]![0]).toBeGreaterThanOrEqual(29_000);
  });
  it('shows nothing 5 seconds after the last reading, and leaves a gap in the chart', () => {
    push(0, 4);
    s().tick(4900);
    expect(s().now.a).toBeDefined();
    s().tick(5100);
    expect(s().now.a).toBeUndefined();
    expect(s().history.a!.at(-1)).toEqual([5100, null]);
  });
  it('does not take a part that stopped answering for a fresh reading', () => {
    push(0, 4);
    for (const t of [1500, 3000, 4500, 6000]) { s().push(graph, [read('a', t)], [], t); s().tick(t); }
    expect(s().now.a).toBeUndefined();
  });
  it('keeps the chart over a restart, marks it, and does not compare totals across it', () => {
    push(0, 4, 10);
    s().mark(1000);
    push(2000, 6, 5000);
    expect(s().history.a!.filter(([, v]) => v !== null)).toEqual([[0, 4], [2000, 6]]);
    expect(s().history.a!.some(([, v]) => v === null)).toBe(true);
    expect(s().marks).toEqual([1000]);
    expect(s().now.a!.rates.finished).toBeUndefined();
  });
  it('ignores the same reading sent twice', () => {
    push(0, 4, 0); push(1000, 4, 10); push(1000, 4, 10);
    expect(s().now.a!.rates.finished).toBe(10);
  });
});
