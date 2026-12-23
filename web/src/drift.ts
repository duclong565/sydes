import type { Graph, NodeConfig } from './design.js';

const DEFAULTS: NodeConfig = { latencyMs: 0, errorRate: 0, msPerKb: 0, concurrency: 0, partitions: 1 };

/** What the containers were built from. Load settings are left out: they are read from the canvas on every load. */
function fingerprint(g: Graph): string {
  const nodes = g.nodes.map((n) => {
    const { loadRate: _rate, loadBodyKb: _body, ...config } = n.config ?? {};
    const set = Object.fromEntries(Object.entries(config).filter(([, v]) => v !== undefined));
    return JSON.stringify([n.id, n.type, n.label, Object.entries({ ...DEFAULTS, ...set }).sort()]);
  });
  const edges = g.edges.map((e) => JSON.stringify([e.source, e.target]));
  return JSON.stringify([g.experimentId, nodes.sort(), edges.sort()]);
}

/** True when the drawing would build a different system from the one that is running. */
export const hasDrifted = (running: Graph, drawing: Graph): boolean => fingerprint(running) !== fingerprint(drawing);
