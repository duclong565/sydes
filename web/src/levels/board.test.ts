import { describe, it, expect } from 'vitest';
import type { Level } from '../api.js';
import { GEN, cut, without } from '../design.js';
import { buildOf, graphOf, left, put, reopen, spent, startBoard, wire } from './board.js';

const level: Level = {
  id: 2, chapter: 'C', title: 'T', story: 'S', traffic: { rate: 240, durationSec: 10 }, goalMs: 80, budget: 7, hints: [],
  bricks: [{ key: 'lb', type: 'lb', name: 'Balancer', cost: 1, count: 1 }, { key: 'desk', type: 'service', name: 'Desk', latencyMs: 40, concurrency: 4, cost: 2, count: 2 }],
};
const [lb, desk] = level.bricks as [Level['bricks'][0], Level['bricks'][0]];
const add = () => put(level, put(level, put(level, startBoard(level), lb), desk), desk);

describe('a level board', () => {
  it('gives bricks out until they are used up, and takes them back', () => {
    const d = add();
    expect(d.nodes.map((n) => n.label)).toEqual(['Balancer', 'Desk 1', 'Desk 2']);
    expect([left(d, desk), spent(level, d)]).toEqual([0, 5]);
    expect(put(level, d, desk)).toBe(d);
    expect(put(level, without(d, 'desk-1'), desk).nodes.at(-1)!.id).toBe('desk-1');
  });
  it('puts parts that share work in one column, not behind each other', () => {
    const three = { ...level, bricks: [lb, { ...desk, count: 3 }] };
    const d = put(three, put(three, put(three, put(three, startBoard(three), lb), three.bricks[1]!), three.bricks[1]!), three.bricks[1]!);
    const at = ['desk-1', 'desk-2', 'desk-3'].map((id) => d.places[id]!);
    expect(new Set(at.map((p) => p.x)).size).toBe(1);
    expect(at.map((p) => p.z).sort()).toEqual([0, 4, 8]);
  });
  it('makes the board longer for a long chain, instead of going back behind the traffic', () => {
    const chain = { ...level, bricks: [{ ...desk, count: 1 }, { ...desk, key: 'b', count: 1 }, { ...desk, key: 'c', count: 1 }, { ...desk, key: 'e', count: 1 }] };
    const d = chain.bricks.reduce((x, b) => put(chain, x, b), startBoard(chain));
    const xs = ['desk-1', 'b-1', 'c-1', 'e-1'].map((id) => d.places[id]!.x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(new Set(Object.values(d.places).map((p) => p.z)).size).toBe(1);
  });
  it('sends only bricks and cables, in an order that does not depend on how it was built', () => {
    const one = wire(level, wire(level, wire(level, add(), GEN, 'lb-1'), 'lb-1', 'desk-1'), 'lb-1', 'desk-2');
    const two = wire(level, wire(level, wire(level, add(), 'lb-1', 'desk-2'), 'lb-1', 'desk-1'), GEN, 'lb-1');
    expect(buildOf(one)).toEqual(buildOf(two));
    expect(buildOf(one)).toEqual({
      parts: [{ id: 'desk-1', brick: 'desk' }, { id: 'desk-2', brick: 'desk' }, { id: 'lb-1', brick: 'lb' }],
      cables: [{ from: GEN, to: 'lb-1' }, { from: 'lb-1', to: 'desk-1' }, { from: 'lb-1', to: 'desk-2' }],
    });
    expect(buildOf(cut(one, `${GEN} lb-1`)).cables).toHaveLength(2);
    expect(graphOf(level, one)).toMatchObject({ experimentId: 'lv_2', nodes: [{ config: { loadRate: 240 } }, { config: { latencyMs: 40, concurrency: 4 } }, {}] });
  });
  it('opens a kept board with the settings of today', () => {
    const kept = wire(level, add(), GEN, 'desk-1');
    kept.nodes[1]!.config = { latencyMs: 1, concurrency: 999, loadRate: 1 };
    expect(reopen(level, kept).nodes[1]).toEqual({ id: 'desk-1', type: 'service', label: 'Desk 1', config: { latencyMs: 40, concurrency: 4, loadRate: 240 } });
    expect(reopen({ ...level, bricks: [lb] }, kept).nodes).toEqual([]);
    expect(reopen({ ...level, bricks: [lb, { ...desk, count: 1 }] }, kept).nodes).toEqual([]);
  });
  it('can start with bricks on it', () => {
    const d = startBoard({ ...level, start: { parts: [{ id: 'desk-1', brick: 'desk' }], cables: [{ from: GEN, to: 'desk-1' }] } });
    expect(buildOf(d)).toEqual({ parts: [{ id: 'desk-1', brick: 'desk' }], cables: [{ from: GEN, to: 'desk-1' }] });
  });
});
