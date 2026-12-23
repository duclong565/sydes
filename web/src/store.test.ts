import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { GEN, cables, emptyDesign, fromGraph, type Graph } from './design.js';
import { useDesign } from './store.js';

const s = () => useDesign.getState();
const pair: Graph = {
  experimentId: 'pair',
  nodes: [{ id: 'a', type: 'service', label: 'A', config: { loadRate: 100 } }, { id: 'b', type: 'service', label: 'B' }],
  edges: [{ source: 'a', target: 'b' }],
};
beforeEach(() => { localStorage.clear(); useDesign.setState({ design: emptyDesign(), selected: null, past: [], future: [] }); });
afterEach(() => { vi.useRealTimers(); });

describe('parts', () => {
  it('adds a part with settings of its own, an unused id and an unused name', () => {
    s().open(fromGraph({ experimentId: 'x', nodes: [{ id: 'n3', type: 'service', label: 'Service 1' }], edges: [] }));
    s().add('service');
    s().add('kafka');
    expect(s().design.nodes.slice(1)).toEqual([
      { id: expect.any(String), type: 'service', label: 'Service 2', config: { latencyMs: 20, errorRate: 0 } },
      { id: expect.any(String), type: 'kafka', label: 'Kafka 1', config: { partitions: 1 } },
    ]);
    expect(new Set(s().design.nodes.map((n) => n.id)).size).toBe(3);
    expect(s().selected).toBe(s().design.nodes[2]!.id);
  });
  it('never gives a new part the id of a removed one, whose live numbers may still arrive', () => {
    s().add('service');
    const old = s().design.nodes[0]!.id;
    s().remove(old);
    s().add('service');
    expect(s().design.nodes[0]!.id).not.toBe(old);
  });
  it('makes the board larger when there is no room', () => {
    useDesign.setState({ design: { ...emptyDesign(), board: { w: 8, h: 6 } } });
    for (let i = 0; i < 8; i++) s().add('service');
    expect(s().design.nodes).toHaveLength(8);
    expect(s().design.board.w).toBeGreaterThan(8);
  });
  it('removes a part with its cables, but never the generator', () => {
    s().open(fromGraph(pair));
    s().remove('b');
    expect(s().design.edges).toEqual([]);
    expect(s().design.places.b).toBeUndefined();
    s().remove(GEN);
    expect(s().design.places[GEN]).toBeDefined();
  });
  it('refuses to shrink the board over a part', () => {
    s().open(fromGraph(pair));
    const { places } = s().design;
    s().resize(1, 1);
    expect(s().design.board.w).toBeGreaterThan(places.b!.x);
  });
});

describe('undo', () => {
  it('covers parts, cables, settings and the board, and redo brings them back', () => {
    s().open(fromGraph(pair));
    const steps = [
      () => s().config('b', { latencyMs: 480 }), () => s().cut(cables(s().design)[1]!.id), () => s().resize(30, 14),
      () => s().move('b', 12, 2), () => s().remove('b'),
    ];
    const seen = [s().design];
    for (const step of steps) { step(); seen.push(s().design); }
    for (const d of seen.slice(0, -1).reverse()) { s().undo(); expect(s().design).toEqual(d); }
    for (const d of seen.slice(1)) { s().redo(); expect(s().design).toEqual(d); }
  });
  it('takes one drag of a slider back in one step, and a later one separately', () => {
    vi.useFakeTimers();
    s().open(fromGraph(pair));
    for (const ms of [10, 20, 30]) s().config('b', { latencyMs: ms });
    vi.advanceTimersByTime(1500);
    s().config('b', { latencyMs: 40 });
    s().undo();
    expect(s().design.nodes[1]!.config?.latencyMs).toBe(30);
    s().undo();
    expect(s().design.nodes[1]!.config?.latencyMs).toBeUndefined();
  });
  it('brings back the drawing an example replaced', () => {
    s().add('db');
    const before = s().design;
    s().open(fromGraph(pair));
    s().undo();
    expect(s().design).toEqual(before);
  });
  it('drops a selection that no longer exists', () => {
    s().add('db');
    s().undo();
    expect(s().selected).toBeNull();
  });
  it('discarding changes keeps the traffic, the places and the display name', () => {
    s().open({ ...fromGraph(pair), name: 'My Pair' });
    const running = { ...pair, experimentId: 'my-pair' };
    s().config('a', { loadRate: 700 });
    s().move('a', 9, 0);
    s().config('b', { latencyMs: 480 });
    s().restore(running);
    expect(s().design.nodes[1]!.config?.latencyMs).toBeUndefined();
    expect(s().design.nodes[0]!.config?.loadRate).toBe(700);
    expect(s().design.places.a).toEqual({ x: 9, z: 0 });
    expect(s().design.name).toBe('My Pair');
  });
});

describe('saving', () => {
  const KEY = 'sydes-graph';
  it('stores version 2 with the drawing only', () => {
    s().add('db');
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ version: 2, state: { design: JSON.parse(JSON.stringify(s().design)) } });
  });
  it('opens a version 1 drawing', async () => {
    localStorage.setItem(KEY, JSON.stringify({ version: 1, state: { experimentId: 'mine', nodes: [{ id: 'n1', data: { type: 'db', label: 'Orders' } }], edges: [] } }));
    await useDesign.persist.rehydrate();
    expect(s().design).toMatchObject({ name: 'mine', nodes: [{ id: 'n1', type: 'db', label: 'Orders' }] });
  });
  it.each(['{"version":2,"state":{"design":{"nodes":null}}}', '{broken'])('starts empty and says so when it cannot be read: %s', async (raw) => {
    localStorage.setItem(KEY, raw);
    await useDesign.persist.rehydrate();
    expect(s().design.nodes).toEqual([]);
    expect(s().unreadable).toBe(true);
  });
});
