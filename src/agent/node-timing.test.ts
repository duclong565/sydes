import { describe, it, expect } from 'vitest';
import { diffTimings, scrape, toSamples } from './node-timing.js';
import { saga, samples, serviceText, workerText } from './test-kit.js';
import type { Runner } from '../engine/runner.js';
import type { GraphNode } from '../compiler/types.js';

const nodes: GraphNode[] = [
  { id: 'a', type: 'service', label: 'Edge A' },
  { id: 'b', type: 'service', label: 'Edge B' },
];

describe('toSamples', () => {
  it('reads services by status and workers by outcome', () => {
    const s = toSamples(serviceText('order-service', { sum: 1.5e1, count: 14, wait: 2, inFlight: 3, ok: 10, failedOwn: 2, failedCall: 1, failedPublish: 1 }) + workerText('payment-worker', 7, 2), saga.nodes, 5);
    expect(s.at).toBe(5);
    expect(s.services.get('order-service')).toEqual({ sum: 15, count: 14, wait: 2, inFlight: 3, ok: 10, failedOwn: 2, failedCall: 1, failedPublish: 1 });
    expect(s.workers.get('payment-worker')).toEqual({ consumed: 9 });
  });

  it('leaves out a part whose answer was cut short, and keeps the others', () => {
    const cut = serviceText('edge-a').split('\n').slice(0, 5).join('\n') + '\n';
    const s = toSamples(cut + serviceText('edge-b', { ok: 4 }), nodes, 0);
    expect([...s.services.keys()]).toEqual(['edge-b']);
  });
});

describe('diffTimings', () => {
  const zero = samples(0, { 'edge-a': {}, 'edge-b': {} });

  it('separates own time from waiting, sorts by own time and counts each kind of failure', () => {
    const after = samples(1, { 'edge-a': { sum: 10.05, count: 10, wait: 10, ok: 6, failedCall: 4 }, 'edge-b': { sum: 10, count: 10, ok: 6, failedOwn: 4 } });
    const { perNode, complete } = diffTimings(zero, after, nodes);
    expect(complete).toBe(true);
    expect(perNode.map((t) => t.nodeId)).toEqual(['b', 'a']);
    expect(perNode[0]).toMatchObject({ ownMs: 1000, failedOwn: 4, failedCall: 0 });
    expect(perNode[1]!.avgMs).toBeCloseTo(1005);
    expect(perNode[1]!.ownMs).toBeCloseTo(5);
    expect(perNode[1]).toMatchObject({ requests: 10, failedOwn: 0, failedCall: 4 });
  });

  it.each([
    ['did not answer', { 'edge-a': { sum: 1, count: 5 } }, ['a'], false],
    ['restarted', { 'edge-a': { sum: 1, count: 5 }, 'edge-b': { sum: 1, count: 9, ok: -1 } }, ['a'], false],
    ['is still holding its first requests', { 'edge-a': { sum: 1, count: 5 }, 'edge-b': { inFlight: 96 } }, ['a'], false],
    ['received nothing', { 'edge-a': { sum: 1, count: 5 }, 'edge-b': {} }, ['a'], true],
  ])('does not claim a full picture when a service %s', (_why, after, measured, complete) => {
    const out = diffTimings(zero, samples(1, after), nodes);
    expect(out.perNode.map((t) => t.nodeId)).toEqual(measured);
    expect(out.complete).toBe(complete);
  });
});

describe('scrape', () => {
  it('returns nothing when the command fails', async () => {
    const runner: Runner = { run: async () => ({ code: 1, stdout: serviceText('order-service'), stderr: 'x' }) };
    expect((await scrape(runner, 'x', saga)).services.size).toBe(0);
  });

  it('asks services and workers only, and starts no container when there is neither', async () => {
    const calls: string[][] = [];
    const runner: Runner = { run: async (argv) => { calls.push(argv); return { code: 0, stdout: '', stderr: '' }; } };
    await scrape(runner, 'x', { experimentId: 'x', nodes: [], edges: [] });
    expect(calls).toEqual([]);
    await scrape(runner, 'x', saga);
    expect(calls[0]!.slice(-3)).toEqual(['sh', 'order-service', 'payment-worker']);
  });
});
