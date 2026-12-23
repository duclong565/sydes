import { describe, it, expect } from 'vitest';
import type { LoadResult, NodeTiming, TargetResult } from './api.js';
import type { Graph } from './design.js';
import { judge } from './verdict.js';

const graph: Graph = {
  experimentId: 'x',
  nodes: [
    { id: 'a', type: 'service', label: 'Shop' }, { id: 'b', type: 'service', label: 'Payment' },
    { id: 'k', type: 'kafka', label: 'Events' }, { id: 'w', type: 'worker', label: 'Mailer' },
  ],
  edges: [{ source: 'a', target: 'b' }, { source: 'b', target: 'k' }, { source: 'w', target: 'k' }],
};
const target = (over: Partial<TargetResult> = {}): TargetResult =>
  ({ slug: 'shop', targetRps: 100, achievedRps: 100, requests: 1000, dropped: 0, droppedRps: 0, errorRate: 0, latencyAvgMs: 50, answeredAvgMs: over.latencyAvgMs ?? 50, latencyP95Ms: 60, latencyMaxMs: 70, saturated: false, ...over });
const timing = (nodeId: string, ownMs: number, over: Partial<NodeTiming> = {}): NodeTiming =>
  ({ nodeId, ownMs, avgMs: ownMs, waitMs: 0, requests: 1000, ok: 1000, failedOwn: 0, failedCall: 0, failedPublish: 0, refused: 0, ...over });
function result({ errorRate = 0, ...over }: Partial<LoadResult> & { errorRate?: number } = {}): LoadResult {
  return {
    startedAt: 1, perTarget: [target()], perNode: [timing('b', 9), timing('a', 5)], perNodeComplete: true,
    queues: [{ nodeId: 'k', published: 1000, grew: 0, behind: false, paused: false }],
    total: { requests: 1000, targetRps: 100, achievedRps: 100, dropped: 0, droppedRps: 0, errorRate }, ...over,
  };
}
const say = (r: LoadResult, goal = 100) => judge(r, graph, goal);

describe('goal', () => {
  it('weighs each target by its requests', () => {
    expect(say(result({ perTarget: [target({ requests: 300, latencyAvgMs: 10 }), target({ requests: 100, latencyAvgMs: 90 })] })).avg).toBe(30);
  });
  it('is reached at exactly the goal', () => expect(say(result(), 50)).toMatchObject({ met: true, status: 'average, goal reached' }));
  it.each<[string, LoadResult, number, RegExp]>([
    ['too slow', result(), 49, /1 ms over goal/],
    ['over 1% failed', result({ errorRate: 0.02 }), 100, /2% failed/],
    ['a full target', result({ perTarget: [target({ saturated: true, achievedRps: 60 })] }), 100, /40 requests\/s were not completed/],
    ['a worker behind', result({ queues: [{ nodeId: 'k', published: 1000, grew: 300, behind: true, paused: false }] }), 100, /work piles up/],
    ['workers not checked', result({ queues: undefined }), 100, /Could not check the workers/],
    ['nothing finished', result({ perTarget: [target({ requests: 0 })] }), 100, /No request was answered/],
  ])('is not reached with %s', (_, r, goal, status) => {
    expect(say(r, goal).met).toBe(false);
    expect(say(r, goal).status).toMatch(status);
  });
  it('does not need workers in a design without Kafka', () => {
    expect(judge(result({ queues: [] }), { ...graph, nodes: graph.nodes.slice(0, 2), edges: graph.edges.slice(0, 1) }, 100).met).toBe(true);
  });
});

describe('what is in the way', () => {
  it('names the service that fails by itself, not the one that calls it', () => {
    const perNode = [timing('a', 5, { failedCall: 500 }), timing('b', 5, { failedOwn: 500 })];
    expect(say(result({ errorRate: 0.5, perNode }))).toMatchObject({ nodeId: 'b', title: 'Payment is failing requests' });
  });
  it('names the full service, not the one that called it', () => {
    const perNode = [timing('a', 5, { failedCall: 200 }), timing('b', 40, { requests: 800, refused: 200 })];
    expect(say(result({ errorRate: 0.2, perNode }))).toMatchObject({ nodeId: 'b', title: 'Payment is full', detail: 'It turned away 20% of the requests it got. Let it handle more at once, make it faster, or share the work.' });
  });
  it('does not let quick refusals make the average look good', () => {
    expect(say(result({ errorRate: 0.5, perTarget: [target({ requests: 100, errorRate: 0.5, latencyAvgMs: 21, answeredAvgMs: 41 })] })).avg).toBe(41);
  });
  it('points at Kafka when events could not be sent', () => {
    expect(say(result({ errorRate: 0.5, perNode: [timing('b', 5, { failedPublish: 500 })] }))).toMatchObject({ nodeId: 'k' });
  });
  it('admits it when no part reported the failures', () => {
    expect(say(result({ errorRate: 0.5 })).nodeId).toBeUndefined();
    expect(say(result({ errorRate: 0.5 })).title).toBe('Requests are failing');
  });
  it('puts a worker that is behind before a slow service', () => {
    const r = result({ perNode: [timing('b', 480), timing('a', 5)], queues: [{ nodeId: 'k', published: 1000, grew: 300, behind: true, paused: false }] });
    expect(say(r)).toMatchObject({ nodeId: 'w', title: 'Mailer cannot keep up' });
  });
  it('names a service only when it clearly stands out', () => {
    const slow = result({ perNode: [timing('b', 480), timing('a', 5)] });
    expect(say(slow, 10)).toMatchObject({ nodeId: 'b', title: 'Payment is holding your system back' });
    expect(say(slow, 100)).toMatchObject({ nodeId: 'b', met: true, title: 'Payment takes the most time' });
    expect(say(result({ perNode: [timing('b', 20), timing('a', 11)] })).nodeId).toBeUndefined();
    expect(say(result({ perNode: [timing('b', 9)] })).nodeId).toBeUndefined();
  });
  it('names nobody when a service could not be measured', () => {
    expect(say(result({ perNode: [timing('b', 480)], perNodeComplete: false }))).toMatchObject({ title: 'Not every service could be measured' });
  });
});
