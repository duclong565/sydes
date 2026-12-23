import type { Brick, Build, Level } from '../api.js';
import { GEN, cables, connect, freeSpot, layout, setConfig, type Design, type Graph, type GraphNode, type Place } from '../design.js';

export const keyOf = (id: string): string => id.replace(/-\d+$/, '');
export const brickOf = (level: Level, id: string): Brick | undefined => level.bricks.find((b) => b.key === keyOf(id));
export const left = (d: Design, b: Brick): number => b.count - d.nodes.filter((n) => keyOf(n.id) === b.key).length;
export const spent = (level: Level, d: Design): number => d.nodes.reduce((s, n) => s + (brickOf(level, n.id)?.cost ?? 0), 0);
export const setting = (b: Brick): string => (b.type === 'lb' ? 'Equal shares' : `${b.latencyMs} ms, ${b.concurrency} at once`);

/** A brick as a part. Label and settings are those the agent gives it, so live numbers find it. */
function partOf(level: Level, b: Brick, id: string, fed = false): GraphNode {
  const config = { ...(b.type === 'service' ? { latencyMs: b.latencyMs, concurrency: b.concurrency } : {}), ...(fed ? { loadRate: level.traffic.rate } : {}) };
  return { id, type: b.type, label: b.count > 1 ? `${b.name} ${id.split('-').at(-1)}` : b.name, ...(Object.keys(config).length ? { config } : {}) };
}

export function startBoard(level: Level): Design {
  const { parts, cables: wires } = level.start ?? { parts: [], cables: [] };
  const nodes = parts.map((p) => partOf(level, brickOf(level, p.id)!, p.id, wires.some((c) => c.from === GEN && c.to === p.id)));
  const edges = wires.filter((c) => c.from !== GEN).map((c) => ({ source: c.from, target: c.to }));
  const { places } = layout(nodes, edges);
  return { name: level.title, nodes, edges, places, board: { w: 16, h: 10 }, goal: level.goalMs };
}

/** A board kept from an earlier visit, with today's settings. A brick the level no longer has means starting over. */
export function reopen(level: Level, saved: Design | undefined): Design {
  if (!saved || saved.nodes.some((n) => !brickOf(level, n.id)) || level.bricks.some((b) => left(saved, b) < 0)) return startBoard(level);
  return { ...saved, nodes: saved.nodes.map((n) => partOf(level, brickOf(level, n.id)!, n.id, n.config?.loadRate !== undefined)) };
}

export function put(level: Level, d: Design, b: Brick, at?: Place): Design {
  const place = at ?? freeSpot(d, b.type);
  if (!place || left(d, b) < 1) return d;
  let i = 1;
  while (d.nodes.some((n) => n.id === `${b.key}-${i}`)) i += 1;
  const id = `${b.key}-${i}`;
  return { ...d, nodes: [...d.nodes, partOf(level, b, id)], places: { ...d.places, [id]: place } };
}

export const wire = (level: Level, d: Design, from: string, to: string): Design =>
  from === GEN ? setConfig(d, to, { loadRate: level.traffic.rate }) : connect(d, from, to);

export const buildOf = (d: Design): Build => ({
  parts: d.nodes.map((n) => ({ id: n.id, brick: keyOf(n.id) })).sort((a, b) => a.id.localeCompare(b.id)),
  cables: cables(d).map(({ from, to }) => ({ from, to })).sort((a, b) => `${a.from} ${a.to}`.localeCompare(`${b.from} ${b.to}`)),
});
export const graphOf = (level: Level, d: Design): Graph => ({ experimentId: `lv_${level.id}`, nodes: d.nodes, edges: d.edges });
