import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Runner } from './runner.js';
import type { LoadTargetResolved } from '../compiler/types.js';

export const K6_IMAGE = 'grafana/k6:0.49.0'; // pinned (Task 0); --summary-export + tagged sub-metrics depend on it

const k6Container = (experimentId: string): string => `sds-${experimentId}-k6`;

// k6 starts and ends mid-second, so a healthy run still misses a few requests.
const SHORTFALL_TOLERANCE = 0.05;

export interface TargetResult {
  slug: string;
  targetRps: number;
  achievedRps: number;
  requests: number;
  dropped: number;       // total dropped iterations over the run
  droppedRps: number;    // dropped / durationSec — so achievedRps + droppedRps ≈ targetRps
  errorRate: number;
  latencyAvgMs: number;
  answeredAvgMs: number | null; // without failed requests, which can be very quick; null = none was answered
  latencyP95Ms: number;
  latencyMaxMs: number;
  saturated: boolean;    // fell short of the target by more than the tolerance
}

/** One second of a load. null = no request (failed) or no answer (avgMs) in it. */
export interface LoadSecond { failed: number | null; avgMs: number | null }

export interface K6Result {
  seconds?: LoadSecond[]; // only when the load asked for them
  perTarget: TargetResult[];
  total: { requests: number; targetRps: number; achievedRps: number; dropped: number; droppedRps: number; errorRate: number };
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

export function parseSummary(json: string, targets: LoadTargetResolved[], durationSec: number): K6Result {
  const data = JSON.parse(json) as { metrics?: Record<string, Record<string, unknown>> };
  const m = data.metrics ?? {};
  const sub = (metric: string, slug: string) => m[`${metric}{scenario:${slug}}`] ?? {};
  const top = (metric: string) => m[metric] ?? {};

  const perTarget: TargetResult[] = targets.map((t) => {
    const reqs = sub('http_reqs', t.slug);
    const dur = sub('http_req_duration', t.slug);
    const failed = sub('http_req_failed', t.slug);
    const dropped = sub('dropped_iterations', t.slug);
    const requests = num(reqs.count);
    const expected = t.targetRps * durationSec;
    return {
      slug: t.slug,
      targetRps: t.targetRps,
      achievedRps: requests / durationSec,
      requests,
      dropped: num(dropped.count),
      droppedRps: num(dropped.count) / durationSec,
      errorRate: num(failed.value),
      latencyAvgMs: num(dur.avg),
      answeredAvgMs: requests > 0 && num(failed.value) < 1 ? num(sub('http_req_duration', `${t.slug},expected_response:true`).avg) : null,
      latencyP95Ms: num(dur['p(95)']),
      latencyMaxMs: num(dur.max),
      saturated: expected - requests > Math.max(1, expected * SHORTFALL_TOLERANCE),
    };
  });

  const seconds = Array.from({ length: Math.ceil(durationSec) }, (_, i): LoadSecond => {
    const { passes, fails, value } = top(`http_req_failed{sec:${i}}`);
    if (num(passes) + num(fails) === 0) return { failed: null, avgMs: null };
    return { failed: num(value), avgMs: num(value) < 1 ? num(top(`http_req_duration{sec:${i},expected_response:true}`).avg) : null };
  });

  const totalRequests = num(top('http_reqs').count);
  return {
    ...(m['http_req_failed{sec:0}'] ? { seconds } : {}),
    perTarget,
    total: {
      requests: totalRequests,
      targetRps: targets.reduce((s, t) => s + t.targetRps, 0),
      achievedRps: totalRequests / durationSec,
      dropped: num(top('dropped_iterations').count),
      droppedRps: num(top('dropped_iterations').count) / durationSec,
      errorRate: num(top('http_req_failed').value),
    },
  };
}

/** Runs grafana/k6 as a one-shot container against an experiment's network. */
export class K6Runner {
  constructor(private readonly runner: Runner) {}

  /** Ends a load early. Harmless when there is none. */
  async kill(experimentId: string): Promise<void> {
    await this.runner.run(['docker', 'rm', '-f', k6Container(experimentId)]);
  }

  async run(
    experimentId: string,
    runDir: string,
    targets: LoadTargetResolved[],
    durationSec: number,
  ): Promise<K6Result> {
    const net = `sds-${experimentId}_sds-${experimentId}-net`;
    const r = await this.runner.run([
      'docker', 'run', '--rm', '--name', k6Container(experimentId), '--network', net,
      '-v', `${runDir}:/sds`,
      K6_IMAGE, 'run', '--summary-export=/sds/summary.json', '/sds/load.js',
    ]);
    if (r.code !== 0) {
      const hint = r.code === 137 ? ' — exit 137 = killed (likely OOM; lower the load rate or target count)' : '';
      throw new Error(`k6 run failed (exit ${r.code})${hint}: ${r.stderr.trim()}`);
    }
    return parseSummary(readFileSync(join(runDir, 'summary.json'), 'utf8'), targets, durationSec);
  }
}
