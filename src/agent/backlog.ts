import type { Graph } from '../compiler/types.js';
import { slugify } from '../compiler/util.js';
import type { Samples } from './node-timing.js';

export interface Queue { published: number; waiting: number }
export interface QueueResult { nodeId: string; published: number; grew: number; behind: boolean; paused: boolean }

/** Events sent to each Kafka and not yet taken by its workers. A Kafka missing any input is left out. */
export function queues(graph: Graph, s: Samples): Map<string, Queue> {
  const out = new Map<string, Queue>();
  for (const kafka of graph.nodes.filter((n) => n.type === 'kafka')) {
    const ends = graph.nodes.filter((n) => graph.edges.some((e) => e.source === n.id && e.target === kafka.id));
    const sum = (type: 'service' | 'worker') =>
      ends.filter((n) => n.type === type).reduce<number | undefined>((total, n) => {
        const value = type === 'service' ? s.services.get(slugify(n.label))?.ok : s.workers.get(slugify(n.label))?.consumed;
        return total === undefined || value === undefined ? undefined : total + value;
      }, 0);
    const published = sum('service');
    const consumed = sum('worker');
    // Publishers and workers are read a few ms apart, so an idle queue can come out just below zero.
    if (published !== undefined && consumed !== undefined) out.set(kafka.id, { published, waiting: Math.max(0, published - consumed) });
  }
  return out;
}

/**
 * Whether the workers kept up during a load: the queue may not grow by more than 1% of what was sent.
 * Judged on the last two readings, so an early hiccup that was caught up does not count.
 * paused = behind only because of a stop late in the load: workers that are too slow fall back from the start, and further all the time.
 * undefined = could not be measured, also when those readings miss most of the traffic (a very short load).
 */
export function keptUp(graph: Graph, before: Samples, during: Samples[], after: Samples): QueueResult[] | undefined {
  const start = queues(graph, before);
  const end = queues(graph, after);
  const kafkas = graph.nodes.filter((n) => n.type === 'kafka');
  const results = kafkas.map((k) => {
    const first = start.get(k.id);
    const last = during.slice(-2).map((s) => queues(graph, s).get(k.id));
    const total = end.get(k.id);
    if (!first || !total || last.length === 0 || last.some((q) => !q)) return undefined;
    const published = Math.max(...last.map((q) => q!.published)) - first.published;
    if (published < (total.published - first.published) / 2) return undefined;
    const grew = Math.max(...last.map((q) => q!.waiting)) - first.waiting;
    const limit = (sent: number) => Math.max(10, sent * 0.01);
    const seen = during.slice(0, -2).flatMap((s) => queues(graph, s).get(k.id) ?? []).map((q) => ({ sent: q.published - first.published, grew: q.waiting - first.waiting }));
    const middle = seen.sort((a, b) => Math.abs(a.sent - published / 2) - Math.abs(b.sent - published / 2))[0];
    const behind = grew > limit(published);
    return { nodeId: k.id, published, grew, behind, paused: behind && middle !== undefined && (middle.grew <= limit(middle.sent) || middle.grew > grew) };
  });
  return results.every((r) => r !== undefined) ? (results as QueueResult[]) : undefined;
}

/** Events each worker took between two readings. */
export const consumedBy = (graph: Graph, before: Samples, after: Samples): Record<string, number> =>
  Object.fromEntries(graph.nodes.filter((n) => n.type === 'worker').flatMap((n) => {
    const [a, b] = [before, after].map((s) => s.workers.get(slugify(n.label))?.consumed);
    return a === undefined || b === undefined || b < a ? [] : [[n.id, b - a]];
  }));
