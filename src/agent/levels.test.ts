import { afterEach, describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Runner, RunResult } from '../engine/runner.js';
import { LEVELS } from '../levels/levels.js';
import { buildServer } from './server.js';
import { serviceText } from './test-kit.js';

/** k6 answers with `refused` of 500 requests turned away, evenly over the seconds. */
class FakeRunner implements Runner {
  calls: string[] = [];
  private loaded = false;
  constructor(private readonly refused: number, private readonly fail: { up?: boolean; k6?: boolean } = {}) {}
  async run(argv: string[]): Promise<RunResult> {
    this.calls.push(argv.join(' '));
    const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' });
    if (argv.includes('--entrypoint')) return ok(serviceText('quick-menu', this.loaded ? { count: 500 - this.refused, ok: 500 - this.refused, sum: 20, refused: this.refused } : {}));
    if (argv.includes('grafana/k6:0.49.0')) {
      if (this.fail.k6) return { code: 1, stdout: '', stderr: 'no space left' };
      this.loaded = true;
      const share = this.refused / 500;
      const mount = argv[argv.indexOf('-v') + 1]!;
      writeFileSync(join(mount.slice(0, mount.lastIndexOf(':')), 'summary.json'), JSON.stringify({ metrics: {
        http_reqs: { count: 500 }, http_req_failed: { value: share },
        'http_reqs{scenario:quick-menu}': { count: 500 }, 'http_req_failed{scenario:quick-menu}': { value: share },
        'http_req_duration{scenario:quick-menu}': { avg: 30 }, 'http_req_duration{scenario:quick-menu,expected_response:true}': { avg: 42 },
        ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [[`http_req_failed{sec:${i}}`, { passes: 1, fails: 49, value: share }], [`http_req_duration{sec:${i},expected_response:true}`, { avg: 42 }]]).flat()),
      } }));
    }
    if (argv.includes('down')) await new Promise((r) => setTimeout(r, 20)); // removing containers takes a moment
    if (this.fail.up && argv.includes('up')) return { code: 1, stdout: '', stderr: 'no such image' };
    return ok(argv.includes('ps') ? '[]' : '');
  }
}
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
function agent(refused = 0, fail = {}, levelIdleMs?: number) {
  const runRoot = mkdtempSync(join(tmpdir(), 'sds-level-'));
  roots.push(runRoot);
  const runner = new FakeRunner(refused, fail);
  const { app, runs } = buildServer({ runner, runRoot, levelIdleMs, statsSource: { list: async () => [], stats: async () => { throw new Error('unused'); } } as never });
  const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, payload });
  const status = async (id: string) => (await app.inject({ method: 'GET', url: `/api/status/${id}` })).json();
  return { app, runs, runner, post, status };
}
const build = LEVELS[0]!.solution;

describe('levels over HTTP', () => {
  it('lists the levels without giving away how they are solved', async () => {
    const res = await agent().app.inject({ method: 'GET', url: '/api/levels' });
    expect(res.json()).toHaveLength(LEVELS.length);
    expect(res.json()[0]).toMatchObject({ id: 0, title: 'First order' });
    expect(res.body).not.toMatch(/solution|wrong/);
  });

  it('checks a build without starting anything', async () => {
    const { post, runner } = agent();
    expect((await post('/api/levels/0/check', { build })).json()).toEqual({ ok: true });
    expect((await post('/api/levels/0/check', { build: { parts: [], cables: [] } })).json()).toMatchObject({ ok: false, errors: [{ message: 'Put a brick on the board' }] });
    expect((await post('/api/levels/99/check', { build })).statusCode).toBe(404);
    expect(runner.calls).toEqual([]);
  });

  it('starts, sends the traffic by itself and judges what was measured', async () => {
    const { post, runs, status, runner } = agent();
    const res = await post('/api/levels/0/run', { build });
    expect([res.statusCode, res.json()]).toEqual([202, { runId: 'lv_0', state: 'starting' }]);
    await runs.get('lv_0')!.levelTask;
    expect(await status('lv_0')).toMatchObject({ state: 'running', outcome: { result: 'passed', avgMs: 42, refused: 0 }, loadInFlight: false });
    expect(runner.calls.filter((c) => c.includes('/sds/load.js'))).toHaveLength(1);
  });

  it('fails a build that turns too many away', async () => {
    const { post, runs, status } = agent(100);
    await post('/api/levels/0/run', { build });
    await runs.get('lv_0')!.levelTask;
    expect((await status('lv_0')).outcome).toMatchObject({ result: 'failed', refused: 0.2, jam: { nodeId: 'quick-1', perSec: 50, refusedPerSec: 10 } });
  });

  it('starts nothing for a build the level does not allow', async () => {
    const { post, runner } = agent();
    expect((await post('/api/levels/0/run', { build: { parts: [{ id: 'desk-1', brick: 'desk' }], cables: [] } })).statusCode).toBe(400);
    expect((await post('/api/levels/0/run')).statusCode).toBe(400);
    expect(runner.calls).toEqual([]);
  });

  it('does not count a run whose traffic could not be sent, and says why', async () => {
    const { post, runs, status } = agent(0, { k6: true });
    await post('/api/levels/0/run', { build });
    await runs.get('lv_0')!.levelTask;
    expect((await status('lv_0')).outcome).toMatchObject({ result: 'unclear', problem: expect.stringContaining('no space left') });
  });

  it('has no outcome when the containers did not start', async () => {
    const { post, runs, status } = agent(0, { up: true });
    await post('/api/levels/0/run', { build });
    await runs.get('lv_0')!.levelTask;
    const s = await status('lv_0');
    expect(s).toMatchObject({ state: 'error', error: expect.stringContaining('no such image') });
    expect(s.outcome).toBeUndefined();
  });

  it('removes another level first, forgets the old outcome, and leaves free building alone', async () => {
    const { post, runs, status } = agent();
    await post('/api/run', { graph: { experimentId: 'mine', nodes: [{ id: 'a', type: 'service', label: 'A', config: { loadRate: 1 } }], edges: [] } });
    await post('/api/levels/0/run', { build });
    await runs.get('lv_0')!.levelTask;
    const first = runs.get('lv_0');
    await post('/api/levels/1/run', { build: LEVELS[1]!.solution });
    expect((await status('lv_0')).state).toBe('stopped');
    await runs.get('mine')!.task;
    expect((await status('mine')).state).toBe('running');
    await runs.get('lv_1')!.levelTask;
    await post('/api/levels/0/run', { build });
    expect(runs.get('lv_0')).not.toBe(first); // a new record, so an old verdict cannot show
    await runs.get('lv_0')!.levelTask;
  });

  it('runs one level at a time, also when two are asked for at once', async () => {
    const { post, runs } = agent();
    await post('/api/levels/0/run', { build });
    await Promise.all([post('/api/levels/1/run', { build: LEVELS[1]!.solution }), post('/api/levels/2/run', { build: LEVELS[2]!.solution })]);
    expect(runs.active().map((r) => r.id)).toHaveLength(1);
    await Promise.all(['lv_1', 'lv_2'].map((id) => runs.get(id)?.levelTask));
  });
  it('removes a level that nobody follows any more, but not one that is watched', async () => {
    const { post, runs, status } = agent(0, {}, 600);
    await post('/api/levels/0/run', { build });
    await runs.get('lv_0')!.levelTask;
    for (let i = 0; i < 16; i++) { expect((await status('lv_0')).state).toBe('running'); await new Promise((r) => setTimeout(r, 50)); }
    await vi.waitFor(() => expect(runs.get('lv_0')!.state).toBe('stopped'));
  });
});
