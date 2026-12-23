import type { Graph, LoadTarget } from './design.js';
import type { Reading } from './live.js';

export interface ExampleEntry {
  id: string;
  label: string;
  graph: Graph;
}

export interface ServiceRow {
  name: string;
  state: string;
  health?: string;
}

export type RunState = 'starting' | 'running' | 'error' | 'stopped';
/** The load that is running right now. */
export interface ActiveLoad { startedAt: number; durationSec: number; targets: LoadTarget[] }
interface LoadStatus { lastLoad?: LoadResult; load?: ActiveLoad; loadInFlight?: boolean; loadStopped?: boolean }
export interface RunStatus extends LoadStatus {
  runId: string;
  state: RunState;
  services: ServiceRow[];
  error?: string;
}
export interface ActiveRun extends LoadStatus {
  runId: string;
  state: RunState;
  error?: string;
  graph: Graph;
}
export interface LogEntry { nodeId: string; at: string; text: string; error: boolean }
export type Frame = Reading[];

export interface TargetResult {
  slug: string;
  targetRps: number;
  achievedRps: number;
  requests: number;
  dropped: number;
  droppedRps: number;
  errorRate: number;
  latencyAvgMs: number;
  answeredAvgMs: number | null; // without failed requests; null = none was answered
  latencyP95Ms: number;
  latencyMaxMs: number;
  saturated: boolean;
}
export interface NodeTiming {
  nodeId: string; requests: number; avgMs: number; ownMs: number;
  ok: number; failedOwn: number; failedCall: number; failedPublish: number;
  refused: number; // turned away because it was full; not part of requests
}
export interface QueueResult { nodeId: string; published: number; grew: number; behind: boolean }
export interface LoadResult {
  startedAt: number; // tells two loads apart
  perTarget: TargetResult[];
  total: { requests: number; targetRps: number; achievedRps: number; dropped: number; droppedRps: number; errorRate: number };
  perNode: NodeTiming[];
  perNodeComplete: boolean; // false: a service could not be read, so nobody may be called the slowest
  queues?: QueueResult[];   // absent: the workers could not be checked
}
export type LoadReply = LoadResult | { stopped: true } | { error?: string; ok?: false; errors?: Problem[] };

export interface Problem { nodeId?: string; message: string }
export type CompileResult = { ok: true; output: { compose: string } } | { ok: false; errors: Problem[] };
export type RunResult = { runId: string; state: string } | { ok: false; errors: Problem[] };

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
  compile: (graph: Graph) =>
    jsonFetch<CompileResult>('/api/compile', { method: 'POST', body: JSON.stringify({ graph }) }),
  run: (graph: Graph) =>
    jsonFetch<RunResult>('/api/run', { method: 'POST', body: JSON.stringify({ graph }) }),
  runs: () => jsonFetch<ActiveRun[]>('/api/runs'),
  status: (runId: string) => jsonFetch<RunStatus>(`/api/status/${runId}`),
  stop: (runId: string) =>
    jsonFetch<{ runId: string; state: string; error?: string }>('/api/stop', { method: 'POST', body: JSON.stringify({ runId }) }),
  logs: (runId: string) => jsonFetch<{ runId: string; entries: LogEntry[] }>(`/api/logs/${runId}`),
  load: (runId: string, durationSec: number, targets: LoadTarget[]) =>
    jsonFetch<LoadReply>(`/api/load/${runId}`, { method: 'POST', body: JSON.stringify({ durationSec, targets }) }),
  stopLoad: (runId: string) =>
    jsonFetch<{ stopped?: true; error?: string }>(`/api/load/${runId}/stop`, { method: 'POST', body: '{}' }),
};
