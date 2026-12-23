export interface K6Target { slug: string; port: number; rate: number; bodyKb?: number; aside?: true }

const SUB_METRICS: Record<string, string> = {
  http_reqs: 'count>=0',
  http_req_duration: 'max>=0',
  http_req_failed: 'rate>=0',
  dropped_iterations: 'count>=0',
};

// VU ceiling per scenario. Without it, `preAllocatedVUs = rate` / `maxVUs = rate*10`
// is unbounded: a rate like 200000 makes k6 preallocate hundreds of thousands of VUs
// at startup and the container is OOM-killed (exit 137). Above the cap a target simply
// saturates (dropped iterations) — the correct sandbox signal — instead of crashing.
// 2000 VUs sustains very high throughput for a fast service (Little's law: 2000 / 10ms
// = 200k rps) and stays well within the k6 container's memory.
const MAX_VUS = 2000;

/** `perSecond` also keeps failures and times for every second, to tell a full service from a computer that stalled. */
export function generateK6(targets: K6Target[], durationSec: number, perSecond = false): string {
  const scenarios = targets
    .map((t, i) => {
      const maxVUs = Math.min(t.rate * 10, MAX_VUS);
      const preAllocatedVUs = Math.min(t.rate, maxVUs);
      return (
        `    '${t.slug}': { executor: 'constant-arrival-rate', rate: ${t.rate}, timeUnit: '1s', ` +
        `duration: '${durationSec}s', preAllocatedVUs: ${preAllocatedVUs}, maxVUs: ${maxVUs}, exec: 'fn${i}' },`
      );
    })
    .join('\n');

  // k6 only reports a sub-metric that has a threshold, so each gets one that always holds.
  const thresholds = [
    ...targets.flatMap((t) => [
      ...Object.entries(SUB_METRICS).map(([metric, agg]) => `    '${metric}{scenario:${t.slug}}': ['${agg}'],`),
      `    'http_req_duration{scenario:${t.slug},expected_response:true}': ['max>=0'],`,
    ]),
    ...Array.from({ length: perSecond ? durationSec : 0 }, (_, i) =>
      `    'http_req_failed{sec:${i}}': ['rate>=0'],\n    'http_req_duration{sec:${i},expected_response:true}': ['max>=0'],`),
  ].join('\n');
  const tags = perSecond ? ', tags: { sec: String(Math.floor((Date.now() - exec.scenario.startTime) / 1000)) }' : '';

  const bodies = targets
    .map((t, i) =>
      t.bodyKb
        ? `const body${i} = '{"pad":"' + 'x'.repeat(${Math.max(0, t.bodyKb * 1024 - 10)}) + '"}';`
        : `const body${i} = JSON.stringify({ ping: true });`,
    )
    .join('\n');

  const fns = targets
    .map(
      (t, i) =>
        `export function fn${i}() {\n` +
        `  http.post('http://${t.slug}:${t.port}/', body${i}, { headers: { 'Content-Type': 'application/json' }${t.aside ? '' : tags} });\n` +
        `}`,
    )
    .join('\n');

  return `import http from 'k6/http';
${perSecond ? "import exec from 'k6/execution';\n" : ''}
export const options = {
  scenarios: {
${scenarios}
  },
  thresholds: {
${thresholds}
  },
};

${bodies}

${fns}
`;
}
