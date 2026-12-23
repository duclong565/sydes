import { readFileSync, readdirSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { compile } from './index.js';
import type { Graph, GraphNode } from './types.js';

const node = (id: string, type: GraphNode['type'], label = id.toUpperCase(), config?: GraphNode['config']): GraphNode => ({ id, type, label, ...(config ? { config } : {}) });
const graph = (nodes: GraphNode[], links: string[], experimentId = 'e'): Graph => ({
  experimentId, nodes, edges: links.map((l) => { const [source, target] = l.split('>'); return { source: source!, target: target! }; }),
});
const errorsOf = (g: Graph) => { const r = compile(g); return r.ok ? [] : r.errors; };
const pair = (config?: GraphNode['config']) => graph([node('a', 'service', 'A', config), node('b', 'service')], ['a>b']);

describe('compile refuses designs that cannot work', () => {
  it('a loop of services', () => {
    const loop = graph([node('a', 'service'), node('b', 'service'), node('c', 'service')], ['a>b', 'b>c', 'c>a']);
    expect(errorsOf(loop).map((e) => e.message)).toEqual([expect.stringMatching(/loop/i)]);
    expect(errorsOf(graph(loop.nodes, ['a>b', 'b>c']))).toEqual([]);
  });

  it('a service that calls into a loop is not the one named', () => {
    const g = graph([node('x', 'service'), node('a', 'service'), node('b', 'service')], ['x>a', 'a>b', 'b>a']);
    expect(errorsOf(g)).toHaveLength(1);
    expect(['a', 'b']).toContain(errorsOf(g)[0]!.nodeId);
  });

  it('a name with nothing Docker can use', () => {
    const named = (label: string) => graph([node('a', 'service', label), node('b', 'service')], ['a>b']);
    expect(errorsOf(named('订单'))[0]).toMatchObject({ nodeId: 'a', message: expect.stringMatching(/letter a–z or a number/) });
    expect(errorsOf(named('Đơn 1'))).toEqual([]);
  });

  it('a design name Docker does not accept', () => {
    for (const bad of ['My Shop', '', '-x', 'a/b']) expect(errorsOf({ ...pair(), experimentId: bad })).toHaveLength(1);
    expect(errorsOf({ ...pair(), experimentId: 'my-shop_2' })).toEqual([]);
  });

  it('settings the containers would die on', () => {
    for (const bad of [{ latencyMs: -1 }, { latencyMs: 2.5 }, { errorRate: 5 }, { errorRate: -0.1 }]) {
      expect(errorsOf(pair(bad))).toHaveLength(1);
      const saga = graph([node('s', 'service'), node('k', 'kafka'), node('w', 'worker', 'W', bad)], ['s>k', 'w>k']);
      expect(errorsOf(saga).map((e) => e.nodeId)).toEqual(['w']);
    }
    expect(errorsOf(pair({ latencyMs: 20, errorRate: 1 }))).toEqual([]);
  });

  it('cables that would silently do nothing', () => {
    const two = [node('s', 'service'), node('b', 'service'), node('c', 'service')];
    expect(errorsOf(graph(two, ['s>b', 's>c']))[0]).toMatchObject({ nodeId: 's', message: expect.stringMatching(/one service/) });
    const kafkas = [node('s', 'service'), node('t', 'service'), node('k', 'kafka'), node('j', 'kafka'), node('w', 'worker'), node('v', 'worker')];
    expect(errorsOf(graph(kafkas, ['s>k', 's>j', 'w>k', 'v>j', 't>k'])).map((e) => e.nodeId)).toEqual(['s']);
    expect(errorsOf(graph(kafkas, ['s>k', 't>j', 'w>k', 'w>j', 'v>j'])).map((e) => e.nodeId)).toEqual(['w']);
    expect(errorsOf(graph(kafkas, ['s>k', 's>t', 't>j', 'w>k', 'v>j']))).toEqual([]);
  });

  it('more than one load balancer, in words', () => {
    const g = graph([node('l', 'lb'), node('m', 'lb'), node('a', 'service'), node('b', 'service')], ['l>a', 'l>b', 'm>a', 'm>b']);
    expect(errorsOf(g)).toEqual([{ nodeId: 'm', message: expect.stringMatching(/one load balancer/) }]);
  });
});

describe('compile accepts', () => {
  it('a single service that receives load', () => {
    expect(errorsOf(graph([node('a', 'service', 'A', { loadRate: 100 })], []))).toEqual([]);
    expect(errorsOf(graph([node('a', 'service')], []))).toHaveLength(1);
  });

  it.each(readdirSync('examples'))('examples/%s', (file) => {
    const g = JSON.parse(readFileSync(`examples/${file}`, 'utf8')) as Graph;
    expect(errorsOf(g)).toEqual([]);
    expect(g.nodes.some((n) => n.config?.loadRate)).toBe(true);
  });
});

describe('compile output', () => {
  it('passes the worker its time per event and error rate', () => {
    const r = compile(graph([node('s', 'service'), node('k', 'kafka'), node('w', 'worker', 'W', { latencyMs: 7, errorRate: 0.2 })], ['s>k', 'w>k']));
    expect(r.ok && r.output.compose).toMatch(/LATENCY_MS: "7"[\s\S]*ERROR_RATE: "0.2"/);
  });
});
