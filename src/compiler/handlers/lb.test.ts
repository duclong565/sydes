import { describe, it, expect } from 'vitest';
import { lbHandler } from './lb.js';
import { buildIndex } from '../graph-index.js';
import { compile } from '../index.js';
import type { Graph } from '../types.js';

describe('lbHandler.validate', () => {
  it('errors when lb has fewer than 2 service upstreams', () => {
    const g: Graph = {
      experimentId: 'e',
      nodes: [{ id: 'lb', type: 'lb', label: 'LB' }, { id: 's', type: 'service', label: 'S' }],
      edges: [{ source: 'lb', target: 's' }],
    };
    const errors = lbHandler.validate(g.nodes[0]!, buildIndex(g));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toMatch(/two services/);
  });
  it('passes with 2 service upstreams', () => {
    const g: Graph = {
      experimentId: 'e',
      nodes: [
        { id: 'lb', type: 'lb', label: 'LB' },
        { id: 's1', type: 'service', label: 'S1' },
        { id: 's2', type: 'service', label: 'S2' },
      ],
      edges: [{ source: 'lb', target: 's1' }, { source: 'lb', target: 's2' }],
    };
    expect(lbHandler.validate(g.nodes[0]!, buildIndex(g))).toEqual([]);
  });
});

describe('lbHandler.compile', () => {
  it('emits an nginx service that takes no port on the computer', () => {
    const g: Graph = { experimentId: 'e', nodes: [{ id: 'lb', type: 'lb', label: 'Gateway LB' }], edges: [] };
    const svc = lbHandler.compile(g.nodes[0]!, buildIndex(g));
    expect(svc.name).toBe('gateway-lb');
    expect(svc.image).toBe('nginx:alpine');
    expect(svc.ports).toBeUndefined();
  });
});

describe('lbHandler.compile volumes', () => {
  it('mounts the generated nginx config into the container', () => {
    const g: Graph = { experimentId: 'e', nodes: [{ id: 'lb', type: 'lb', label: 'Gateway LB' }], edges: [] };
    const svc = lbHandler.compile(g.nodes[0]!, buildIndex(g));
    expect(svc.volumes).toEqual(['./nginx.conf:/etc/nginx/conf.d/default.conf:ro']);
  });
});

describe('lb with the same edge drawn twice', () => {
  const nodes: Graph['nodes'] = [{ id: 'lb', type: 'lb', label: 'LB' }, { id: 's1', type: 'service', label: 'S1' }, { id: 's2', type: 'service', label: 'S2' }];
  const edge = (target: string) => ({ source: 'lb', target });
  it('counts the service once', () => {
    const g: Graph = { experimentId: 'e', nodes: nodes.slice(0, 2), edges: [edge('s1'), edge('s1')] };
    expect(lbHandler.validate(g.nodes[0]!, buildIndex(g))).toHaveLength(1);
  });
  it('waits for the service once, because Compose refuses a repeated key', () => {
    const g: Graph = { experimentId: 'e', nodes, edges: [edge('s1'), edge('s1'), edge('s2')] };
    expect(lbHandler.compile(g.nodes[0]!, buildIndex(g)).dependsOn).toEqual(['s1', 's2']);
  });
});

describe('lb start order', () => {
  // nginx exits at boot when a name in its upstream does not resolve yet, and a service that waits for Kafka starts late.
  it('waits for its services to start, without asking for a health check they do not have', () => {
    const g: Graph = {
      experimentId: 'e',
      nodes: [
        { id: 'lb', type: 'lb', label: 'LB' }, { id: 's1', type: 'service', label: 'Check Out' }, { id: 's2', type: 'service', label: 'S2' },
        { id: 'k', type: 'kafka', label: 'K' }, { id: 'w', type: 'worker', label: 'W' },
      ],
      edges: [{ source: 'lb', target: 's1' }, { source: 'lb', target: 's2' }, { source: 's1', target: 'k' }, { source: 'w', target: 'k' }],
    };
    const r = compile(g);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(r.output.compose.replace(/\s+/g, ' ')).toContain('depends_on: check-out: condition: service_started s2: condition: service_started');
    expect(r.output.compose.replace(/\s+/g, ' ')).toContain('depends_on: k: condition: service_healthy');
  });
});
