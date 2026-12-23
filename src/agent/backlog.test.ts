import { describe, it, expect } from 'vitest';
import { keptUp, queues } from './backlog.js';
import { saga, samples } from './test-kit.js';
import type { Graph } from '../compiler/types.js';

const read = (at: number, ok: number, consumed: number) => samples(at, { 'order-service': { ok } }, { 'payment-worker': consumed });
const wide: Graph = {
  experimentId: 'w',
  nodes: [
    { id: 'a', type: 'service', label: 'A' }, { id: 'b', type: 'service', label: 'B' }, { id: 'k', type: 'kafka', label: 'K' },
    { id: 'v', type: 'worker', label: 'V' }, { id: 'w', type: 'worker', label: 'W' },
  ],
  edges: [{ source: 'a', target: 'k' }, { source: 'b', target: 'k' }, { source: 'v', target: 'k' }, { source: 'w', target: 'k' }],
};

describe('queues', () => {
  it('adds up every sender and every worker', () => {
    expect(queues(wide, samples(0, { a: { ok: 100 }, b: { ok: 50 } }, { v: 30, w: 20 })).get('k')).toEqual({ published: 150, waiting: 100 });
  });
  it('says nothing when one of them is missing, instead of a partial sum', () => {
    expect(queues(wide, samples(0, { a: { ok: 100 }, b: { ok: 50 } }, { v: 30 })).has('k')).toBe(false);
    expect(queues(wide, samples(0, { a: { ok: 100 } }, { v: 30, w: 1 })).has('k')).toBe(false);
  });
  it('never goes below zero', () => {
    expect(queues(saga, read(0, 10, 12)).get('k')!.waiting).toBe(0);
  });
});

describe('keptUp', () => {
  const start = read(0, 100, 100);
  it('catches a worker at 95% of the speed it needs', () => {
    const during = Array.from({ length: 6 }, (_, i) => read(i, 100 + i * 2000, 100 + i * 1900));
    expect(keptUp(saga, start, during, read(9, 10100, 9600))).toEqual([{ nodeId: 'k', published: 10000, grew: 500, behind: true, paused: false }]);
  });
  it('does not blame a worker for a few events in flight or an early hiccup', () => {
    expect(keptUp(saga, start, [read(1, 1100, 400), read(2, 5100, 5092), read(3, 9100, 9095)], read(9, 10100, 10100))![0]!.behind).toBe(false);
  });
  it('ignores what was already waiting before the load', () => {
    expect(keptUp(saga, read(0, 1000, 0), [read(1, 2000, 1000)], read(9, 2000, 1000))![0]).toMatchObject({ grew: 0, behind: false });
  });
  it('is unknown without a reading, and empty without a Kafka', () => {
    expect(keptUp(saga, start, [], start)).toBeUndefined();
    expect(keptUp(saga, start, [samples(1, { 'order-service': { ok: 5 } })], start)).toBeUndefined();
    expect(keptUp({ experimentId: 'x', nodes: [], edges: [] }, start, [], start)).toEqual([]);
  });
  it('is unknown when the only readings came before most of the traffic', () => {
    expect(keptUp(saga, start, [start], read(9, 1100, 200))).toBeUndefined();
    expect(keptUp(saga, start, [start], start)).toMatchObject([{ published: 0, behind: false }]);
  });
  it('tells a pause late in the load from workers that are too slow', () => {
    // waiting at each reading, 1000 events apart
    const run = (...waiting: number[]) => keptUp(saga, read(0, 0, 0), waiting.map((w, i) => read(i + 1, (i + 1) * 1000, (i + 1) * 1000 - w)), read(9, 9000, 9000))![0];
    expect(run(100, 200, 300, 400, 500, 600)).toMatchObject({ behind: true, paused: false });
    expect(run(0, 0, 0, 5, 300, 200)).toMatchObject({ behind: true, paused: true });
    expect(run(0, 0, 350, 300, 200, 150)).toMatchObject({ behind: true, paused: true });
  });
});
