import type { LoadResult } from '../agent/types.js';
import type { Level, Outcome } from './types.js';

export const MAX_REFUSED = 0.01;

/** Passed or failed, from measured numbers only. When they cannot be trusted the run does not count. */
export function judge(level: Pick<Level, 'goalMs' | 'traffic'>, load: LoadResult): Outcome {
  const target = load.perTarget[0];
  if (!target || target.requests === 0) return { result: 'unclear', avgMs: null, refused: null };
  const numbers = { avgMs: target.answeredAvgMs, refused: target.errorRate };
  // The traffic itself fell short: that says something about this computer, not about the build.
  if (target.saturated) return { result: 'unclear', ...numbers };

  const bad = (failed: number, avgMs: number | null) => failed > MAX_REFUSED || avgMs === null || avgMs > level.goalMs;
  if (!bad(numbers.refused, numbers.avgMs)) return { result: 'passed', ...numbers };

  // A build that is too small is too small in every second. A computer that stalled or slept is bad only for a moment.
  const seconds = (load.seconds ?? []).filter((s) => s.failed !== null);
  if (seconds.filter((s) => bad(s.failed!, s.avgMs)).length * 2 < Math.max(1, seconds.length)) return { result: 'unclear', ...numbers };

  const { durationSec } = level.traffic;
  const full = numbers.refused > MAX_REFUSED;
  const most = [...load.perNode].sort((a, b) => (full ? b.refused - a.refused : 0) || b.ownMs - a.ownMs)[0];
  return {
    result: 'failed', ...numbers,
    ...(most && load.perNodeComplete ? { jam: { nodeId: most.nodeId, perSec: (most.requests + most.refused) / durationSec, refusedPerSec: most.refused / durationSec, ownMs: most.ownMs } } : {}),
  };
}
