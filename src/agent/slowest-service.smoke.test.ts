import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from './server.js';
import { RealRunner } from '../engine/runner.js';
import type { Graph } from '../compiler/types.js';
import type { LoadResult } from './types.js';

// Gated: needs RUN_DOCKER=1 and the sds/microservice:3 image built.
describe.skipIf(!process.env.RUN_DOCKER)('slowest service smoke (real docker)', () => {
  it('blames the slow service, not the one waiting for it', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'sds-slowest-'));
    const graph: Graph = { ...(JSON.parse(readFileSync('examples/service-pair.json', 'utf8')) as Graph), experimentId: 'smoke-slowest' };
    graph.nodes.find((n) => n.id === 'b')!.config = { latencyMs: 1000 };
    const { app, runs } = buildServer({ runner: new RealRunner(), runRoot });
    try {
      await app.inject({ method: 'POST', url: '/api/run', payload: { graph } });
      const rec = runs.get('smoke-slowest')!;
      await rec.task;
      expect(rec.state, rec.error).toBe('running');
      const res = await app.inject({ method: 'POST', url: '/api/load/smoke-slowest', payload: { durationSec: 5, targets: [{ nodeId: 'a', rate: 50 }] } });
      const load = res.json() as LoadResult;
      expect(load.perNode.map((t) => t.nodeId)).toEqual(['b', 'a']);
      expect(load.perNode[0]!.ownMs).toBeGreaterThan(900);
      expect(load.perNode[1]!.avgMs).toBeGreaterThan(900);
      expect(load.perNode[1]!.ownMs).toBeLessThan(100);
      expect(load.perTarget[0]!.saturated).toBe(false);
    } finally {
      await app.inject({ method: 'POST', url: '/api/stop', payload: { runId: 'smoke-slowest' } });
      rmSync(runRoot, { recursive: true, force: true });
    }
  }, 180_000);
});
