import { describe, it, expect } from 'vitest';
import type { ServiceRow } from './api.js';
import { fromGraph, type GraphNode } from './design.js';
import { lampOf, noteOf } from './scene.js';

const node: GraphNode = { id: 'o', type: 'service', label: 'Order Service', config: { latencyMs: 20, loadRate: 50 } };
const row = (over: Partial<ServiceRow> = {}): ServiceRow[] => [{ name: 'sds-saga-order-service-1', state: 'running', health: 'healthy', ...over }];

describe('lampOf', () => {
  it.each([
    ['off before a run', null, [], 'off'], ['off after a stop', 'stopped', row(), 'off'],
    ['waiting while its container is not there yet', 'starting', [], 'wait'], ['waiting while not healthy yet', 'starting', row({ health: 'starting' }), 'wait'],
    ['on when healthy', 'starting', row(), 'on'], ['on without a health check', 'running', row({ health: undefined }), 'on'],
    ['bad when unhealthy', 'running', row({ health: 'unhealthy' }), 'bad'], ['bad when its container is gone', 'running', row({ name: 'sds-saga-other-1' }), 'bad'],
    ['unknown when the agent does not answer', 'running', null, 'unknown'], ['unknown before the first answer', 'running', [], 'unknown'],
  ] as const)('%s', (_, state, services, lamp) => expect(lampOf(node, 'saga', state, services as ServiceRow[] | null)).toBe(lamp));
});

describe('noteOf', () => {
  const d = fromGraph({ experimentId: 'saga', nodes: [node, { id: 'd', type: 'db', label: 'Orders' }], edges: [] });
  it('states the setting before a run and the measured number during one', () => {
    expect(noteOf(d, 'o', null)).toBe('Takes 20 ms');
    expect(noteOf(fromGraph({ experimentId: 'x', nodes: [{ ...node, config: { latencyMs: 40, concurrency: 4 } }], edges: [] }), 'o', null)).toBe('40 ms, 4 at once');
    expect(noteOf(d, 'd', null)).toBe('Database');
    expect(noteOf(d, '@generator', null)).toBe('Set to 50 requests/s');
    expect(noteOf(d, 'o', { title: '', value: 96, unit: '', short: '96 inside', rows: [] })).toBe('96 inside');
    expect(noteOf(d, 'o', { title: '', value: null, unit: '', short: 'No live data', rows: [] })).toBe('No live data');
  });
});
