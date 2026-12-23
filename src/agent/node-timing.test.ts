import { describe, it, expect } from 'vitest';
import { diffTimings, parseSamples, scrape, type Sample } from './node-timing.js';
import type { Runner } from '../engine/runner.js';
import type { GraphNode } from '../compiler/types.js';

const block = (slug: string, sum: number, count: number, wait: number) =>
  [
    `# node ${slug}`,
    '# HELP http_request_duration_seconds HTTP request latency.',
    `http_request_duration_seconds_bucket{le="+Inf"} ${count}`,
    `http_request_duration_seconds_sum ${sum}`,
    `http_request_duration_seconds_count ${count}`,
    `downstream_wait_seconds_total ${wait}`,
  ].join('\n');

const nodes: GraphNode[] = [
  { id: 'a', type: 'service', label: 'Edge A' },
  { id: 'b', type: 'service', label: 'Edge B' },
];
const zero: Sample = { sum: 0, count: 0, wait: 0 };
const samples = (a?: Sample, b?: Sample) =>
  new Map([...(a ? [['edge-a', a] as const] : []), ...(b ? [['edge-b', b] as const] : [])]);

describe('parseSamples', () => {
  it('reads the three totals of each node', () => {
    const out = parseSamples(`${block('edge-a', 10.05, 10, 1.5e1)}\n${block('edge-b', 2, 4, 0)}\n`);
    expect(out.get('edge-a')).toEqual({ sum: 10.05, count: 10, wait: 15 });
    expect(out.get('edge-b')).toEqual({ sum: 2, count: 4, wait: 0 });
  });

  it('leaves out a node that does not report all three', () => {
    expect(parseSamples('# node edge-a\nhttp_request_duration_seconds_sum 1\n').size).toBe(0);
  });
});

describe('diffTimings', () => {
  it('separates own time from waiting and sorts by own time', () => {
    const out = diffTimings(samples(zero, zero), samples({ sum: 10.05, count: 10, wait: 10 }, { sum: 10, count: 10, wait: 0 }), nodes);
    expect(out.map((t) => t.nodeId)).toEqual(['b', 'a']);
    expect(out[0]!.ownMs).toBeCloseTo(1000);
    expect(out[1]!.avgMs).toBeCloseTo(1005);
    expect(out[1]!.ownMs).toBeCloseTo(5);
    expect(out[1]!.requests).toBe(10);
  });

  it('skips a node with no new requests, reset counters, or a missing sample', () => {
    const five: Sample = { sum: 5, count: 5, wait: 0 };
    expect(diffTimings(samples(five, five), samples(five, zero), nodes)).toEqual([]);
    expect(diffTimings(samples(zero), samples(five, five), nodes).map((t) => t.nodeId)).toEqual(['a']);
    // restarted mid-load: count overtook the old value, sum did not
    expect(diffTimings(samples(five), samples({ sum: 1, count: 9, wait: 0 }), nodes)).toEqual([]);
  });
});

describe('scrape', () => {
  it('returns nothing when the command fails', async () => {
    const runner: Runner = { run: async () => ({ code: 1, stdout: block('edge-a', 1, 1, 0), stderr: 'x' }) };
    expect((await scrape(runner, 'x', ['edge-a'])).size).toBe(0);
  });

  it('does not start a container when there is no service', async () => {
    let calls = 0;
    const runner: Runner = { run: async () => { calls += 1; return { code: 0, stdout: '', stderr: '' }; } };
    expect((await scrape(runner, 'x', [])).size).toBe(0);
    expect(calls).toBe(0);
  });
});
