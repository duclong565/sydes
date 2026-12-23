import { describe, it, expect } from 'vitest';
import { serviceHandler } from './service.js';
import { buildIndex } from '../graph-index.js';
import type { Graph } from '../types.js';

function idxFor(graph: Graph) {
  return buildIndex(graph);
}

describe('serviceHandler.validate', () => {
  it('errors when service has no edges', () => {
    const g: Graph = { experimentId: 'e', nodes: [{ id: 's', type: 'service', label: 'Orphan' }], edges: [] };
    const errors = serviceHandler.validate(g.nodes[0]!, idxFor(g));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toMatch(/not connected/);
  });
  it('passes when service has an edge', () => {
    const g: Graph = {
      experimentId: 'e',
      nodes: [{ id: 's', type: 'service', label: 'Order' }, { id: 'd', type: 'db', label: 'OrdersDB' }],
      edges: [{ source: 's', target: 'd' }],
    };
    expect(serviceHandler.validate(g.nodes[0]!, idxFor(g))).toEqual([]);
  });
});

describe('serviceHandler.compile', () => {
  it('emits DB_URL and PUBLISH_TOPIC from outgoing edges', () => {
    const g: Graph = {
      experimentId: 'e',
      nodes: [
        { id: 's', type: 'service', label: 'Order Service', config: { latencyMs: 20, errorRate: 0.01 } },
        { id: 'd', type: 'db', label: 'Orders DB' },
        { id: 'k', type: 'kafka', label: 'Events' },
      ],
      edges: [{ source: 's', target: 'd' }, { source: 's', target: 'k' }],
    };
    const svc = serviceHandler.compile(g.nodes[0]!, idxFor(g));
    expect(svc.name).toBe('order-service');
    expect(svc.image).toBe('sds/microservice:4');
    expect(svc.environment.LATENCY_MS).toBe('20');
    expect(svc.environment.ERROR_RATE).toBe('0.01');
    expect(svc.environment.DB_URL).toBe('postgres://postgres:sds@orders-db:5432/postgres?sslmode=disable');
    expect(svc.environment.PUBLISH_TOPIC).toBe('events');
  });
});

describe('serviceHandler.compile dependsOn', () => {
  it('sets dependsOn to kafka slug(s) when service has a kafka edge', () => {
    const g: Graph = {
      experimentId: 'e',
      nodes: [
        { id: 'o', type: 'service', label: 'Order Service' },
        { id: 'k', type: 'kafka', label: 'Events' },
      ],
      edges: [{ source: 'o', target: 'k' }],
    };
    const svc = serviceHandler.compile(g.nodes[0]!, buildIndex(g));
    expect(svc.dependsOn).toEqual(['events']);
  });

  it('leaves dependsOn undefined when service has no kafka edge', () => {
    const g: Graph = {
      experimentId: 'e',
      nodes: [
        { id: 'o', type: 'service', label: 'Order Service' },
        { id: 'd', type: 'db', label: 'Orders DB' },
      ],
      edges: [{ source: 'o', target: 'd' }],
    };
    const svc = serviceHandler.compile(g.nodes[0]!, buildIndex(g));
    expect(svc.dependsOn).toBeUndefined();
  });
});

describe('serviceHandler.compile kafka broker', () => {
  it('emits KAFKA_BROKER on a service->kafka edge', () => {
    const g: Graph = {
      experimentId: 'e',
      nodes: [
        { id: 's', type: 'service', label: 'Order' },
        { id: 'k', type: 'kafka', label: 'Events' },
      ],
      edges: [{ source: 's', target: 'k' }],
    };
    const env = serviceHandler.compile(g.nodes[0]!, buildIndex(g)).environment;
    expect(env.PUBLISH_TOPIC).toBe('events');
    expect(env.KAFKA_BROKER).toBe('events:9092');
  });
});

describe('serviceHandler.compile upstream cascade', () => {
  it('sets UPSTREAM_HTTP on a service->service edge', () => {
    const g: Graph = {
      experimentId: 'e',
      nodes: [
        { id: 'a', type: 'service', label: 'Edge A' },
        { id: 'b', type: 'service', label: 'Edge B' },
      ],
      edges: [{ source: 'a', target: 'b' }],
    };
    const env = serviceHandler.compile(g.nodes[0]!, buildIndex(g)).environment;
    expect(env.UPSTREAM_HTTP).toBe('http://edge-b:8080');
  });

  it('leaves UPSTREAM_HTTP undefined without a service edge', () => {
    const g: Graph = {
      experimentId: 'e',
      nodes: [
        { id: 'a', type: 'service', label: 'Edge A' },
        { id: 'd', type: 'db', label: 'Orders DB' },
      ],
      edges: [{ source: 'a', target: 'd' }],
    };
    const env = serviceHandler.compile(g.nodes[0]!, buildIndex(g)).environment;
    expect(env.UPSTREAM_HTTP).toBeUndefined();
  });
});

describe('serviceHandler msPerKb', () => {
  const g = (msPerKb?: number): Graph => ({
    experimentId: 'e',
    nodes: [{ id: 's', type: 'service', label: 'Checkout', ...(msPerKb !== undefined ? { config: { msPerKb } } : {}) },
            { id: 'k', type: 'kafka', label: 'Bus' }],
    edges: [{ source: 's', target: 'k' }],
  });

  it('emits MS_PER_KB from config.msPerKb (default 0)', () => {
    const idx = buildIndex(g(0.5));
    expect(serviceHandler.compile(idx.nodeMap.get('s')!, idx).environment.MS_PER_KB).toBe('0.5');
    const idx0 = buildIndex(g());
    expect(serviceHandler.compile(idx0.nodeMap.get('s')!, idx0).environment.MS_PER_KB).toBe('0');
  });

  it('validate rejects a negative msPerKb', () => {
    const idx = buildIndex(g(-1));
    const errs = serviceHandler.validate(idx.nodeMap.get('s')!, idx);
    expect(errs.some((e) => /time per KB must be 0 or more/.test(e.message))).toBe(true);
  });
});

describe('service concurrency', () => {
  const graph = (concurrency?: number): Graph => ({ experimentId: 'e', nodes: [{ id: 's', type: 'service', label: 'S', config: { loadRate: 1, ...(concurrency === undefined ? {} : { concurrency }) } }], edges: [] });
  it('is passed on when set, and left out otherwise', () => {
    const env = (c?: number) => serviceHandler.compile(graph(c).nodes[0]!, buildIndex(graph(c))).environment;
    expect(env(4).CONCURRENCY).toBe('4');
    expect(env()).not.toHaveProperty('CONCURRENCY');
  });
  it.each([0, -1, 1.5, 1001])('refuses %s', (c) => {
    expect(serviceHandler.validate(graph(c).nodes[0]!, buildIndex(graph(c)))[0]!.message).toBe('S: requests at once must be a whole number from 1 to 1,000');
  });
});
