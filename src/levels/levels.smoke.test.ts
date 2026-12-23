import { afterAll, describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../agent/server.js';
import { RealRunner } from '../engine/runner.js';
import { LEVELS } from './levels.js';
import type { Build } from './types.js';

// Gated: needs RUN_DOCKER=1 and sds/microservice:4. LEVEL=3 runs one level, TIMES=10 repeats (3 by default).
const only = process.env.LEVEL;
const times = Number(process.env.TIMES ?? 3);

describe.skipIf(!process.env.RUN_DOCKER)('levels on real docker', () => {
  const agents: ReturnType<typeof buildServer>[] = [];
  afterAll(async () => { for (const { app, runs } of agents) for (const r of runs.active()) await app.inject({ method: 'POST', url: '/api/stop', payload: { runId: r.id } }); });

  // Levels run side by side, the builds of one level after each other: they share a run name.
  it.concurrent.each(LEVELS.filter((l) => only === undefined || String(l.id) === only).map((l) => [l.id, l] as const))('level %i: only the solution passes, every time', async (_id, level) => {
    const agent = buildServer({ levelIdleMs: 3_600_000, runner: new RealRunner(), runRoot: mkdtempSync(join(tmpdir(), 'sds-lv-')) });
    agents.push(agent);
    const play = async (name: string, build: Build, want: string) => {
      const got: string[] = [];
      for (let i = 0; i < times; i++) {
        const res = await agent.app.inject({ method: 'POST', url: `/api/levels/${level.id}/run`, payload: { build } });
        if (res.statusCode !== 202) throw new Error(res.body);
        const rec = agent.runs.get(res.json().runId)!;
        await rec.levelTask;
        const o = rec.outcome;
        got.push(o?.result ?? rec.error ?? 'nothing');
        console.log(`level ${level.id} ${name}: ${o?.result} ${o?.avgMs?.toFixed(0)} ms, ${((o?.refused ?? 0) * 100).toFixed(1)}% refused${o?.jam ? `, ${o.jam.nodeId} got ${o.jam.perSec.toFixed(0)}/s, turned away ${o.jam.refusedPerSec.toFixed(0)}/s, own ${o.jam.ownMs.toFixed(0)} ms` : ''}${o?.behind ? `, ${o.behind.nodeId} fell behind, ${o.behind.waiting} waiting` : ''}${o?.work ? `, ${o.work.map((w) => `${w.brick} ${w.done}/${w.of}`).join(' ')}` : ''}`);
      }
      expect([name, ...got]).toEqual([name, ...Array(times).fill(want)]);
    };
    await play('solution', level.solution, 'passed');
    for (const w of level.wrong) await play(w.name, w.build, 'failed');
  }, 1_800_000);
});
