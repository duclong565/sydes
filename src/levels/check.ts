import { compile } from '../compiler/index.js';
import type { CompilerError, Graph, LoadConfig } from '../compiler/types.js';
import { TRAFFIC, type Build, type Level } from './types.js';

export type Checked = { ok: true; graph: Graph; load: LoadConfig } | { ok: false; errors: CompilerError[] };

/** Ids of level runs. No design name can turn into one: names never contain an underscore. */
export const runIdOf = (level: Pick<Level, 'id'>): string => `lv_${level.id}`;

const isBuild = (b: unknown): b is Build => {
  const { parts, cables } = (b ?? {}) as Build;
  return Array.isArray(parts) && Array.isArray(cables)
    && parts.every((p) => typeof p?.id === 'string' && typeof p.brick === 'string')
    && cables.every((c) => typeof c?.from === 'string' && typeof c.to === 'string');
};

/** Turns what the player built into a system, using only this level's own settings, or says what is missing. */
export function checkBuild(level: Level, build: unknown): Checked {
  const no = (message: string, nodeId = ''): Checked => ({ ok: false, errors: [{ nodeId, message }] });
  if (!isBuild(build)) return no('This build could not be read');
  const { parts } = build;
  const cables = [...new Map(build.cables.map((c) => [`${c.from}>${c.to}`, c])).values()];
  const bricks = new Map(level.bricks.map((b) => [b.key, b]));

  // The browser only offers what the level has; this is for anything else that calls the agent.
  for (const [i, p] of parts.entries()) {
    const brick = bricks.get(p.brick);
    if (!brick || !new RegExp(`^${brick.key}-[1-9]\\d?$`).test(p.id) || parts.findIndex((o) => o.id === p.id) !== i) return no(`"${p.id}" is not a brick of this level`);
    if (parts.filter((o) => o.brick === p.brick).length > brick.count) return no(`This level has only ${brick.count} of ${brick.name}`);
  }
  if (cables.some((c) => (c.from !== TRAFFIC && !parts.some((p) => p.id === c.from)) || !parts.some((p) => p.id === c.to))) return no('A cable leads to a part that is not on the board');

  const brickOf = (id: string) => bricks.get(parts.find((p) => p.id === id)!.brick)!;
  const label = (id: string) => (brickOf(id).count > 1 ? `${brickOf(id).name} ${id.split('-').at(-1)}` : brickOf(id).name);
  const next = (id: string) => cables.filter((c) => c.from === id).map((c) => c.to);

  if (parts.length === 0) return no('Put a brick on the board');
  const entry = next(TRAFFIC);
  if (entry.length === 0) return no('Pull a cable from the traffic to a brick');
  if (entry.length > 1) return no('The traffic has one cable in this level. Cut the other one');
  const reached = new Set<string>();
  const visit = (id: string) => { if (!reached.has(id)) { reached.add(id); next(id).forEach(visit); } };
  visit(entry[0]!);
  const loose = parts.find((p) => !reached.has(p.id));
  if (loose) return no(`${label(loose.id)} gets no traffic. Connect it or take it off`, loose.id);
  if (level.maxParts && parts.length > level.maxParts) return no(`Use at most ${level.maxParts} ${level.maxParts === 1 ? 'brick' : 'bricks'}`);
  const cost = parts.reduce((s, p) => s + (bricks.get(p.brick)!.cost ?? 0), 0);
  if (level.budget && cost > level.budget) return no(`This costs ${cost}. The budget is ${level.budget}`);

  const graph: Graph = {
    experimentId: runIdOf(level),
    nodes: parts.map((p) => {
      const { type, latencyMs, concurrency } = brickOf(p.id);
      const load = p.id === entry[0] ? { loadRate: level.traffic.rate } : {};
      return { id: p.id, type, label: label(p.id), config: { ...(type === 'service' ? { latencyMs, concurrency } : {}), ...load } };
    }),
    edges: cables.filter((c) => c.from !== TRAFFIC).map((c) => ({ source: c.from, target: c.to })),
  };
  const load: LoadConfig = { durationSec: level.traffic.durationSec, targets: [{ nodeId: entry[0]!, rate: level.traffic.rate }], perSecond: true };
  const compiled = compile(graph, load);
  if (!compiled.ok) return compiled;

  // Counting what each part did would not catch one branch that skips a step, so look at every way through.
  for (const group of level.must ?? []) {
    const skips = (id: string): boolean => !group.includes(brickOf(id).key) && (next(id).length === 0 || next(id).some(skips));
    if (skips(entry[0]!)) return no(`Not every request passes ${bricks.get(group[0]!)!.name}`);
  }
  return { ok: true, graph, load };
}
