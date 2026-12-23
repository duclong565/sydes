import type { ServiceRow } from './api.js';
import type { Lamp } from './board/board.js';
import { GEN, KIND_NAME, targets, type Design, type Graph, type GraphNode } from './design.js';
import { num, type Facts } from './live.js';
import { slugify } from './slug.js';
import type { RunState } from './api.js';

/** The lamp of one part of the running system. */
export function lampOf(node: GraphNode, runId: string, state: RunState | null, services: ServiceRow[] | null): Lamp {
  if (state !== 'starting' && state !== 'running' && state !== 'error') return 'off';
  if (services === null) return 'unknown';
  const row = services.find((s) => s.name.replace(/-\d+$/, '') === `sds-${runId}-${slugify(node.label)}`);
  if (row?.state === 'running' && (!row.health || row.health === 'healthy')) return 'on';
  if (row?.health === 'unhealthy' || row?.state === 'exited' || row?.state === 'dead') return 'bad';
  if (state === 'starting') return 'wait';
  // `docker compose ps` leaves out containers that ended. An empty list means nobody has asked yet.
  return state === 'error' ? 'off' : row || services.length === 0 ? 'unknown' : 'bad';
}

/** The second line of a label: a measured number while the part runs, its setting otherwise. */
export function noteOf(d: Design, id: string, facts: Facts | null): string {
  if (id === GEN) {
    const rate = targets(d.nodes).reduce((s, t) => s + t.rate, 0);
    return rate > 0 ? `Set to ${num(rate)} requests/s` : 'Not connected';
  }
  if (facts) return facts.note ?? facts.short;
  const n = d.nodes.find((x) => x.id === id);
  if (!n) return '';
  if (n.config?.concurrency) return `${n.config.latencyMs ?? 0} ms, ${n.config.concurrency} at once`;
  if (n.type === 'service' || n.type === 'worker') return `Takes ${n.config?.latencyMs ?? 0} ms`;
  if (n.type === 'kafka') { const p = n.config?.partitions ?? 1; return `${p} partition${p === 1 ? '' : 's'}`; }
  return n.label === KIND_NAME[n.type] ? '' : KIND_NAME[n.type];
}

export const sameSettings = (a: Graph, b: GraphNode): boolean => {
  const old = a.nodes.find((n) => n.id === b.id)?.config ?? {};
  const now = b.config ?? {};
  return (['latencyMs', 'errorRate', 'msPerKb', 'concurrency'] as const).every((k) => (old[k] ?? 0) === (now[k] ?? 0)) && (old.partitions ?? 1) === (now.partitions ?? 1);
};
