import type { Graph } from './store.js';

export interface GraphLike {
  experimentId: string;
  nodes: unknown[];
  edges: unknown[];
}

export interface ExampleEntry {
  id: string;
  label: string;
  graph: GraphLike;
}

export interface ServiceRow {
  name: string;
  state: string;
  health?: string;
}

export interface RunStatus {
  runId: string;
  state: 'starting' | 'running' | 'error' | 'stopped';
  services: ServiceRow[];
  error?: string;
  lastLoad?: K6Result;
  loadInFlight?: boolean;
}

export interface ActiveRun {
  runId: string;
  state: RunStatus['state'];
  error?: string;
  graph: Graph;
  lastLoad?: K6Result;
  loadInFlight: boolean;
}

export interface TargetResult {
  slug: string;
  targetRps: number;
  achievedRps: number;
  requests: number;
  dropped: number;
  droppedRps: number;
  errorRate: number;
  latencyAvgMs: number;
  latencyP95Ms: number;
  latencyMaxMs: number;
  saturated: boolean;
}
export interface NodeTiming { nodeId: string; requests: number; avgMs: number; ownMs: number }
export interface QueueResult { nodeId: string; published: number; grew: number; behind: boolean }
export interface K6Result {
  perTarget: TargetResult[];
  total: { requests: number; targetRps: number; achievedRps: number; dropped: number; droppedRps: number; errorRate: number };
  perNode?: NodeTiming[];
  perNodeComplete?: boolean; // false: a service could not be read, so nobody may be called the slowest
  queues?: QueueResult[];
}
export type LoadResult = K6Result | { stopped: true } | { error?: string; ok?: false; errors?: unknown[] };

export type CompileResult = { ok: true; output: { compose: string } } | { ok: false; errors: unknown[] };
export type RunResult = { runId: string; state: string } | { ok: false; errors: unknown[] };

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    });
  } catch {
    throw new Error(`request failed: ${url}`);
  }
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    // non-JSON body (e.g. a proxy 502) — surface it instead of silently parsing
    throw new Error(`HTTP ${res.status} from ${url}: ${text.slice(0, 200)}`);
  }
}

export const api = {
  examples: () => jsonFetch<ExampleEntry[]>('/api/examples'),
  compile: (graph: GraphLike) =>
    jsonFetch<CompileResult>('/api/compile', { method: 'POST', body: JSON.stringify({ graph }) }),
  run: (graph: GraphLike) =>
    jsonFetch<RunResult>('/api/run', { method: 'POST', body: JSON.stringify({ graph }) }),
  runs: () => jsonFetch<ActiveRun[]>('/api/runs'),
  status: (runId: string) => jsonFetch<RunStatus>(`/api/status/${runId}`),
  stop: (runId: string) =>
    jsonFetch<{ runId: string; state: string; error?: string }>('/api/stop', { method: 'POST', body: JSON.stringify({ runId }) }),
  logs: (runId: string) => jsonFetch<{ runId: string; lines: string }>(`/api/logs/${runId}`),
  load: (runId: string, durationSec: number, targets: { nodeId: string; rate: number; bodyKb?: number }[]) =>
    jsonFetch<LoadResult>(`/api/load/${runId}`, { method: 'POST', body: JSON.stringify({ durationSec, targets }) }),
};
