import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from './server.js';
import { RealRunner } from '../engine/runner.js';
import type { FrameEntry, Tick } from './sampler.js';
import type { Graph } from '../compiler/types.js';
import type { LoadResult } from './types.js';
import type { LogEntry } from './logs.js';

const runner = new RealRunner();
const { app, runs } = buildServer({ runner, runRoot: mkdtempSync(join(tmpdir(), 'sds-live-')) });
const post = async (url: string, payload: object = {}) => (await app.inject({ method: 'POST', url, payload })).json();
const load = (id: string, nodeId: string, rate: number, durationSec: number): Promise<LoadResult> => post(`/api/load/${id}`, { durationSec, targets: [{ nodeId, rate }] });
const start = async (graph: Graph) => {
  expect(await post('/api/run', { graph })).toMatchObject({ state: 'starting' });
  await runs.get(graph.experimentId)!.task;
  expect(runs.get(graph.experimentId)).toMatchObject({ state: 'running' });
};
const watch = (id: string) => {
  const ticks: Tick[] = [];
  return { ticks, off: runs.get(id)!.sampler.subscribe({ tick: (t) => { ticks.push(t); } }), of: (nodeId: string) => ticks.map((t) => t.frame.find((e) => e.nodeId === nodeId)).filter((e): e is FrameEntry => e !== undefined) };
};
const logs = async (id: string): Promise<LogEntry[]> => (await app.inject({ method: 'GET', url: `/api/logs/${id}` })).json().entries;

const saga = (experimentId: string, workerMs: number): Graph => ({
  experimentId,
  nodes: [
    { id: 's', type: 'service', label: 'Order' }, { id: 'k', type: 'kafka', label: 'Events' },
    { id: 'w', type: 'worker', label: 'Payment', config: { latencyMs: workerMs } }, { id: 'd', type: 'db', label: 'Orders' },
  ],
  edges: [{ source: 's', target: 'k' }, { source: 'w', target: 'k' }, { source: 'w', target: 'd' }],
});

// Gated: needs RUN_DOCKER=1 and the sds/microservice:3 + sds/worker:2 images built; pulls kafka, postgres, k6.
describe.skipIf(!process.env.RUN_DOCKER)('live numbers (real docker)', () => {
  beforeAll(() => { expect(process.env.RUN_DOCKER).toBeTruthy(); });
  afterAll(async () => { for (const r of runs.active()) await post('/api/stop', { runId: r.id }); });

  it('sees events pile up behind a slow worker, without a log line per event', async () => {
    await start(saga('live-slow', 5));
    const w = watch('live-slow');
    const result = await load('live-slow', 's', 400, 10);
    w.off();
    expect(result.queues).toEqual([expect.objectContaining({ nodeId: 'k', behind: true })]);
    const waiting = w.of('k').map((e) => e.waiting!);
    console.log('waiting', waiting.join(' '), 'result', JSON.stringify(result.queues));
    expect(Math.max(...waiting)).toBeGreaterThan(1000);
    expect(w.of('d').at(-1)!.writes).toBeGreaterThan(0);
    const lines = (await logs('live-slow')).filter((l) => l.nodeId === 'w');
    expect(lines.length).toBeLessThan(10);
  }, 180_000);

  it('does not blame a worker that keeps up', async () => {
    await start(saga('live-fast', 0));
    const result = await load('live-fast', 's', 400, 8);
    console.log('fast', JSON.stringify(result.queues), 'avg', result.perTarget[0]!.latencyAvgMs);
    expect(result.queues).toEqual([expect.objectContaining({ behind: false })]);
    expect(result.queues![0]!.published).toBeGreaterThan(2000);
  }, 180_000);

  it('blames the service that failed, not the one that called it, and logs it', async () => {
    await start({
      experimentId: 'live-fail',
      nodes: [{ id: 'a', type: 'service', label: 'Edge A' }, { id: 'b', type: 'service', label: 'Edge B', config: { errorRate: 0.5, latencyMs: 480 } }],
      edges: [{ source: 'a', target: 'b' }],
    });
    const w = watch('live-fail');
    const result = await load('live-fail', 'a', 200, 6);
    w.off();
    const by = Object.fromEntries(result.perNode.map((n) => [n.nodeId, n]));
    expect(result.perNodeComplete).toBe(true);
    expect(by.b!.failedOwn).toBeGreaterThan(300);
    expect(by.a).toMatchObject({ failedOwn: 0, failedCall: by.b!.failedOwn });
    const inside = Math.max(...w.of('b').map((e) => e.inFlight!));
    console.log('inside Edge B', inside);
    expect(inside).toBeGreaterThan(75);
    expect(inside).toBeLessThan(120);
    const errors = (await logs('live-fail')).filter((l) => l.error);
    expect(errors.find((l) => l.nodeId === 'b')!.text).toMatch(/requests failed in the last second \(500\)/);
    expect(errors.find((l) => l.nodeId === 'a')!.text).toMatch(/at the service it calls .*\(502\)/);
    expect(errors.length).toBeLessThan(20);

    const pending = load('live-fail', 'a', 50, 60);
    await new Promise((r) => setTimeout(r, 3000));
    expect(await post('/api/stop', { runId: 'live-fail' })).toMatchObject({ state: 'stopped' });
    expect(await pending).toEqual({ stopped: true });
    const left = await runner.run(['docker', 'ps', '-aq', '--filter', 'name=sds-live-fail']);
    expect(left.stdout.trim()).toBe('');
  }, 120_000);
});
