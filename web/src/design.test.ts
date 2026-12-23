import { describe, it, expect } from 'vitest';
import {
  GEN, SIZE, cables, canConnect, connect, cut, emptyDesign, fits, freeSpot, fromGraph, layout, readSaved, targets, toGraph,
  type Design, type Graph, type GraphNode,
} from './design.js';

const saga: Graph = {
  experimentId: 'saga-db',
  nodes: [
    { id: 'p', type: 'worker', label: 'Payment' },
    { id: 'd', type: 'db', label: 'Orders' },
    { id: 'o', type: 'service', label: 'Order', config: { loadRate: 100 } },
    { id: 'k', type: 'kafka', label: 'Events' },
  ],
  edges: [{ source: 'o', target: 'k' }, { source: 'p', target: 'k' }, { source: 'p', target: 'd' }],
};
const node = (id: string, type: GraphNode['type'] = 'service', config?: GraphNode['config']): GraphNode => ({ id, type, label: id, ...(config ? { config } : {}) });
const design = (nodes: GraphNode[], edges: Graph['edges'] = []): Design => fromGraph({ experimentId: 'x', nodes, edges });
const overlaps = (d: Design) => [GEN, ...d.nodes.map((n) => n.id)].filter((id) => !fits(d, id, d.places[id]!.x, d.places[id]!.z));

describe('layout', () => {
  it('puts each step of the data flow in its own column, left to right', () => {
    const { places } = layout(saga.nodes, saga.edges);
    const x = [GEN, 'o', 'k', 'p', 'd'].map((id) => places[id]!.x);
    expect(x).toEqual([...x].sort((a, b) => a - b));
    expect(new Set(x).size).toBe(5);
  });
  it('stacks parts that share a step, at least one square apart', () => {
    const d = design([node('l', 'lb'), node('a'), node('b')], [{ source: 'l', target: 'a' }, { source: 'l', target: 'b' }]);
    expect(d.places.a!.x).toBe(d.places.b!.x);
    expect(Math.abs(d.places.a!.z - d.places.b!.z)).toBeGreaterThanOrEqual(SIZE.service.d + 1);
  });
  it('fits every example, and a large design with a loop in it', () => {
    const examples = Object.values(import.meta.glob<Graph>('../../examples/*.json', { eager: true, import: 'default' }));
    expect(examples.length).toBeGreaterThan(3);
    for (const g of examples) expect(overlaps(fromGraph(g))).toEqual([]);
    const many = Array.from({ length: 24 }, (_, i) => node(`n${i}`));
    const loop = many.map((n, i) => ({ source: n.id, target: many[(i + 1) % 24]!.id }));
    expect(overlaps(design(many, loop))).toEqual([]);
    expect(overlaps(design(many))).toEqual([]);
  });
});

describe('cables', () => {
  it('follow the data, so Kafka feeds the worker although the graph says the opposite', () => {
    expect(cables(fromGraph(saga)).map((c) => [c.from, c.to, c.kind])).toEqual([
      [GEN, 'o', 'request'], ['o', 'k', 'event'], ['k', 'p', 'event'], ['p', 'd', 'write'],
    ]);
  });
  it('connect stores Kafka → worker the way the compiler wants it, and cut removes it', () => {
    const d = connect(design([node('k', 'kafka'), node('w', 'worker')]), 'k', 'w');
    expect(d.edges).toEqual([{ source: 'w', target: 'k' }]);
    expect(cut(d, cables(d)[0]!.id).edges).toEqual([]);
  });
  it('from the generator is the load rate of the part it feeds', () => {
    const d = connect(design([node('a', 'service', { latencyMs: 5 })]), GEN, 'a');
    expect(d.nodes[0]!.config).toEqual({ latencyMs: 5, loadRate: 100 });
    const full = { ...d, nodes: [node('a', 'service', { latencyMs: 5, loadRate: 100, loadBodyKb: 4 })] };
    expect(cut(full, cables(full)[0]!.id).nodes[0]!.config).toEqual({ latencyMs: 5 });
  });
  it('service → database opens from old designs, marked as doing nothing, but cannot be drawn', () => {
    const d = design([node('a'), node('d', 'db')], [{ source: 'a', target: 'd' }]);
    expect(cables(d)[0]).toMatchObject({ from: 'a', to: 'd', dead: true });
    expect(canConnect(design([node('a'), node('d', 'db')]), 'a', 'd')).toMatch(/worker/);
  });
});

describe('canConnect', () => {
  const d = design([node('a'), node('b'), node('c'), node('k', 'kafka'), node('w', 'worker'), node('l', 'lb'), node('d', 'db')],
    [{ source: 'a', target: 'b' }, { source: 'a', target: 'k' }, { source: 'w', target: 'k' }, { source: 'w', target: 'd' }]);
  it.each([[GEN, 'a'], [GEN, 'l'], ['l', 'a'], ['b', 'c'], ['b', 'k']])('%s → %s is allowed', (a, b) => expect(canConnect(d, a, b)).toBe(true));
  it.each([['a', 'a'], [GEN, 'k'], ['k', 'd'], ['d', 'a'], ['a', GEN], ['l', 'k'], ['a', 'b'], ['w', 'a']])(
    '%s → %s is refused with a sentence', (a, b) => expect(canConnect(d, a, b)).toMatch(/^[A-Z].*\.$/));
});

describe('graph', () => {
  it('sends a Docker-safe name and nothing the agent does not know', () => {
    const d = { ...fromGraph(saga), name: 'My Shop!' };
    expect(toGraph(d)).toEqual({ ...saga, experimentId: 'my-shop' });
  });
  it('loads only parts with a whole rate of 1 or more', () => {
    expect(targets([node('a', 'service', { loadRate: 50, loadBodyKb: 64 }), node('b', 'lb', { loadRate: 5 }), node('c', 'service', { loadRate: 2.5 }), node('d')]))
      .toEqual([{ nodeId: 'a', rate: 50, bodyKb: 64 }, { nodeId: 'b', rate: 5 }]);
  });
});

describe('free spot', () => {
  it('continues the line to the right, so a cable can run straight', () => {
    let d = emptyDesign();
    const g = d.places[GEN]!;
    const one = freeSpot(d, 'service')!;
    expect(one).toEqual({ x: g.x + SIZE.gen.w + 2, z: g.z });
    d = { ...d, nodes: [node('a', 'service')], places: { ...d.places, a: one } };
    expect(freeSpot(d, 'kafka')).toEqual({ x: one.x + SIZE.service.w + 2, z: g.z });
  });
  it('leaves a square around every part, and gives up on a full board', () => {
    let d = emptyDesign();
    for (let i = 0; i < 6; i++) {
      const at = freeSpot(d, 'kafka')!;
      d = { ...d, nodes: [...d.nodes, node(`k${i}`, 'kafka')], places: { ...d.places, [`k${i}`]: at } };
    }
    for (const a of d.nodes) for (const b of d.nodes) if (a !== b) {
      const p = d.places[a.id]!, q = d.places[b.id]!;
      expect(Math.abs(p.x - q.x) >= SIZE.kafka.w + 1 || Math.abs(p.z - q.z) >= SIZE.kafka.d + 1).toBe(true);
    }
    expect(freeSpot({ ...d, board: { w: 4, h: 4 } }, 'kafka')).toBeNull();
  });
});

describe('saved data', () => {
  const v1 = { version: 1, state: { experimentId: 'mine', nodes: [{ id: 'n1', type: 'sds', position: { x: 60, y: 120 }, data: { type: 'service', label: 'Shop', config: { loadRate: 5000 } } }], edges: [] } };
  it('keeps parts, cables and settings of version 1 and places them again', () => {
    const d = readSaved(v1)!;
    expect(d).toMatchObject({ name: 'mine', goal: 100, nodes: [{ id: 'n1', type: 'service', label: 'Shop', config: { loadRate: 5000 } }] });
    expect(overlaps(d)).toEqual([]);
  });
  it('reads back version 2 as it was', () => {
    const d = { ...fromGraph(saga), goal: 40, board: { w: 30, h: 12 } };
    expect(readSaved(JSON.parse(JSON.stringify({ version: 2, state: { design: d } })))).toEqual(d);
  });
  it.each([
    null, 'x', { version: 1, state: { nodes: null } }, { version: 2, state: {} }, { version: 2, state: { design: { nodes: [null], edges: [] } } },
    { version: 1, state: { experimentId: 'x', nodes: [{ id: 'a', data: { type: 'redis', label: 'A' } }], edges: [] } },
  ])('refuses damaged data: %j', (raw) => expect(readSaved(raw)).toBeNull());
  it('drops a cable to a part that is not there, and keeps the rest', () => {
    const d = fromGraph(saga);
    expect(readSaved({ version: 2, state: { design: { ...d, edges: [...d.edges, { source: 'o', target: 'gone' }] } } })).toEqual(d);
  });
  it('repairs missing or impossible places instead of losing the drawing', () => {
    const d = fromGraph(saga);
    const bad = readSaved({ version: 2, state: { design: { ...d, places: { o: { x: 'a', z: 1 } }, board: { w: 2, h: 1e9 }, goal: -3 } } })!;
    expect(bad.nodes).toHaveLength(4);
    expect(overlaps(bad)).toEqual([]);
    expect(bad.goal).toBe(100);
  });
});
