import { describe, it, expect } from 'vitest';
import type { LoadResult } from '../agent/types.js';
import type { Graph } from '../compiler/types.js';
import { judge } from './judge.js';

const level: Parameters<typeof judge>[0] = { goalMs: 100, traffic: { rate: 100, durationSec: 10 }, bricks: [] };
const graph: Graph = {
  experimentId: 'x', edges: [['a', 'b'], ['a', 'full'], ['a', 'slow'], ['a', 'k'], ['w-1', 'k'], ['v-1', 'k']].map(([source, target]) => ({ source: source!, target: target! })),
  nodes: [{ id: 'a', type: 'service', label: 'A', config: { loadRate: 100 } }, { id: 'k', type: 'kafka', label: 'K' }, { id: 'w-1', type: 'worker', label: 'W' }, { id: 'v-1', type: 'worker', label: 'V' }],
};
const second = (failed: number | null, avgMs: number | null = 40) => ({ failed, avgMs });
const timing = (nodeId: string, over: object = {}) => ({ nodeId, requests: 1000, avgMs: 40, ownMs: 40, waitMs: 0, ok: 1000, failedOwn: 0, failedCall: 0, failedPublish: 0, refused: 0, ...over });
const load = (o: { failed?: number; avg?: number | null; seconds?: LoadResult['seconds']; saturated?: boolean; requests?: number; perNode?: LoadResult['perNode']; complete?: boolean } = {}): LoadResult => ({
  startedAt: 1,
  seconds: 'seconds' in o ? o.seconds : Array(10).fill(second(o.failed ?? 0, o.avg === undefined ? 40 : o.avg)),
  perTarget: [{ slug: 'a', targetRps: 100, achievedRps: 100, requests: o.requests ?? 1000, dropped: 0, droppedRps: 0, errorRate: o.failed ?? 0, latencyAvgMs: 20, answeredAvgMs: o.avg === undefined ? 40 : o.avg, latencyP95Ms: 50, latencyMaxMs: 60, saturated: o.saturated ?? false }],
  total: { requests: 1000, targetRps: 100, achievedRps: 100, dropped: 0, droppedRps: 0, errorRate: o.failed ?? 0 },
  perNode: o.perNode ?? [timing('a')], perNodeComplete: o.complete ?? true,
});

describe('judge', () => {
  it('passes on the time of answered requests and at most 1% refused', () => {
    expect(judge(level, graph, load({ failed: 0.01, avg: 100 }))).toEqual({ result: 'passed', avgMs: 100, refused: 0.01 });
  });
  it('fails when it is too much in every second, and names the part that turned most away', () => {
    const r = judge(level, graph, load({ failed: 0.2, perNode: [timing('slow', { ownMs: 90 }), timing('full', { requests: 800, refused: 200 })] }));
    expect(r).toMatchObject({ result: 'failed', refused: 0.2, jam: { nodeId: 'full', perSec: 100, refusedPerSec: 20 } });
  });
  it('names the slowest part when nothing was turned away', () => {
    expect(judge(level, graph, load({ avg: 150, perNode: [timing('a'), timing('b', { ownMs: 140 })] })).jam).toMatchObject({ nodeId: 'b', refusedPerSec: 0, ownMs: 140 });
  });
  it('names the slowest part, not one that turned a single request away', () => {
    expect(judge(level, graph, load({ avg: 150, failed: 0.001, perNode: [timing('a', { refused: 1 }), timing('b', { ownMs: 140 })] })).jam).toMatchObject({ nodeId: 'b' });
  });
  it('fails when nothing was answered', () => { expect(judge(level, graph, load({ failed: 1, avg: null })).result).toBe('failed'); });
  it('does not count a run that was bad only for a moment', () => {
    const stalled = [second(0), second(0), second(0.9), second(0.6, 900), second(null, null), ...Array(5).fill(second(0))];
    expect(judge(level, graph, load({ failed: 0.11, avg: 190, seconds: stalled })).result).toBe('unclear');
  });
  it('does not count a run without enough traffic, or without the numbers to tell', () => {
    expect(judge(level, graph, load({ saturated: true, failed: 0.5 })).result).toBe('unclear');
    expect(judge(level, graph, load({ requests: 0 }))).toEqual({ result: 'unclear', avgMs: null, refused: null });
    expect(judge(level, graph, load({ failed: 0.5, seconds: undefined })).result).toBe('unclear');
  });
  describe('with workers', () => {
    const both = { ...level, keepUp: true as const, every: ['w', 'v'], bricks: [{ key: 'w', type: 'worker' as const, name: 'W', latencyMs: 20, count: 1 }, { key: 'v', type: 'worker' as const, name: 'V', latencyMs: 5, count: 1 }] };
    const queue = (behind = false, paused = false) => [{ nodeId: 'k', published: 1000, grew: behind ? 90 : 0, behind, paused }];
    const run = (over: Partial<LoadResult>) => judge(both, graph, { ...load(), queues: queue(), consumed: { 'w-1': 1000, 'v-1': 990 }, ...over });
    it('passes when they keep up and each kind did everything', () => { expect(run({})).toMatchObject({ result: 'passed', work: [{ brick: 'w', done: 1000, of: 1000 }, { brick: 'v', done: 990, of: 1000 }] }); });
    it('fails when one kind saw only a part', () => { expect(run({ consumed: { 'w-1': 500, 'v-1': 500 } })).toMatchObject({ result: 'failed', work: [{ done: 500 }, { done: 500 }] }); });
    it('names the fullest worker when they fall behind', () => { expect(run({ queues: queue(true), consumed: { 'w-1': 480, 'v-1': 500 } })).toMatchObject({ result: 'failed', behind: { nodeId: 'w-1', perSec: 48, waiting: 90, idle: 0 } }); });
    it('does not count a run in which the workers only paused', () => { expect(run({ queues: queue(true, true), consumed: { 'w-1': 800, 'v-1': 800 } }).result).toBe('unclear'); });
    it('does not count a short queue, which a busy computer leaves too', () => { expect(run({ queues: [{ ...queue(true)[0]!, grew: 33 }] }).result).toBe('unclear'); });
    it('counts the workers that got nothing', () => { expect(run({ queues: queue(true), consumed: { 'w-1': 910, 'v-1': 0 } }).behind).toMatchObject({ nodeId: 'w-1', idle: 1 }); });
    it('does not count when the workers could not be read', () => {
      expect(run({ queues: undefined }).result).toBe('unclear');
      expect(run({ consumed: { 'w-1': 1000 } }).result).toBe('unclear');
    });
  });
  it('looks only at the traffic that has to survive, and at the parts it passes', () => {
    const two = { ...level, sources: [{ brick: 'a', rate: 100 }, { brick: 'r', rate: 100, mayFail: true as const }] };
    const apart: Graph = { experimentId: 'x', edges: [{ source: 'a-1', target: 'c' }], nodes: [{ id: 'a-1', type: 'service', label: 'A', config: { loadRate: 100 } }, { id: 'r-1', type: 'service', label: 'R', config: { loadRate: 100 } }, { id: 'c', type: 'service', label: 'C' }] };
    const [good, awful] = [load().perTarget[0]!, load({ failed: 0.9, avg: 900, saturated: true }).perTarget[0]!];
    expect(judge(two, apart, { ...load(), perTarget: [good, awful] }).result).toBe('passed');
    const slow = { ...load({ failed: 0.3, perNode: [timing('r-1', { refused: 900 }), timing('c', { refused: 300 })] }), perTarget: [load({ failed: 0.3 }).perTarget[0]!, awful] };
    expect(judge(two, apart, slow)).toMatchObject({ result: 'failed', refused: 0.3, jam: { nodeId: 'c' } });
  });
  it('blames nobody when a part could not be read', () => { expect(judge(level, graph, load({ failed: 0.5, complete: false })).jam).toBeUndefined(); });
});
