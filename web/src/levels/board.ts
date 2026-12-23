import type { Brick, Build, Level } from '../api.js';
import { BOARD, GEN, cables, connect, fits, freeSpot, layout, setConfig, type Design, type Graph, type GraphNode, type Place } from '../design.js';

export const keyOf = (id: string): string => id.replace(/-\d+$/, '');
export const brickOf = (level: Level, id: string): Brick | undefined => level.bricks.find((b) => b.key === keyOf(id));
export const left = (d: Design, b: Brick): number => b.count - d.nodes.filter((n) => keyOf(n.id) === b.key).length;
export const spent = (level: Level, d: Design): number => d.nodes.reduce((s, n) => s + (brickOf(level, n.id)?.cost ?? 0), 0);
export function setting(b: Brick): string {
  switch (b.type) {
    case 'lb': return 'Equal shares';
    case 'kafka': return `${b.lanes} lane${b.lanes === 1 ? '' : 's'}`;
    case 'worker': return `${b.latencyMs} ms, 1 at a time`;
    case 'db': return 'Keeps data';
    default: return `${b.latencyMs} ms${b.msPerKb ? ` + ${b.msPerKb} per KB` : ''}, ${b.concurrency} at once`;
  }
}
/** What the level sends into a part, if the traffic is cabled to it. */
export const rateInto = (level: Level, id: string): number => level.sources?.find((s) => id === `${s.brick}-1`)?.rate ?? level.traffic.rate;

/** A brick as a part. Label and settings are those the agent gives it, so live numbers find it. */
function partOf(level: Level, b: Brick, id: string, fed = false): GraphNode {
  const all = { latencyMs: b.latencyMs, concurrency: b.concurrency, msPerKb: b.msPerKb, partitions: b.lanes, loadRate: fed ? rateInto(level, id) : undefined };
  const config = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined));
  return { id, type: b.type, label: b.count > 1 ? `${b.name} ${id.split('-').at(-1)}` : b.name, ...(Object.keys(config).length ? { config } : {}) };
}

export function startBoard(level: Level): Design {
  const { parts, cables: wires } = level.start ?? { parts: [], cables: [] };
  const nodes = parts.map((p) => partOf(level, brickOf(level, p.id)!, p.id, wires.some((c) => c.from === GEN && c.to === p.id)));
  // A worker subscribes, so in a graph its cable points at Kafka.
  const edges = wires.filter((c) => c.from !== GEN).map((c) => (brickOf(level, c.from)?.type === 'kafka' ? { source: c.to, target: c.from } : { source: c.from, target: c.to }));
  const { places, board } = layout(nodes, edges);
  const least = level.bricks.reduce((s, b) => s + b.count, 0) > 8 ? { w: 20, h: 13 } : { w: 16, h: 10 };
  const size = { w: Math.max(least.w, board.w), h: Math.max(least.h, board.h) };
  // The traffic in the middle row leaves room for parts that stand above and below each other.
  const dz = Math.floor((size.h - 2) / 2) - places[GEN]!.z;
  const middle = Object.fromEntries(Object.entries(places).map(([id, p]) => [id, { x: p.x, z: p.z + dz }]));
  const inside = Object.values(middle).every((p) => p.z >= 0 && p.z + 2 <= size.h);
  return { name: level.title, nodes, edges, places: inside ? middle : places, board: size, goal: level.goalMs };
}

/** A board kept from an earlier visit, with today's settings. A brick the level no longer has means starting over. */
export function reopen(level: Level, saved: Design | undefined): Design {
  if (!saved || saved.nodes.some((n) => !brickOf(level, n.id)) || level.bricks.some((b) => left(saved, b) < 0)) return startBoard(level);
  return { ...saved, nodes: saved.nodes.map((n) => partOf(level, brickOf(level, n.id)!, n.id, n.config?.loadRate !== undefined)) };
}

/** Parts that share the work stand below each other, so their cables do not run through one another. */
function beside(level: Level, d: Design, b: Brick): Place | undefined {
  const last = d.nodes.at(-1);
  const at = last && d.places[last.id];
  if (!at || last.type !== b.type || !(keyOf(last.id) === b.key || b.type === 'worker' || (!level.must && d.nodes.some((n) => n.type === 'lb')))) return undefined;
  return [4, -4, 8, -8, 3, -3].map((dz) => ({ x: at.x, z: at.z + dz })).find((p) => fits(d, '', p.x, p.z, b.type, 1));
}

export function put(level: Level, d: Design, b: Brick, at?: Place): Design {
  let board = d.board;
  let place = at ?? beside(level, d, b);
  if (!place) {
    // A long chain gets a longer board, instead of its last brick behind the traffic.
    const end = d.places[d.nodes.at(-1)?.id ?? GEN];
    if (end) board = { ...board, w: Math.max(board.w, Math.min(BOARD.maxW, end.x + 8)) };
    place = freeSpot({ ...d, board }, b.type) ?? undefined;
  }
  if (!place || left(d, b) < 1) return d;
  let i = 1;
  while (d.nodes.some((n) => n.id === `${b.key}-${i}`)) i += 1;
  const id = `${b.key}-${i}`;
  return { ...d, board, nodes: [...d.nodes, partOf(level, b, id)], places: { ...d.places, [id]: place } };
}

export const wire = (level: Level, d: Design, from: string, to: string): Design =>
  from === GEN ? setConfig(d, to, { loadRate: rateInto(level, to) }) : connect(d, from, to);

export const buildOf = (d: Design): Build => ({
  parts: d.nodes.map((n) => ({ id: n.id, brick: keyOf(n.id) })).sort((a, b) => a.id.localeCompare(b.id)),
  cables: cables(d).map(({ from, to }) => ({ from, to })).sort((a, b) => `${a.from} ${a.to}`.localeCompare(`${b.from} ${b.to}`)),
});
export const graphOf = (level: Level, d: Design): Graph => ({ experimentId: `lv_${level.id}`, nodes: d.nodes, edges: d.edges });
