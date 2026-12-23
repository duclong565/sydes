import { slugify } from './slug.js';

export type NodeType = 'service' | 'kafka' | 'worker' | 'db' | 'lb';
export interface NodeConfig { latencyMs?: number; concurrency?: number; errorRate?: number; partitions?: number; loadRate?: number; msPerKb?: number; loadBodyKb?: number }
export interface GraphNode { id: string; type: NodeType; label: string; config?: NodeConfig }
export interface GraphEdge { source: string; target: string }
/** What the agent receives. */
export interface Graph { experimentId: string; nodes: GraphNode[]; edges: GraphEdge[] }

export type PartKind = NodeType | 'gen';
/** The traffic generator is a part on the board only: the graph stores its cables as `loadRate`. */
export const GEN = '@generator';
export interface Place { x: number; z: number }
export interface Design {
  name: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  places: Record<string, Place>;
  board: { w: number; h: number };
  goal: number; // ms
}
/** A cable in the direction the data flows. `dead`: it is in the graph but does nothing. */
export interface Cable { id: string; from: string; to: string; kind: 'request' | 'event' | 'write'; dead?: boolean }

export const KIND_NAME: Record<PartKind, string> = {
  gen: 'Traffic generator', lb: 'Load balancer', service: 'Service', kafka: 'Kafka', worker: 'Worker', db: 'Database',
};
/** Squares a part takes on the board. */
export const SIZE: Record<PartKind, { w: number; d: number }> = {
  gen: { w: 2, d: 2 }, lb: { w: 2, d: 2 }, service: { w: 2, d: 2 }, kafka: { w: 3, d: 2 }, worker: { w: 2, d: 2 }, db: { w: 2, d: 2 },
};
export const BOARD = { minW: 8, minH: 6, maxW: 60, maxH: 40 };
const DEFAULT_GOAL = 100;

export const kindOf = (d: Pick<Design, 'nodes'>, id: string): PartKind | undefined =>
  id === GEN ? 'gen' : d.nodes.find((n) => n.id === id)?.type;
export const labelOf = (d: Pick<Design, 'nodes'>, id: string): string =>
  id === GEN ? KIND_NAME.gen : d.nodes.find((n) => n.id === id)?.label ?? id;

/* ---------- cables ---------- */

const cable = (from: string, to: string, kind: Cable['kind'], dead?: boolean): Cable =>
  ({ id: `${from} ${to}`, from, to, kind, ...(dead ? { dead } : {}) });

export function cables(d: Pick<Design, 'nodes' | 'edges'>): Cable[] {
  const type = new Map(d.nodes.map((n) => [n.id, n.type]));
  return [
    ...d.nodes.filter((n) => n.config?.loadRate !== undefined).map((n) => cable(GEN, n.id, 'request')),
    ...d.edges.map(({ source, target }) => {
      const [a, b] = [type.get(source), type.get(target)];
      if (a === 'worker' && b === 'kafka') return cable(target, source, 'event');
      if (b === 'kafka') return cable(source, target, 'event');
      if (b === 'db') return cable(source, target, 'write', a !== 'worker');
      return cable(source, target, 'request');
    }),
  ];
}

const FEEDS: Record<PartKind, PartKind[]> = { gen: ['lb', 'service'], lb: ['service'], service: ['service', 'kafka'], kafka: ['worker'], worker: ['db'], db: [] };
const WHY: Record<PartKind, string> = {
  gen: 'Send traffic to a service or a load balancer.',
  lb: 'A load balancer sends to services.',
  service: 'A service sends to services or to a queue. Writing to a database is a worker’s job.',
  kafka: 'Only workers can read from a queue.',
  worker: 'A worker can only write to a database.',
  db: 'A database only receives data.',
};

/** Whether these two kinds of parts can be joined. How many cables a part may have is the compiler's rule. */
export function canConnect(d: Pick<Design, 'nodes' | 'edges'>, from: string, to: string): true | string {
  const [a, b] = [kindOf(d, from), kindOf(d, to)];
  if (!a || !b) return 'That part is no longer there.';
  if (from === to) return 'A part cannot send to itself.';
  if (b === 'lb' && a !== 'gen') return 'A balancer goes right after the traffic. Nothing else can send to it.';
  if (!FEEDS[a].includes(b)) return WHY[a];
  return cables(d).some((c) => c.from === from && c.to === to) ? 'These two are already connected.' : true;
}

const setConfig = (d: Design, id: string, patch: NodeConfig): Design => ({
  ...d,
  nodes: d.nodes.map((n) => {
    if (n.id !== id) return n;
    const { config: old, ...rest } = n;
    const config = Object.fromEntries(Object.entries({ ...old, ...patch }).filter(([, v]) => v !== undefined));
    return Object.keys(config).length > 0 ? { ...rest, config } : rest;
  }),
});
export { setConfig };

export function connect(d: Design, from: string, to: string): Design {
  if (from === GEN) return setConfig(d, to, { loadRate: 100 });
  const edge = kindOf(d, from) === 'kafka' ? { source: to, target: from } : { source: from, target: to };
  return { ...d, edges: [...d.edges, edge] };
}

export function cut(d: Design, cableId: string): Design {
  const c = cables(d).find((x) => x.id === cableId);
  if (!c) return d;
  if (c.from === GEN) return setConfig(d, c.to, { loadRate: undefined, loadBodyKb: undefined });
  const same = (e: GraphEdge) => (e.source === c.from && e.target === c.to) || (e.source === c.to && e.target === c.from && c.kind === 'event');
  return { ...d, edges: d.edges.filter((e) => !same(e)) };
}

/* ---------- places ---------- */

const apart = (a: Place, ka: PartKind, b: Place, kb: PartKind, gap = 0): boolean =>
  a.x >= b.x + SIZE[kb].w + gap || b.x >= a.x + SIZE[ka].w + gap || a.z >= b.z + SIZE[kb].d + gap || b.z >= a.z + SIZE[ka].d + gap;

/** Whether part `id` can stand at x, z. Pass `kind` for a part that is not in the design yet. */
export function fits(d: Design, id: string, x: number, z: number, kind = kindOf(d, id), gap = 0): boolean {
  if (!kind || x < 0 || z < 0 || x + SIZE[kind].w > d.board.w || z + SIZE[kind].d > d.board.h) return false;
  return [GEN, ...d.nodes.map((n) => n.id)].every((o) => o === id || !d.places[o] || apart({ x, z }, kind, d.places[o], kindOf(d, o)!, gap));
}

/** Next to the newest part, in the direction the data flows; otherwise the first place with an empty square on every side. */
export function freeSpot(d: Design, kind: PartKind): Place | null {
  const newest = d.nodes.filter((n) => d.places[n.id]).at(-1)?.id ?? GEN;
  const at = d.places[newest];
  const next = at && { x: at.x + SIZE[kindOf(d, newest)!].w + 2, z: at.z };
  if (next && fits(d, '', next.x, next.z, kind, 1)) return next;
  for (let z = 0; z < d.board.h; z++) for (let x = 0; x < d.board.w; x++) if (fits(d, '', x, z, kind, 1)) return { x, z };
  return null;
}

/** The smallest board that still holds every part. */
export const smallest = (d: Pick<Design, 'nodes' | 'places'>): { w: number; h: number } => {
  const at = [GEN, ...d.nodes.map((n) => n.id)].flatMap((id) => (d.places[id] ? [{ ...d.places[id], ...SIZE[kindOf(d, id)!] }] : []));
  return { w: Math.max(BOARD.minW, ...at.map((p) => p.x + p.w)), h: Math.max(BOARD.minH, ...at.map((p) => p.z + p.d)) };
};

/* The changes below give back the same drawing when nothing changes. */
export const moved = (d: Design, id: string, x: number, z: number): Design =>
  kindOf(d, id) && fits(d, id, x, z) ? { ...d, places: { ...d.places, [id]: { x, z } } } : d;
export function without(d: Design, id: string): Design {
  const { [id]: _gone, ...places } = d.places;
  return { ...d, nodes: d.nodes.filter((n) => n.id !== id), edges: d.edges.filter((e) => e.source !== id && e.target !== id), places };
}
export function resized(d: Design, w: number, h: number): Design {
  const least = smallest(d);
  const board = { w: Math.max(least.w, Math.min(BOARD.maxW, Math.round(w))), h: Math.max(least.h, Math.min(BOARD.maxH, Math.round(h))) };
  return board.w === d.board.w && board.h === d.board.h ? d : { ...d, board };
}

/** One column per step of the data flow, parts of the same step below each other. */
export function layout(nodes: GraphNode[], edges: GraphEdge[]): Pick<Design, 'places' | 'board'> {
  const flow = cables({ nodes, edges });
  const step = new Map<string, number>();
  const visiting = new Set<string>();
  // Longest way from a start; a cable that closes a loop is ignored.
  const stepOf = (id: string): number => {
    const known = step.get(id);
    if (known !== undefined) return known;
    visiting.add(id);
    const s = id === GEN ? 0 : 1 + Math.max(0, ...flow.filter((c) => c.to === id && !visiting.has(c.from)).map((c) => stepOf(c.from)));
    visiting.delete(id);
    step.set(id, s);
    return s;
  };
  const kind = (id: string) => kindOf({ nodes }, id)!;
  const columns: string[][] = [];
  for (const id of [GEN, ...nodes.map((n) => n.id)]) (columns[stepOf(id)] ??= []).push(id);

  // Long columns and long rows wrap, so a large design still gives a board one can look at.
  const height = (ids: string[]) => ids.reduce((h, id) => h + SIZE[kind(id)].d + 2, -2);
  const width = (ids: string[]) => Math.max(...ids.map((id) => SIZE[kind(id)].w));
  const stacks = columns.filter(Boolean).flatMap((ids) => {
    const out: string[][] = [[]];
    for (const id of ids) { if (height([...out.at(-1)!, id]) > 20) out.push([]); out.at(-1)!.push(id); }
    return out;
  });
  const rows: string[][][] = [[]];
  let x = 0;
  for (const s of stacks) {
    if (x + width(s) > BOARD.maxW - 2) { rows.push([]); x = 0; }
    rows.at(-1)!.push(s);
    x += width(s) + 2;
  }
  const places: Record<string, Place> = {};
  let top = 1;
  let right = 0;
  for (const row of rows) {
    const tall = Math.max(6, ...row.map(height));
    let left = 1;
    for (const s of row) {
      let z = top + Math.floor((tall - height(s)) / 2);
      for (const id of s) { places[id] = { x: left, z }; z += SIZE[kind(id)].d + 2; }
      left += width(s) + 2;
    }
    right = Math.max(right, left - 1);
    top += tall + 2;
  }
  return { places, board: { w: Math.max(16, right), h: Math.max(8, top - 1) } };
}

/* ---------- in and out ---------- */

export const fromGraph = (g: Graph, goal = DEFAULT_GOAL): Design =>
  ({ name: g.experimentId, nodes: g.nodes, edges: g.edges, goal, ...layout(g.nodes, g.edges) });
export const emptyDesign = (): Design => fromGraph({ experimentId: 'My system', nodes: [], edges: [] });
export const toGraph = (d: Design): Graph => ({ experimentId: slugify(d.name), nodes: d.nodes, edges: d.edges });

export interface LoadTarget { nodeId: string; rate: number; bodyKb?: number }
export const targets = (nodes: GraphNode[]): LoadTarget[] =>
  nodes.flatMap(({ id, type, config }) => {
    const rate = config?.loadRate;
    if ((type !== 'service' && type !== 'lb') || !Number.isInteger(rate) || rate! < 1) return [];
    return [{ nodeId: id, rate: rate!, ...(config?.loadBodyKb ? { bodyKb: config.loadBodyKb } : {}) }];
  });

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const TYPES: string[] = ['service', 'kafka', 'worker', 'db', 'lb'] satisfies NodeType[];

function readNodes(raw: unknown): GraphNode[] | null {
  if (!Array.isArray(raw)) return null;
  const nodes = raw.map((n): GraphNode | null => {
    if (!isObject(n)) return null;
    const { type, label, config } = isObject(n.data) ? n.data : n; // version 1 kept these under `data`
    if (typeof n.id !== 'string' || typeof label !== 'string' || !TYPES.includes(type as string)) return null;
    return { id: n.id, type: type as NodeType, label, ...(isObject(config) ? { config: config as NodeConfig } : {}) };
  });
  return nodes.every((n) => n !== null) ? (nodes as GraphNode[]) : null;
}

/** Reads what an earlier visit saved, any version. null = unusable. Parts and cables matter most, so places are repaired. */
export function readSaved(raw: unknown): Design | null {
  if (!isObject(raw) || !isObject(raw.state)) return null;
  const s = raw.version === 1 ? raw.state : raw.state.design;
  if (!isObject(s) || !Array.isArray(s.edges)) return null;
  const nodes = readNodes(s.nodes);
  if (!nodes) return null;
  const known = new Set(nodes.map((n) => n.id));
  const edges = s.edges.flatMap((e): GraphEdge[] =>
    isObject(e) && known.has(e.source as string) && known.has(e.target as string) ? [{ source: e.source as string, target: e.target as string }] : []);
  const name = typeof s.name === 'string' ? s.name : typeof s.experimentId === 'string' ? s.experimentId : 'My system';
  const fresh = fromGraph({ experimentId: name, nodes, edges }, typeof s.goal === 'number' && s.goal >= 1 ? s.goal : DEFAULT_GOAL);

  const whole = (v: unknown): v is number => Number.isInteger(v);
  const saved: Design = { ...fresh, places: {}, board: { w: 0, h: 0 } };
  if (!isObject(s.places) || !isObject(s.board) || !whole(s.board.w) || !whole(s.board.h)) return fresh;
  for (const id of [GEN, ...known]) {
    const p = s.places[id];
    if (!isObject(p) || !whole(p.x) || !whole(p.z)) return fresh;
    saved.places[id] = { x: p.x, z: p.z };
  }
  saved.board = { w: s.board.w, h: s.board.h };
  return [GEN, ...known].every((id) => fits(saved, id, saved.places[id]!.x, saved.places[id]!.z)) ? saved : fresh;
}
