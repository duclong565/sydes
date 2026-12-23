import { TRAFFIC, type Brick, type Build } from './types.js';

/* Short ways to write a level down. */
type More = Pick<Brick, 'cost' | 'msPerKb'>;
export const service = (key: string, name: string, latencyMs: number, concurrency: number, count: number, cost?: number, more: More = {}): Brick =>
  ({ key, type: 'service', name, latencyMs, concurrency, count, ...(cost ? { cost } : {}), ...more });
export const balancer = (cost?: number): Brick => ({ key: 'lb', type: 'lb', name: 'Balancer', count: 1, ...(cost ? { cost } : {}) });
export const kafka = (key: string, name: string, lanes: number, count: number, cost?: number): Brick => ({ key, type: 'kafka', name, lanes, count, ...(cost ? { cost } : {}) });
export const worker = (key: string, name: string, latencyMs: number, count: number, cost?: number): Brick => ({ key, type: 'worker', name, latencyMs, count, ...(cost ? { cost } : {}) });
export const database = (key: string, name: string, count: number, cost?: number): Brick => ({ key, type: 'db', name, count, ...(cost ? { cost } : {}) });

/**
 * 'lb-1>desk-1 lb-1>desk-2': cables in the direction requests and events travel. The first part named
 * receives the traffic, unless `entries` says otherwise.
 */
export function build(cables: string, entries?: string[]): Build {
  const pairs = cables.split(' ').map((c) => c.split('>'));
  const ids = [...new Set([...pairs.flat(), ...(entries ?? [])])];
  return {
    parts: ids.map((id) => ({ id, brick: id.replace(/-\d+$/, '') })),
    cables: [...(entries ?? [ids[0]!]).map((to) => ({ from: TRAFFIC, to })), ...pairs.filter((p) => p.length === 2).map(([from, to]) => ({ from: from!, to: to! }))],
  };
}
