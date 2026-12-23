import type { Graph } from '../compiler/types.js';
import type { Samples, ServiceSample } from './node-timing.js';

/** Shared by the agent tests: what a service's and a worker's /metrics look like on the wire. */
export const service = (over: Partial<ServiceSample> = {}): ServiceSample =>
  ({ sum: 0, count: 0, wait: 0, inFlight: 0, waiting: 0, line: 0, refused: 0, ok: 0, failedOwn: 0, failedCall: 0, failedPublish: 0, ...over });

export const serviceText = (slug: string, over: Partial<ServiceSample> = {}): string => {
  const s = service(over);
  return [
    `# node ${slug}`,
    '# HELP http_requests_total Total HTTP requests by response status code.',
    `http_requests_total{status="200"} ${s.ok}`,
    `http_requests_total{status="500"} ${s.failedOwn}`,
    `http_requests_total{status="502"} ${s.failedCall}`,
    `http_requests_total{status="503"} ${s.failedPublish}`,
    `http_requests_total{status="429"} ${s.refused}`,
    `http_request_duration_seconds_bucket{le="+Inf"} ${s.count}`,
    `http_request_duration_seconds_sum ${s.sum}`,
    `http_request_duration_seconds_count ${s.count}`,
    `http_in_flight_requests ${s.inFlight}`,
    `downstream_wait_seconds_total ${s.wait}`,
    `http_waiting_requests ${s.waiting}`,
    `line_wait_seconds_total ${s.line}`,
    '',
  ].join('\n');
};

export const workerText = (slug: string, ok: number, failed = 0): string =>
  `# node ${slug}\nmessages_consumed_total{status="error"} ${failed}\nmessages_consumed_total{status="ok"} ${ok}\n`;

export const samples = (at: number, services: Record<string, Partial<ServiceSample>>, workers: Record<string, number> = {}): Samples => ({
  at,
  services: new Map(Object.entries(services).map(([k, v]) => [k, service(v)])),
  workers: new Map(Object.entries(workers).map(([k, consumed]) => [k, { consumed }])),
});

export const saga: Graph = {
  experimentId: 'saga',
  nodes: [
    { id: 'o', type: 'service', label: 'Order Service' },
    { id: 'k', type: 'kafka', label: 'Order Events' },
    { id: 'p', type: 'worker', label: 'Payment Worker' },
  ],
  edges: [{ source: 'o', target: 'k' }, { source: 'p', target: 'k' }],
};
