import type { Graph } from '../compiler/types.js';
import type { ServiceStatus } from '../engine/controller.js';
import type { K6Result } from '../engine/k6-runner.js';
import type { LoadTarget } from '../compiler/types.js';
import type { QueueResult } from './backlog.js';
import type { NodeTiming } from './node-timing.js';
import type { Sampler } from './sampler.js';
import type { Outcome } from '../levels/types.js';

export type RunState = 'starting' | 'running' | 'error' | 'stopped';

export type LoadResult = K6Result & {
  startedAt: number;
  perNode: NodeTiming[];
  perNodeComplete: boolean; // false: some service could not be read, so nobody may be called the slowest
  queues?: QueueResult[];   // absent: could not be measured
  consumed?: Record<string, number>; // events each worker took; one that could not be read is left out
};
export interface LoadInFlight { startedAt: number; durationSec: number; targets: LoadTarget[] }

export interface RunRecord {
  id: string;
  graph: Graph;
  runDir: string;
  state: RunState;
  error?: string;
  services: ServiceStatus[];
  task?: Promise<void>; // background run promise (await in tests)
  lastLoad?: LoadResult;
  load?: LoadInFlight;      // the load running right now
  loadTask?: Promise<LoadResult | undefined>; // its handler, reads included; undefined = stopped early
  stopLoad?: boolean;       // someone asked for that
  loadStopped?: boolean;    // the latest load was stopped early
  sampler: Sampler;
  ending?: Promise<string | undefined>;  // teardown in progress
  outcome?: Outcome;        // a level run: how it ended
  askedAt?: number;         // when somebody last asked for its status
  levelTask?: Promise<void>; // its load and verdict (await in tests)
  cleanup?: Promise<unknown>; // second teardown, for a stack that was still coming up
}
