import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from './server.js';
import { RealRunner } from '../engine/runner.js';
import type { Graph } from '../compiler/types.js';
import type { LoadResult } from './types.js';

// Gated: needs RUN_DOCKER=1 and the sds/microservice:3 + sds/worker:2 images built.
describe.skipIf(!process.env.RUN_DOCKER)('publish latency smoke (real docker)', () => {
  it('publishing to Kafka does not add a batching delay', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'sds-latency-'));
    const graph: Graph = { ...(JSON.parse(readFileSync('examples/saga-db.json', 'utf8')) as Graph), experimentId: 'smoke-latency' };
    const { app, runs } = buildServer({ runner: new RealRunner(), runRoot });
    try {
      await app.inject({ method: 'POST', url: '/api/run', payload: { graph } });
      const rec = runs.get('smoke-latency')!;
      await rec.task;
      expect(rec.state, rec.error).toBe('running');
      const res = await app.inject({ method: 'POST', url: '/api/load/smoke-latency', payload: { durationSec: 5, targets: [{ nodeId: 'o', rate: 20 }] } });
      const load = res.json() as LoadResult;
      expect(load.perTarget[0]!.errorRate).toBe(0);
      expect(load.perTarget[0]!.latencyAvgMs).toBeGreaterThan(0);
      expect(load.perTarget[0]!.latencyAvgMs).toBeLessThan(50);
    } finally {
      await app.inject({ method: 'POST', url: '/api/stop', payload: { runId: 'smoke-latency' } });
      rmSync(runRoot, { recursive: true, force: true });
    }
  }, 180_000);
});
