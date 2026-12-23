import { describe, it, expect } from 'vitest';
import { checkBuild } from './check.js';
import { LEVELS } from './levels.js';
import { TRAFFIC, type Build, type Level } from './types.js';

/** Arithmetic for authors, never shown to players: how full the fullest part gets, and the time without any line. */
function expected(level: Level, b: Build): { use: number; ms: number } {
  const brick = (id: string) => level.bricks.find((k) => id.startsWith(`${k.key}-`))!;
  const next = (id: string) => b.cables.filter((c) => c.from === id).map((c) => c.to);
  const hold = (id: string): number => (brick(id).type === 'lb' ? Math.max(...next(id).map(hold)) : brick(id).latencyMs! + (next(id)[0] ? hold(next(id)[0]!) : 0));
  const got = new Map<string, number>();
  const send = (id: string, rate: number) => {
    got.set(id, (got.get(id) ?? 0) + rate);
    const to = next(id);
    to.forEach((t) => send(t, brick(id).type === 'lb' ? rate / to.length : rate));
  };
  const entry = next(TRAFFIC)[0]!;
  send(entry, level.traffic.rate);
  const use = Math.max(...b.parts.filter((p) => brick(p.id).type === 'service').map((p) => (got.get(p.id)! * hold(p.id)) / 1000 / brick(p.id).concurrency!));
  return { use, ms: hold(entry) };
}
const verdict = (level: Level, b: Build): 'pass' | 'fail' | 'close' => {
  const { use, ms } = expected(level, b);
  if (use >= 1.2 || ms >= level.goalMs * 1.25) return 'fail';
  return use <= 0.85 && ms * 1.25 <= level.goalMs ? 'pass' : 'close';
};

/** Every build the agent would accept; builds that differ only in which copy stands where count once. */
function allBuilds(level: Level): Map<string, Build> {
  const found = new Map<string, Build>();
  const pick = (i: number, parts: Build['parts']): void => {
    const cost = parts.reduce((s, p) => s + (level.bricks.find((b) => b.key === p.brick)!.cost ?? 0), 0);
    if (parts.length > (level.maxParts ?? 99) || cost > (level.budget ?? 99)) return;
    const brick = level.bricks[i];
    if (!brick) { if (parts.length) wire(parts); return; }
    for (let n = 0; n <= brick.count; n++) pick(i + 1, [...parts, ...Array.from({ length: n }, (_, k) => ({ id: `${brick.key}-${k + 1}`, brick: brick.key }))]);
  };
  const wire = (parts: Build['parts']): void => {
    const services = parts.filter((p) => p.brick !== 'lb').map((p) => p.id);
    const cabled = (i: number, cables: Build['cables']): void => {
      const p = parts[i];
      if (!p) {
        for (const { id } of parts) {
          const b = { parts, cables: [{ from: TRAFFIC, to: id }, ...cables] };
          if (parts.every((o) => b.cables.some((c) => c.to === o.id)) && checkBuild(level, b).ok) found.set(shape(b, id), b);
        }
        return;
      }
      const sets = p.brick === 'lb'
        ? Array.from({ length: 2 ** services.length }, (_, m) => services.filter((_s, k) => m & (1 << k))).filter((s) => s.length > 1)
        : [[], ...services.filter((s) => s !== p.id).map((s) => [s])];
      for (const to of sets) cabled(i + 1, [...cables, ...to.map((t) => ({ from: p.id, to: t }))]);
    };
    cabled(0, []);
  };
  // Shared parts keep a name of their own, so "two share one" differs from "two have one each".
  const shape = (b: Build, entry: string): string => {
    const seen = new Map<string, number>();
    const walk = (id: string): string => {
      const again = seen.get(id);
      if (again !== undefined) return `#${again}`;
      seen.set(id, seen.size);
      return `${id.replace(/-\d+$/, '')}(${b.cables.filter((c) => c.from === id).map((c) => c.to).sort().map(walk).join()})`;
    };
    return walk(entry);
  };
  pick(0, []);
  return found;
}

describe.each(LEVELS.map((l) => [`${l.id} ${l.title}`, l] as const))('level %s', (_name, level) => {
  const ok = (b: Build) => { const r = checkBuild(level, b); if (!r.ok) throw new Error(r.errors[0]!.message); return b; };
  it('has a solution with room to spare, and wrong builds that clearly fail', () => {
    expect(verdict(level, ok(level.solution))).toBe('pass');
    for (const w of level.wrong) expect([w.name, verdict(level, ok(w.build))]).toEqual([w.name, 'fail']);
    if (level.start) ok(level.start);
  });
  it('is won in one way only, and no build is too close to call', () => {
    const all = [...allBuilds(level)].map(([shape, b]) => ({ shape, is: verdict(level, b) }));
    expect(all.length).toBeGreaterThan(1);
    expect(all.filter((b) => b.is === 'close')).toEqual([]);
    expect(all.filter((b) => b.is === 'pass').length).toBe(1);
  });
});
