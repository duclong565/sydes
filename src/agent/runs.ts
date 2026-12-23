import type { RunRecord } from './types.js';

/** In-memory store of experiment runs, keyed by runId. */
export class RunStore {
  private readonly runs = new Map<string, RunRecord>();
  get(id: string): RunRecord | undefined {
    return this.runs.get(id);
  }
  set(rec: RunRecord): void {
    this.runs.set(rec.id, rec);
  }
  /** Runs that may still own containers. A failed run counts: its stack can be half up. */
  active(): RunRecord[] {
    return [...this.runs.values()].filter((r) => r.state !== 'stopped');
  }
  has(id: string): boolean {
    return this.runs.has(id);
  }
}
