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
  const sources = level.sources ?? [{ brick: '', ...level.traffic }];
  const feeds = sources.map((s) => (s.brick ? `${s.brick}-1` : entry[0]!));
  if (level.sources) {
    const missed = level.sources.find((s) => !entry.includes(`${s.brick}-1`));
    if (missed) return no(`The traffic has to reach ${bricks.get(missed.brick)!.name}`);
    const extra = entry.find((id) => !feeds.includes(id));
    if (extra) return no(`The traffic does not go to ${label(extra)} in this level`, extra);
  } else if (entry.length > 1) return no('The traffic has one cable in this level. Cut the other one');
  const reached = new Set<string>();
  const visit = (id: string) => { if (!reached.has(id)) { reached.add(id); next(id).forEach(visit); } };
  entry.forEach(visit);
  const loose = parts.find((p) => !reached.has(p.id));
  if (loose) return no(`${label(loose.id)} gets no traffic. Connect it or take it off`, loose.id);
  if (level.maxParts && parts.length > level.maxParts) return no(`Use at most ${level.maxParts} ${level.maxParts === 1 ? 'brick' : 'bricks'}`);
  // In the graph a worker's cable points at Kafka, so these would turn into something the compiler allows.
  const wrong = cables.find((c) => c.from !== TRAFFIC && ((brickOf(c.from).type === 'kafka' && brickOf(c.to).type !== 'worker') || (brickOf(c.from).type === 'worker' && brickOf(c.to).type !== 'db')));
  if (wrong) return no(`${label(wrong.from)} cannot send to ${label(wrong.to)}`, wrong.from);
  // The service image ignores its database, so this cable would pass `must` with nothing written.
  const idle = cables.find((c) => c.from !== TRAFFIC && brickOf(c.from).type === 'service' && brickOf(c.to).type === 'db');
  if (idle) return no(`Only a worker writes to ${label(idle.to)}. Take the cable from ${label(idle.from)} off`, idle.from);
  const cost = parts.reduce((s, p) => s + (bricks.get(p.brick)!.cost ?? 0), 0);
  if (level.budget && cost > level.budget) return no(`This costs ${cost}. The budget is ${level.budget}`);

  const graph: Graph = {
    experimentId: runIdOf(level),
    nodes: parts.map((p) => {
      const { type, latencyMs, concurrency, msPerKb, lanes } = brickOf(p.id);
      const loadRate = sources[feeds.indexOf(p.id)]?.rate;
      const config = Object.fromEntries(Object.entries({ latencyMs, concurrency, msPerKb, partitions: lanes, loadRate }).filter(([, v]) => v !== undefined));
      return { id: p.id, type, label: label(p.id), config };
    }),
    // A worker subscribes, so in the graph its cable points at Kafka.
    edges: cables.filter((c) => c.from !== TRAFFIC).map((c) => (brickOf(c.from).type === 'kafka' ? { source: c.to, target: c.from } : { source: c.from, target: c.to })),
  };
  const load: LoadConfig = { durationSec: level.traffic.durationSec, targets: sources.map(({ rate, bodyKb, mayFail }, i) => ({ nodeId: feeds[i]!, rate, ...(bodyKb ? { bodyKb } : {}), ...(mayFail ? { aside: true as const } : {}) })), perSecond: true };
  const compiled = compile(graph, load);
  if (!compiled.ok) return compiled;

  // A service sends every request down all of its cables; a balancer and Kafka send each one down a single cable.
  for (const group of level.must ?? []) {
    const skips = (id: string): boolean => {
      if (group.includes(brickOf(id).key)) return false;
      const to = next(id);
      return to.length === 0 || (brickOf(id).type === 'service' ? to.every(skips) : to.some(skips));
    };
    if (entry.some(skips)) return no(`Not every request passes ${group.map((k) => bricks.get(k)!.name).join(' or ')}`);
  }
  return { ok: true, graph, load };
}
