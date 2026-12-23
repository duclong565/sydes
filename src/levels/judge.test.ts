import { describe, it, expect } from 'vitest';
import type { LoadResult } from '../agent/types.js';
import { judge } from './judge.js';

const level = { goalMs: 100, traffic: { rate: 100, durationSec: 10 } };
const second = (failed: number | null, avgMs: number | null = 40) => ({ failed, avgMs });
const timing = (nodeId: string, over: object = {}) => ({ nodeId, requests: 1000, avgMs: 40, ownMs: 40, ok: 1000, failedOwn: 0, failedCall: 0, failedPublish: 0, refused: 0, ...over });
const load = (o: { failed?: number; avg?: number | null; seconds?: LoadResult['seconds']; saturated?: boolean; requests?: number; perNode?: LoadResult['perNode']; complete?: boolean } = {}): LoadResult => ({
  startedAt: 1,
  seconds: 'seconds' in o ? o.seconds : Array(10).fill(second(o.failed ?? 0, o.avg === undefined ? 40 : o.avg)),
  perTarget: [{ slug: 'a', targetRps: 100, achievedRps: 100, requests: o.requests ?? 1000, dropped: 0, droppedRps: 0, errorRate: o.failed ?? 0, latencyAvgMs: 20, answeredAvgMs: o.avg === undefined ? 40 : o.avg, latencyP95Ms: 50, latencyMaxMs: 60, saturated: o.saturated ?? false }],
  total: { requests: 1000, targetRps: 100, achievedRps: 100, dropped: 0, droppedRps: 0, errorRate: o.failed ?? 0 },
  perNode: o.perNode ?? [timing('a')], perNodeComplete: o.complete ?? true,
});

describe('judge', () => {
  it('passes on the time of answered requests and at most 1% refused', () => {
    expect(judge(level, load({ failed: 0.01, avg: 100 }))).toEqual({ result: 'passed', avgMs: 100, refused: 0.01 });
  });
  it('fails when it is too much in every second, and names the part that turned most away', () => {
    const r = judge(level, load({ failed: 0.2, perNode: [timing('slow', { ownMs: 90 }), timing('full', { requests: 800, refused: 200 })] }));
    expect(r).toMatchObject({ result: 'failed', refused: 0.2, jam: { nodeId: 'full', perSec: 100, refusedPerSec: 20 } });
  });
  it('names the slowest part when nothing was turned away', () => {
    expect(judge(level, load({ avg: 150, perNode: [timing('a'), timing('b', { ownMs: 140 })] })).jam).toMatchObject({ nodeId: 'b', refusedPerSec: 0, ownMs: 140 });
  });
  it('names the slowest part, not one that turned a single request away', () => {
    expect(judge(level, load({ avg: 150, failed: 0.001, perNode: [timing('a', { refused: 1 }), timing('b', { ownMs: 140 })] })).jam).toMatchObject({ nodeId: 'b' });
  });
  it('fails when nothing was answered', () => { expect(judge(level, load({ failed: 1, avg: null })).result).toBe('failed'); });
  it('does not count a run that was bad only for a moment', () => {
    const stalled = [second(0), second(0), second(0.9), second(0.6, 900), second(null, null), ...Array(5).fill(second(0))];
    expect(judge(level, load({ failed: 0.11, avg: 190, seconds: stalled })).result).toBe('unclear');
  });
  it('does not count a run without enough traffic, or without the numbers to tell', () => {
    expect(judge(level, load({ saturated: true, failed: 0.5 })).result).toBe('unclear');
    expect(judge(level, load({ requests: 0 }))).toEqual({ result: 'unclear', avgMs: null, refused: null });
    expect(judge(level, load({ failed: 0.5, seconds: undefined })).result).toBe('unclear');
  });
  it('blames nobody when a part could not be read', () => { expect(judge(level, load({ failed: 0.5, complete: false })).jam).toBeUndefined(); });
});
