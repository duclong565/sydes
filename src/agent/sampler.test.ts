import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { Sampler, type Tick } from './sampler.js';
import { saga, serviceText, workerText } from './test-kit.js';
import type { RunResult } from '../engine/runner.js';

const usage = ['order-service', 'order-events', 'payment-worker'].map((s) => ({ name: `sds-saga-${s}-1`, cpuPercent: 1, memMB: 2 }));

function setup(answer: () => Promise<RunResult> = async () => ({ code: 0, stderr: '', stdout: serviceText('order-service', { ok: 9, count: 9, sum: 3, wait: 1, inFlight: 2 }) + workerText('payment-worker', 4) })) {
  const run = vi.fn(answer);
  const sample = vi.fn(async () => usage);
  return { run, sample, sampler: new Sampler({ run }, { sample }, { id: 'saga', graph: saga }, 1000) };
}

describe('Sampler', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('reads once per beat however many are watching, and stops when nobody is', async () => {
    const { run, sampler } = setup();
    const a = vi.fn(), b = vi.fn();
    const offA = sampler.subscribe({ tick: a });
    const offB = sampler.subscribe({ tick: b });
    await vi.advanceTimersByTimeAsync(2000);
    expect(run).toHaveBeenCalledTimes(3);
    expect(a).toHaveBeenCalledTimes(3);
    expect(b).toHaveBeenCalledTimes(3);
    offA(); offB();
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('puts each number on its own part', async () => {
    const { sampler } = setup();
    let got: Tick | undefined;
    sampler.subscribe({ tick: (t) => { got = t; } });
    await vi.advanceTimersByTimeAsync(0);
    const by = Object.fromEntries(got!.frame.map((e) => [e.nodeId, e]));
    expect(by.o).toMatchObject({ service: 'order-service', cpuPercent: 1, finished: 9, busySec: 3, waitSec: 1, inFlight: 2, ok: 9 });
    expect(by.p).toMatchObject({ consumed: 4 });
    expect(by.k).toMatchObject({ published: 9, waiting: 5 });
    expect(by.k).not.toHaveProperty('ok');
  });

  it('leaves numbers out when a part did not answer', async () => {
    const { sampler } = setup(async () => ({ code: 0, stderr: '', stdout: workerText('payment-worker', 4) }));
    let got: Tick | undefined;
    sampler.subscribe({ tick: (t) => { got = t; } });
    await vi.advanceTimersByTimeAsync(0);
    const by = Object.fromEntries(got!.frame.map((e) => [e.nodeId, e]));
    expect(by.o).not.toHaveProperty('ok');
    expect(by.k).not.toHaveProperty('waiting');
    expect(by.p).toMatchObject({ consumed: 4 });
  });

  it('never overlaps readings, and stop() waits for the one in progress', async () => {
    let answer = (_: RunResult) => {};
    const { run, sampler } = setup(() => new Promise((r) => { answer = r; }));
    sampler.subscribe({ tick: vi.fn() });
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(1);
    const stopped = vi.fn();
    void sampler.stop().then(stopped);
    await vi.advanceTimersByTimeAsync(5000);
    expect(stopped).not.toHaveBeenCalled();
    answer({ code: 0, stdout: '', stderr: '' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(stopped).toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
    sampler.resume(); // the teardown failed: the run is still there
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('tells everyone when the run is gone', () => {
    const { sampler } = setup();
    const end = vi.fn();
    sampler.subscribe({ tick: vi.fn(), end });
    sampler.end();
    expect(end).toHaveBeenCalledTimes(1);
  });
});
