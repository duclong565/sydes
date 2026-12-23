import type { GraphNode } from '../compiler/types.js';
import { slugify } from '../compiler/util.js';
import { K6_IMAGE } from '../engine/k6-runner.js';
import type { Runner } from '../engine/runner.js';

/** Running totals of one service, in seconds. */
export interface Sample { sum: number; count: number; wait: number }
/** ownMs = time spent in the service itself, without waiting for the services it calls. */
export interface NodeTiming { nodeId: string; requests: number; avgMs: number; ownMs: number }

const FIELD: Record<string, keyof Sample> = {
  http_request_duration_seconds_sum: 'sum',
  http_request_duration_seconds_count: 'count',
  downstream_wait_seconds_total: 'wait',
};

/** Splits the output of `scrape` into one sample per slug. */
export function parseSamples(stdout: string): Map<string, Sample> {
  const out = new Map<string, Sample>();
  for (const block of stdout.split(/^# node /m).slice(1)) {
    const [slug, ...lines] = block.split('\n');
    const sample: Partial<Sample> = {};
    for (const line of lines) {
      const [name, value] = line.split(' ');
      const field = FIELD[name!];
      if (field && Number.isFinite(Number(value))) sample[field] = Number(value);
    }
    if (sample.sum !== undefined && sample.count !== undefined && sample.wait !== undefined) out.set(slug!.trim(), sample as Sample);
  }
  return out;
}

/** Reads every service's /metrics from inside the experiment's network. Best-effort: empty on failure. */
export async function scrape(runner: Runner, runId: string, slugs: string[]): Promise<Map<string, Sample>> {
  if (slugs.length === 0) return new Map();
  const r = await runner.run([
    'docker', 'run', '--rm', '--network', `sds-${runId}_sds-${runId}-net`, '--entrypoint', 'sh', K6_IMAGE, '-c',
    'for h in "$@"; do echo "# node $h"; wget -T 2 -qO- "http://$h:8080/metrics" || exit 1; done', 'sh', ...slugs,
  ]);
  return r.code === 0 ? parseSamples(r.stdout) : new Map();
}

export function diffTimings(before: Map<string, Sample>, after: Map<string, Sample>, nodes: GraphNode[]): NodeTiming[] {
  return nodes
    .flatMap((n) => {
      const a = before.get(slugify(n.label));
      const b = after.get(slugify(n.label));
      // Totals only shrink when the service restarted, which makes the difference meaningless.
      if (!a || !b || b.count <= a.count || b.sum < a.sum || b.wait < a.wait) return [];
      const requests = b.count - a.count;
      const total = b.sum - a.sum;
      return [{
        nodeId: n.id,
        requests,
        avgMs: (total / requests) * 1000,
        ownMs: (Math.max(0, total - (b.wait - a.wait)) / requests) * 1000,
      }];
    })
    .sort((x, y) => y.ownMs - x.ownMs);
}
