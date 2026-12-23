import { describe, it, expect } from 'vitest';
import { parseLogs, withoutTimestamps } from './logs.js';
import { saga } from './test-kit.js';
import type { Graph } from '../compiler/types.js';

const graph: Graph = { ...saga, nodes: [...saga.nodes, { id: 'd', type: 'db', label: 'Orders DB' }, { id: 'l', type: 'lb', label: 'Gateway' }] };
const T = '2026-12-23T08:06:4';
const raw = [
  `payment-worker-1  | ${T}7.79Z 2026/12/23 08:06:47 error: 3 database writes failed in the last second (boom)`,
  `order-service-1   | ${T}1.10Z 2026/12/23 08:06:41 microservice listening on :8080`,
  `order-events-1    | ${T}2.20Z [2026-12-23 08:06:42,200] INFO [GroupCoordinator 0]: no errors found (kafka.coordinator)`,
  `order-events-1    | ${T}3.20Z [2026-12-23 08:06:43,200] ERROR Shutdown broker (kafka.server)`,
  `orders-db-1       | ${T}4.00Z 2026-12-23 08:06:44.000 UTC [71] FATAL:  database "x" does not exist`,
  `gateway-1         | ${T}5.00Z 2026/12/23 08:06:45 [error] 29#29: *1 connect() failed`,
  `gateway-1         | ${T}6.00Z 2026/12/23 08:06:46 [notice] 1#1: start worker processes`,
  `stranger-1        | ${T}6.00Z not a part of this design`,
  'garbage',
  '',
].join('\n');

describe('parseLogs', () => {
  it('gives each line its part, oldest first, and marks real errors only', () => {
    expect(parseLogs(raw, graph).map((e) => [e.nodeId, e.error, e.text])).toEqual([
      ['o', false, 'microservice listening on :8080'],
      ['k', false, '[2026-12-23 08:06:42,200] INFO [GroupCoordinator 0]: no errors found (kafka.coordinator)'],
      ['k', true, '[2026-12-23 08:06:43,200] ERROR Shutdown broker (kafka.server)'],
      ['d', true, '2026-12-23 08:06:44.000 UTC [71] FATAL:  database "x" does not exist'],
      ['l', true, '[error] 29#29: *1 connect() failed'],
      ['l', false, '[notice] 1#1: start worker processes'],
      ['p', true, 'error: 3 database writes failed in the last second (boom)'],
    ]);
  });
  it('keeps the plain text view as it was', () => {
    expect(withoutTimestamps(raw)).toContain('order-service-1   | 2026/12/23 08:06:41 microservice listening on :8080');
  });
});
