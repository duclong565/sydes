import { describe, it, expect } from 'vitest';
import { allBuilds, shape, verdict } from './author.js';
import { checkBuild } from './check.js';
import { LEVELS } from './levels.js';
import type { Build } from './types.js';

it('has the levels in order, each once', () => { expect(LEVELS.map((l) => l.id)).toEqual([...new Set(LEVELS.map((l) => l.id))].sort((a, b) => a - b)); });

describe.each(LEVELS.map((l) => [`${l.id} ${l.title}`, l] as const))('level %s', (_name, level) => {
  const ok = (b: Build) => { const r = checkBuild(level, b); if (!r.ok) throw new Error(r.errors[0]!.message); return b; };
  const right = [level.solution, ...(level.alsoRight ?? []).map((a) => a.build)];
  it('has a solution with room to spare, and wrong builds that clearly fail', () => {
    for (const b of right) expect(verdict(level, ok(b))).toBe('pass');
    for (const w of level.wrong) expect([w.name, verdict(level, ok(w.build))]).toEqual([w.name, 'fail']);
    if (level.start) ok(level.start);
  });
  it('is won only in the ways its author knows, and no build is too close to call', () => {
    const all = [...allBuilds(level)].map(([name, b]) => ({ name, is: verdict(level, b) }));
    expect(all.length).toBeGreaterThan(1);
    expect(all.filter((b) => b.is === 'close')).toEqual([]);
    expect(all.filter((b) => b.is === 'pass').map((b) => b.name).sort()).toEqual(right.map(shape).sort());
  });
});
