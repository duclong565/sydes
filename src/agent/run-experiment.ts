import type { ExperimentController, CompilerOutput } from '../engine/controller.js';
import type { RunRecord } from './types.js';

/** Background task: bring the stack up, updating the record's state. */
export async function runExperiment(controller: ExperimentController, rec: RunRecord, output: CompilerOutput): Promise<void> {
  // Stop can arrive while the stack is still coming up; it has the last word.
  const stopped = () => rec.state === 'stopped' || rec.ending !== undefined;
  try {
    await controller.preflight(output);
    if (stopped()) return;
    await controller.up(rec.id);
    const services = await controller.status(rec.id);
    if (stopped()) return;
    rec.services = services;
    rec.state = 'running';
  } catch (err) {
    if (stopped()) return;
    rec.state = 'error';
    rec.error = err instanceof Error ? err.message : String(err);
  }
}
