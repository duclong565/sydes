import { describe, it, expect } from 'vitest';
import { Vector3 } from 'three';
import { MAX_CUBES, PILE, cubesPer, fitted, placeLabels, route, type LabelBox } from './rules.js';

const box = (x: number, z: number) => ({ x, z, w: 1.6, d: 1.6 });
describe('route', () => {
  it.each([['ahead', box(0, 0), box(6, 4)], ['level', box(0, 0), box(6, 0)], ['behind', box(8, 0), box(0, 4)]])(
    'runs from the plug of one part to the front of the next: %s', (_, a, b) => {
      const p = route(a, b);
      expect(p.at(0)).toEqual(new Vector3(a.x + 0.9, 0.16, a.z));
      expect(p.at(p.length).x).toBeCloseTo(b.x - 0.96);
      expect(p.at(p.length).z).toBeCloseTo(b.z);
    });
});

describe('cubesPer', () => {
  const pile = (inside: Record<string, number>, rate: Record<string, number> = {}) => {
    const per = cubesPer({ inside, rate });
    return { per, cubes: Object.values(inside).reduce((s, v) => s + Math.min(PILE, Math.ceil(v / per)), 0) };
  };
  it('shows a quiet system one by one', () => expect(pile({ a: 4 }, { x: 20 }).per).toBe(1));
  it('groups them as traffic grows', () => {
    expect(pile({ b: 96 }, { x: 200, y: 200 }).per).toBe(5);
    expect(pile({}, { x: 5000 }).per).toBeGreaterThan(20);
  });
  it.each([1, 10, 1000, 100_000, 1e7])('never needs more than the limit, %d inside each of 20 parts', (n) => {
    const inside = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`n${i}`, n]));
    const rate = Object.fromEntries(Array.from({ length: 19 }, (_, i) => [`c${i}`, n]));
    expect(pile(inside, rate).cubes).toBeLessThanOrEqual(MAX_CUBES);
  });
  it('does not regroup for small changes', () => {
    expect(cubesPer({ inside: {}, rate: { x: 200 } }, 5)).toBe(5);
    expect(cubesPer({ inside: {}, rate: { x: 100 } }, 5)).toBe(5);
    expect(cubesPer({ inside: {}, rate: { x: 5 } }, 5)).toBe(1);
  });
});

describe('placeLabels', () => {
  const at = (x: number, y: number, over: Partial<LabelBox> = {}): LabelBox => ({ x, y, name: 80, note: 120, keep: false, ...over });
  const rect = (l: LabelBox, r: { y: number; small: boolean }) => {
    const [w, h] = r.small ? [l.name, 20] : [Math.max(l.name, l.note), 40];
    return { left: l.x - w / 2, right: l.x + w / 2, top: r.y, bottom: r.y + h };
  };
  const clash = (ls: LabelBox[]) => {
    const rs = placeLabels(ls, false).map((r, i) => rect(ls[i]!, r));
    return rs.some((a, i) => rs.some((b, j) => i < j && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom));
  };
  it('leaves labels that do not touch alone', () => {
    expect(placeLabels([at(100, 100), at(400, 100)], false)).toEqual([{ y: 60, small: false }, { y: 60, small: false }]);
  });
  it('drops the numbers before it moves a name, and keeps those of the selected part', () => {
    expect(placeLabels([at(100, 100, { keep: true }), at(205, 100)], false).map((l) => [l.small, l.y])).toEqual([[false, 60], [true, 80]]);
  });
  it('never lets two names overlap, however crowded', () => {
    for (const n of [2, 5, 20]) expect(clash(Array.from({ length: n }, (_, i) => at(100 + i * 7, 200 + (i % 3) * 9, { keep: i === 1 })))).toBe(false);
  });
  it('shows names only from far away', () => expect(placeLabels([at(100, 100)], true)[0]!.small).toBe(true));
});

describe('fitted', () => {
  it('shows the whole board inside the view, with room for the tools', () => {
    const small = fitted({ w: 16, h: 8 }, { w: 800, h: 500 });
    const large = fitted({ w: 40, h: 24 }, { w: 800, h: 500 });
    expect(large.zoom).toBeLessThan(small.zoom);
    expect(small.zoom).toBeLessThanOrEqual(2);
  });
});
