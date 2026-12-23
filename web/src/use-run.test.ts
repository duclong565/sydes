import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ActiveRun, LoadResult } from './api.js';
import { emptyDesign, fromGraph, toGraph, type Graph } from './design.js';
import { useDesign } from './store.js';
import { useLive } from './live-store.js';
import { useRun } from './use-run.js';

class MockWS {
  static all: MockWS[] = [];
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) { MockWS.all.push(this); }
  close() { this.closed = true; this.onclose?.(); }
}
const saga: Graph = {
  experimentId: 'saga',
  nodes: [{ id: 'o', type: 'service', label: 'Order Service', config: { latencyMs: 20, loadRate: 50 } }, { id: 'k', type: 'kafka', label: 'Order Events' }],
  edges: [{ source: 'o', target: 'k' }],
};
const pair = { ...saga, experimentId: 'pair' };
const result = (startedAt: number): LoadResult =>
  ({ startedAt, perTarget: [], perNode: [], perNodeComplete: true, queues: [], total: { requests: 1, targetRps: 1, achievedRps: 1, dropped: 0, droppedRps: 0, errorRate: 0 } });
const live = (graph: Graph, over: Partial<ActiveRun> = {}): ActiveRun => ({ runId: graph.experimentId, state: 'running', graph, ...over });

type Reply = unknown | ((body: string) => unknown);
const json = (v: unknown) => new Response(JSON.stringify(v));
/** Agent stand-in: longest matching path wins. */
function agent(replies: Record<string, Reply> = {}) {
  const all: Record<string, Reply> = {
    '/api/runs': [], '/api/status/': { state: 'running', services: [] }, '/api/compile': { ok: true, output: { compose: '' } },
    '/api/stop': { state: 'stopped' }, '/api/run': (b: string) => ({ runId: JSON.parse(b).graph.experimentId, state: 'starting' }), ...replies,
  };
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = Object.keys(all).filter((p) => url.startsWith(p)).sort((a, b) => b.length - a.length)[0]!;
    if (init?.method === 'POST') calls.push(url);
    const r = all[path];
    return json(typeof r === 'function' ? await r(String(init?.body ?? '')) : r);
  }));
  return calls;
}
const hook = () => renderHook(() => useRun()).result;
const drawing = () => toGraph(useDesign.getState().design);
const fail = () => { throw new Error('down'); };

beforeEach(() => {
  MockWS.all = [];
  vi.stubGlobal('WebSocket', MockWS);
  useDesign.setState({ design: emptyDesign(), selected: null, past: [], future: [] });
  useLive.getState().reset();
});
afterEach(() => { vi.useRealTimers(); });

async function running(replies: Record<string, Reply> = {}, over: Partial<ActiveRun> = {}) {
  useDesign.getState().open(fromGraph(saga));
  const calls = agent({ '/api/runs': [live(saga, over)], ...replies });
  const run = hook();
  await waitFor(() => expect(run.current.state).toBe('running'));
  return { run, calls };
}

describe('after a refresh', () => {
  it('picks up the live run and draws it on an empty board', async () => {
    agent({ '/api/runs': [live(saga)] });
    const run = hook();
    await waitFor(() => expect(run.current.state).toBe('running'));
    expect(drawing()).toEqual(saga);
    expect(run.current.runGraph).toEqual(saga);
    await waitFor(() => expect(MockWS.all.at(-1)?.url).toContain('/api/metrics/saga'));
  });
  it('prefers the run that matches the drawing', async () => {
    useDesign.getState().open(fromGraph(pair));
    agent({ '/api/runs': [live(saga), live(pair)] });
    const run = hook();
    await waitFor(() => expect(run.current.runGraph?.experimentId).toBe('pair'));
  });
  it('keeps the drawing and says so when the agent is unreachable', async () => {
    useDesign.getState().open(fromGraph(saga));
    agent({ '/api/runs': fail });
    const run = hook();
    await waitFor(() => expect(run.current.error).toMatch(/reach the agent/));
    expect(drawing()).toEqual(saga);
  });
  it('follows a load that was already running, then shows its result', async () => {
    let status: object = { state: 'running', services: [], load: { startedAt: 5, durationSec: 30, targets: [] } };
    const { run } = await running({ '/api/status/': () => status }, { load: { startedAt: 5, durationSec: 30, targets: [] } });
    expect(run.current.load).toMatchObject({ startedAt: 5, durationSec: 30 });
    status = { state: 'running', services: [], lastLoad: result(5) };
    await waitFor(() => expect(run.current.last?.result.startedAt).toBe(5), { timeout: 4000 });
    expect(run.current.load).toBeNull();
  });
});

describe('starting', () => {
  it('stops the old system only once the renamed drawing is known to compile', async () => {
    const { run, calls } = await running();
    act(() => useDesign.getState().edit((d) => ({ ...d, name: 'b' })));
    await act(() => run.current.start());
    expect(calls).toEqual(['/api/compile', '/api/stop', '/api/run']);
  });
  it('leaves the old system alone when the new drawing is invalid', async () => {
    const { run, calls } = await running({ '/api/compile': { ok: false, errors: [{ message: 'Kafka needs a publisher' }] } });
    act(() => useDesign.getState().edit((d) => ({ ...d, name: 'b' })));
    await act(() => run.current.start());
    expect(run.current.error).toMatch(/Kafka needs a publisher/);
    expect(calls).toEqual(['/api/compile']);
    expect(run.current.state).toBe('running');
  });
  it('does not start the new system when the old one cannot be stopped', async () => {
    const { run, calls } = await running({ '/api/stop': { error: 'docker is not responding' } });
    act(() => useDesign.getState().edit((d) => ({ ...d, name: 'b' })));
    await act(() => run.current.start());
    expect(run.current.error).toMatch(/docker is not responding/);
    expect(calls).toEqual(['/api/compile', '/api/stop']);
  });
  it('recovers when a failed run is started again under the same name', async () => {
    let runs = 0;
    useDesign.getState().open(fromGraph(saga));
    agent({
      '/api/run': () => { runs += 1; return { runId: 'saga', state: 'starting' }; }, '/api/runs': [],
      '/api/status/': () => (runs > 1 ? { state: 'running', services: [] } : { state: 'error', error: 'port taken', services: [] }),
    });
    const run = hook();
    await act(() => run.current.start());
    await waitFor(() => expect(run.current.error).toMatch(/port taken/));
    expect(run.current.state).toBe('error');
    await act(() => run.current.start());
    await waitFor(() => expect(run.current.state).toBe('running'));
    expect(run.current.error).toBeNull();
  });
});

describe('stopping', () => {
  it('clears the run and its live numbers', async () => {
    const { run } = await running();
    await waitFor(() => expect(MockWS.all.length).toBeGreaterThan(0));
    await act(() => run.current.stop());
    expect(run.current).toMatchObject({ state: 'stopped', runGraph: null });
    expect(MockWS.all.at(-1)!.closed).toBe(true);
    expect(useLive.getState().history).toEqual({});
  });
  it('explains how to clean up when the agent restarted and forgot the run', async () => {
    const { run } = await running({ '/api/stop': { error: 'unknown runId' } });
    await act(() => run.current.stop());
    expect(run.current.error).toMatch(/Start "saga" again, then stop it/);
  });
});

describe('while running', () => {
  it('keeps asking after a failed status request, and says the lamps are not known meanwhile', async () => {
    let down = false;
    const { run } = await running({ '/api/status/': () => (down ? fail() : { state: 'running', services: [{ name: 'x', state: 'running' }] }) });
    await waitFor(() => expect(run.current.services).toHaveLength(1));
    down = true;
    await waitFor(() => expect(run.current.services).toBeNull(), { timeout: 4000 });
    expect(run.current.error).toMatch(/reach the agent/);
    down = false;
    await waitFor(() => expect(run.current.services).toHaveLength(1), { timeout: 4000 });
    expect(run.current.error).toBeNull();
  }, 10_000);
  it('says so when the agent forgot the run', async () => {
    const { run } = await running();
    agent({ '/api/status/': { error: 'unknown runId' } });
    await waitFor(() => expect(run.current.error).toMatch(/no longer tracks/), { timeout: 4000 });
    expect(run.current.state).toBe('error');
  });
  it('opens the live channel again after it breaks', async () => {
    await running();
    await waitFor(() => expect(MockWS.all).toHaveLength(1));
    act(() => MockWS.all[0]!.close());
    await waitFor(() => expect(MockWS.all).toHaveLength(2), { timeout: 2500 });
    act(() => MockWS.all[1]!.onmessage?.({ data: JSON.stringify([{ service: 'order-service', nodeId: 'o', at: 1, cpuPercent: 1, memMB: 1, inFlight: 7 }]) }));
    expect(useLive.getState().now.o?.reading.inFlight).toBe(7);
  });
});

describe('traffic', () => {
  const targets = [{ nodeId: 'o', rate: 50 }];
  it('shows the load at once, then its result with the design it was measured on', async () => {
    let finish = (_: unknown) => {};
    const { run } = await running({ '/api/load/': () => new Promise((r) => { finish = r; }) });
    let sent: Promise<void>;
    act(() => { sent = run.current.send(30, targets); });
    expect(run.current.load).toMatchObject({ durationSec: 30, targets });
    await waitFor(() => { finish(result(7)); expect(run.current.load).toBeNull(); });
    await act(() => sent);
    expect(run.current.last).toEqual({ result: result(7), graph: saga });
  });
  it('moves a result aside only for a newer one, and keeps both over a restart', async () => {
    let at = 1;
    const { run } = await running({ '/api/load/': () => result(at) , '/api/status/': () => ({ state: 'running', services: [], lastLoad: result(at) }) }, { lastLoad: result(1) });
    expect(run.current.previous).toBeNull();
    at = 2;
    await act(() => run.current.send(5, targets));
    await act(() => run.current.start());
    await waitFor(() => expect(run.current.state).toBe('running'));
    expect([run.current.previous?.result.startedAt, run.current.last?.result.startedAt]).toEqual([1, 2]);
  });
  it('treats an early stop as a stop, not an error', async () => {
    const { run, calls } = await running({ '/api/load/saga/stop': { stopped: true }, '/api/load/': { stopped: true } });
    await act(() => run.current.stopTraffic());
    expect(calls).toContain('/api/load/saga/stop');
    await act(() => run.current.send(5, targets));
    expect(run.current).toMatchObject({ loadStopped: true, error: null, load: null, last: null });
  });
  it('still ends the load when a start was refused meanwhile', async () => {
    let finish = (_: unknown) => {};
    const { run } = await running({ '/api/load/': () => new Promise((r) => { finish = r; }), '/api/run': { ok: false, errors: [{ message: 'no' }] } });
    let sent: Promise<void>;
    act(() => { sent = run.current.send(30, targets); });
    await act(() => run.current.start());
    finish(result(9));
    await act(() => sent);
    expect(run.current).toMatchObject({ load: null, last: { graph: saga } });
  });
  it('shows why a load failed', async () => {
    const { run } = await running({ '/api/load/': { error: 'k6 exploded' } });
    await act(() => run.current.send(5, targets));
    expect(run.current.error).toMatch(/k6 exploded/);
  });
});
