import { describe, it, expect } from 'vitest';
import { hasDrifted } from './drift.js';
import type { Graph, NodeConfig } from './design.js';

const graph = (): Graph => ({
  experimentId: 'saga',
  nodes: [
    { id: 'o', type: 'service', label: 'Order', config: { latencyMs: 20, errorRate: 0 } },
    { id: 'k', type: 'kafka', label: 'Events', config: { partitions: 1 } },
    { id: 'p', type: 'worker', label: 'Payment' },
  ],
  edges: [{ source: 'o', target: 'k' }, { source: 'p', target: 'k' }],
});
const edit = (change: (g: Graph) => void) => { const g = graph(); change(g); return g; };
const config = (i: number, c: NodeConfig | undefined) => edit((g) => { g.nodes[i]!.config = c; });

describe('hasDrifted', () => {
  it.each<[string, Graph]>([
    ['nothing', graph()],
    ['order of nodes and edges', edit((g) => { g.nodes.reverse(); g.edges.reverse(); })],
    ['load settings', config(0, { latencyMs: 20, loadRate: 50, loadBodyKb: 4 })],
    ['a default left out', config(1, undefined)],
    ['a default spelled out', config(2, { latencyMs: 0, errorRate: 0, msPerKb: 0 })],
    ['a setting cleared to undefined', config(0, { latencyMs: 20, errorRate: undefined, loadRate: undefined })],
  ])('ignores %s', (_, drawing) => expect(hasDrifted(graph(), drawing)).toBe(false));

  it.each<[string, Graph]>([
    ['latency', config(0, { latencyMs: 500 })],
    ['partitions', config(1, { partitions: 2 })],
    ['a name', edit((g) => { g.nodes[0]!.label = 'Orders'; })],
    ['the experiment name', edit((g) => { g.experimentId = 'other'; })],
    ['an added node', edit((g) => { g.nodes.push({ id: 'd', type: 'db', label: 'DB' }); })],
    ['a removed edge', edit((g) => { g.edges.pop(); })],
    ['a reversed edge', edit((g) => { g.edges[0] = { source: 'k', target: 'o' }; })],
  ])('notices %s', (_, drawing) => expect(hasDrifted(graph(), drawing)).toBe(true));
});
