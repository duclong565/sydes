import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from './server.js';
import { saga, serviceText, workerText } from './test-kit.js';
import type { Runner } from '../engine/runner.js';

const OK = { code: 0, stdout: '', stderr: '' };
const kind = (argv: string[]) =>
  argv.includes('--entrypoint') ? 'read' : argv.includes('--summary-export=/sds/summary.json') ? 'k6' : argv.includes('rm') ? 'kill'
  : argv.includes('up') ? 'up' : argv.includes('down') ? 'down' : 'other';

/** A Docker where k6 runs until it is killed or `finish()` is called, and readings can be held back. */
class Docker implements Runner {
  calls: string[] = [];
  downFails = false;
  holdRead?: Promise<void>;
  holdUp?: Promise<void>;
  holdDown?: Promise<void>;
  ps = '[]';
  private exit?: (code: number) => void;
  private runDir = '';
  async run(argv: string[]) {
    const k = kind(argv);
    if (k !== 'other') this.calls.push(k);
    if (k === 'read') { await this.holdRead; this.calls.push('read done'); return { ...OK, stdout: serviceText('order-service') + workerText('payment-worker', 0) }; }
    if (k === 'up') { await this.holdUp; this.calls.push('up done'); }
    if (k === 'down') await this.holdDown;
    if (k === 'kill') { this.exit?.(137); return OK; }
    if (k === 'down' && this.downFails) return { ...OK, code: 1, stderr: 'docker is not responding' };
    if (k !== 'k6') return argv.includes('ps') ? { ...OK, stdout: this.ps } : OK;
    this.runDir = argv[argv.indexOf('-v') + 1]!.replace(/:\/sds$/, '');
    const code = await new Promise<number>((r) => { this.exit = r; });
    this.exit = undefined;
    this.calls.push('k6 done');
    return { ...OK, code };
  }
  get k6Running() { return this.exit !== undefined; }
  finish() { writeFileSync(join(this.runDir, 'summary.json'), '{}'); this.exit?.(0); }
}

const until = async (ok: () => boolean) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); expect(ok()).toBe(true); };

async function running() {
  const docker = new Docker();
  const { app, runs } = buildServer({
    runner: docker, runRoot: mkdtempSync(join(tmpdir(), 'sds-stop-')),
    statsSource: { list: async () => [], stats: async () => { throw new Error('unused'); } },
  });
  const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, payload });
  await post('/api/run', { graph: saga });
  await runs.get('saga')!.task;
  const load = () => post('/api/load/saga', { durationSec: 10, targets: [{ nodeId: 'o', rate: 20 }] });
  const status = async () => (await app.inject({ method: 'GET', url: '/api/status/saga' })).json();
  return { docker, runs, post, load, status };
}

describe('stopping a load', () => {
  it('ends k6 and answers "stopped" on both requests, with no error', async () => {
    const { docker, post, load, status } = await running();
    const pending = load();
    await until(() => docker.k6Running);
    expect(await status()).toMatchObject({ loadInFlight: true, load: { durationSec: 10, targets: [{ nodeId: 'o', rate: 20 }] } });
    expect((await post('/api/load/saga/stop')).json()).toEqual({ stopped: true });
    const res = await pending;
    expect([res.statusCode, res.json()]).toEqual([200, { stopped: true }]);
    expect(await status()).toMatchObject({ loadInFlight: false, loadStopped: true });
    expect((await post('/api/load/saga/stop')).statusCode).toBe(409);
  });

  it('never starts k6 when stopped during the first reading', async () => {
    const { docker, post, load } = await running();
    let release = () => {};
    docker.holdRead = new Promise((r) => { release = r; });
    const pending = load();
    await until(() => docker.calls.includes('read'));
    const stop = post('/api/load/saga/stop');
    await until(() => docker.calls.includes('kill'));
    release();
    expect((await pending).json()).toEqual({ stopped: true });
    await stop;
    expect(docker.calls).not.toContain('k6');
  });

  it('a finished load clears the mark and says what the workers did', async () => {
    const { docker, runs, load, status } = await running();
    runs.get('saga')!.loadStopped = true;
    const pending = load();
    await until(() => docker.k6Running);
    docker.finish();
    expect((await pending).json()).toMatchObject({ perNodeComplete: true, startedAt: expect.any(Number) });
    expect((await status()).loadStopped).toBe(false);
  });

  it('forgets an earlier stop as soon as the next load starts', async () => {
    const { docker, runs, load, status } = await running();
    runs.get('saga')!.loadStopped = true;
    const pending = load();
    await until(() => docker.k6Running);
    expect((await status()).loadStopped).toBe(false);
    docker.finish();
    await pending;
  });
});

describe('starting and stopping a run', () => {
  it('shows which containers are up while the rest are still starting', async () => {
    const { docker, runs, post, status } = await running();
    let release = () => {};
    docker.holdUp = new Promise((r) => { release = r; });
    docker.ps = '[{"Name":"sds-saga-order-service-1","State":"running","Health":"healthy"}]';
    await post('/api/run', { graph: saga });
    expect(await status()).toMatchObject({ state: 'starting', services: [{ name: 'sds-saga-order-service-1', health: 'healthy' }] });
    docker.ps = 'not json';
    expect(await status()).toMatchObject({ state: 'starting', services: [] });
    release();
    await runs.get('saga')!.task;
  });

  it('removes the containers again when Docker was still creating them', async () => {
    const { docker, runs, post } = await running();
    let release = () => {};
    docker.holdUp = new Promise((r) => { release = r; });
    await post('/api/run', { graph: saga });
    await until(() => docker.calls.at(-1) === 'up');
    await post('/api/stop', { runId: 'saga' });
    release();
    await runs.get('saga')!.cleanup;
    expect(docker.calls.slice(-2)).toEqual(['up done', 'down']);
  });

  it.each(['/api/stop', '/api/run'])('%s tells everyone who is watching that the run is over', async (url) => {
    const { runs, post } = await running();
    let ended = 0;
    runs.get('saga')!.sampler.subscribe({ tick: () => {}, end: () => { ended += 1; } });
    await post(url, { runId: 'saga', graph: saga });
    expect(ended).toBe(1);
  });

  it('starts a design once when it is asked for twice at the same time', async () => {
    const { docker, post } = await running();
    docker.calls = [];
    docker.holdDown = new Promise((r) => { setTimeout(r, 50); }); // both requests are in by then
    const codes = (await Promise.all([post('/api/run', { graph: saga }), post('/api/run', { graph: saga })])).map((r) => r.statusCode);
    expect(codes.sort()).toEqual([202, 409]);
    await until(() => docker.calls.includes('up'));
    expect(docker.calls.filter((c) => c === 'up')).toHaveLength(1);
  });
});

describe('stopping the run during a load', () => {
  it.each(['/api/stop', '/api/run'])('%s lets k6 and every reading end before removing the network', async (url) => {
    const { docker, post, load } = await running();
    const pending = load();
    await until(() => docker.k6Running);
    docker.calls = [];
    expect((await post(url, { runId: 'saga', graph: saga })).statusCode).toBeLessThan(300);
    expect((await pending).json()).toEqual({ stopped: true });
    const down = docker.calls.indexOf('down');
    expect(docker.calls.indexOf('k6 done')).toBeLessThan(down);
    expect(docker.calls.slice(down + 1)).not.toContain('read');
    expect(docker.calls.slice(down + 1)).not.toContain('read done');
  });

  it('keeps the run usable when Docker cannot remove it', async () => {
    const { docker, post, load, status } = await running();
    docker.downFails = true;
    expect((await post('/api/stop', { runId: 'saga' })).statusCode).toBe(500);
    expect((await status()).state).toBe('running');
    const pending = load();
    await until(() => docker.k6Running);
    docker.finish();
    expect((await pending).statusCode).toBe(200);
  });
});
