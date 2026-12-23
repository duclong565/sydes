import type { Graph } from '../compiler/types.js';
import type { LoadResult } from '../agent/types.js';
import type { Level, Outcome } from './types.js';

export const MAX_REFUSED = 0.01;
/** Readings are taken moments apart, so a kind of worker that did everything can come out a little short. */
const ALL = 0.95;
/** Share of the events still waiting. Right builds left up to 3.3% on a very busy computer, wrong ones at least 7.7%. */
export const CLEARLY_BEHIND = 0.05;

/** Every part that requests from these entries can reach. */
function reach(graph: Graph, from: string[]): Set<string> {
  const seen = new Set<string>();
  const visit = (id: string) => { if (!seen.has(id)) { seen.add(id); graph.edges.filter((e) => e.source === id).forEach((e) => visit(e.target)); } };
  from.forEach(visit);
  return seen;
}

/** Passed or failed, from measured numbers only. When they cannot be trusted the run does not count. */
export function judge(level: Pick<Level, 'goalMs' | 'traffic' | 'sources' | 'keepUp' | 'every' | 'bricks'>, graph: Graph, load: LoadResult): Outcome {
  const { durationSec } = level.traffic;
  const counted = load.perTarget.filter((_, i) => !level.sources?.[i]?.mayFail);
  if (counted.length === 0 || counted.some((t) => t.requests === 0)) return { result: 'unclear', avgMs: null, refused: null };
  // With several kinds of traffic the worst one counts.
  const times = counted.map((t) => t.answeredAvgMs);
  const numbers = { avgMs: times.some((t) => t === null) ? null : Math.max(...(times as number[])), refused: Math.max(...counted.map((t) => t.errorRate)) };
  // The traffic itself fell short: that says something about this computer, not about the build.
  if (counted.some((t) => t.saturated)) return { result: 'unclear', ...numbers };

  const bad = (failed: number, avgMs: number | null) => failed > MAX_REFUSED || avgMs === null || avgMs > level.goalMs;
  if (bad(numbers.refused, numbers.avgMs)) {
    // A build that is too small is too small in every second. A computer that stalled or slept is bad only for a moment.
    const seconds = (load.seconds ?? []).filter((s) => s.failed !== null);
    if (seconds.filter((s) => bad(s.failed!, s.avgMs)).length * 2 < Math.max(1, seconds.length)) return { result: 'unclear', ...numbers };
    const full = numbers.refused > MAX_REFUSED;
    const entries = graph.nodes.filter((n) => n.config?.loadRate !== undefined && !level.sources?.some((s) => s.mayFail && n.id === `${s.brick}-1`)).map((n) => n.id);
    const onTheWay = reach(graph, entries);
    const most = load.perNode.filter((n) => onTheWay.has(n.nodeId)).sort((a, b) => (full ? b.refused - a.refused : 0) || b.ownMs - a.ownMs)[0];
    return {
      result: 'failed', ...numbers,
      ...(most && load.perNodeComplete ? { jam: { nodeId: most.nodeId, perSec: (most.requests + most.refused) / durationSec, refusedPerSec: most.refused / durationSec, ownMs: most.ownMs, waitMs: most.waitMs } } : {}),
    };
  }
  if (!level.keepUp && !level.every) return { result: 'passed', ...numbers };

  const { queues, consumed = {} } = load;
  const workers = graph.nodes.filter((n) => n.type === 'worker');
  if (!queues || workers.some((w) => consumed[w.id] === undefined)) return { result: 'unclear', ...numbers };
  const answered = Math.round(load.perTarget.reduce((s, t) => s + t.requests * (1 - t.errorRate), 0));
  // A busy computer leaves a short queue behind, or one that starts late. Too few workers leave a long one that always grew.
  const behind = level.keepUp ? queues.filter((q) => q.behind) : [];
  const sure = behind.filter((q) => !q.paused && q.grew >= q.published * CLEARLY_BEHIND);
  if (behind.length > 0 && sure.length === 0) return { result: 'unclear', ...numbers };
  const work = level.every?.map((brick) => ({ brick, of: answered, done: workers.filter((w) => w.id.replace(/-\d+$/, '') === brick).reduce((s, w) => s + consumed[w.id]!, 0) }));
  const late = sure.sort((a, b) => b.grew - a.grew)[0];
  // The fullest worker on that Kafka is the one that holds it up.
  const busy = (id: string) => consumed[id]! * (level.bricks.find((b) => b.key === id.replace(/-\d+$/, ''))?.latencyMs ?? 0);
  const readers = late ? graph.edges.filter((e) => e.target === late.nodeId && consumed[e.source] !== undefined).map((e) => e.source).sort((a, b) => busy(b) - busy(a)) : [];
  const slowest = readers[0];
  const failed = late !== undefined || work?.some((w) => w.done < w.of * ALL);
  return {
    result: failed ? 'failed' : 'passed', ...numbers, ...(work ? { work } : {}),
    ...(late && slowest ? { behind: { nodeId: slowest, perSec: consumed[slowest]! / durationSec, waiting: late.grew, idle: readers.filter((id) => consumed[id] === 0).length } } : {}),
  };
}
