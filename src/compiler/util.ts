import type { CompilerError, GraphNode } from './types.js';

/** The two rules both Go images enforce at boot; checked here so the message names the part. */
export function simErrors(node: GraphNode): CompilerError[] {
  const { latencyMs: ms, errorRate: rate } = node.config ?? {};
  const errors: CompilerError[] = [];
  if (ms !== undefined && !(Number.isInteger(ms) && ms >= 0)) errors.push({ nodeId: node.id, message: `${node.label}: time must be a whole number of ms, 0 or more` });
  if (rate !== undefined && !(typeof rate === 'number' && rate >= 0 && rate <= 1)) errors.push({ nodeId: node.id, message: `${node.label}: failures must be between 0% and 100%` });
  return errors;
}

export function slugify(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
