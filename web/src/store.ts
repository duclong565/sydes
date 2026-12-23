import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  BOARD, GEN, KIND_NAME, connect, cut, emptyDesign, fits, freeSpot, kindOf, readSaved, setConfig, smallest,
  type Design, type Graph, type NodeConfig, type NodeType, type Place,
} from './design.js';
import { slugify } from './slug.js';

const START: Record<NodeType, NodeConfig | undefined> = {
  service: { latencyMs: 20, errorRate: 0 }, worker: { latencyMs: 2, errorRate: 0 }, kafka: { partitions: 1 }, db: undefined, lb: undefined,
};
const HISTORY = 60;

interface DesignState {
  design: Design;
  selected: string | null; // a part or a cable
  past: Design[];
  future: Design[];
  unreadable: boolean; // the drawing saved earlier could not be opened
  /** Every change goes through here. Changes with the same key in quick succession undo as one. */
  edit(change: (d: Design) => Design, key?: string): void;
  undo(): void;
  redo(): void;
  select(id: string | null): void;
  open(design: Design): void;
  /** Back to what is running. Traffic settings and places are not part of a run, so they stay. */
  restore(running: Graph): void;
  add(type: NodeType, at?: Place): void;
  remove(id: string): void;
  move(id: string, x: number, z: number): void;
  rename(id: string, label: string): void;
  config(id: string, patch: NodeConfig): void;
  connect(from: string, to: string): void;
  cut(cableId: string): void;
  resize(w: number, h: number): void;
}

/** Places `id` near the front of the board, which grows when it is full. */
function place(d: Design, id: string, type: NodeType): Design {
  for (let board = d.board; ; board = board.w < BOARD.maxW ? { ...board, w: board.w + 4 } : { ...board, h: board.h + 4 }) {
    const at = freeSpot({ ...d, board }, type);
    if (at) return { ...d, board, places: { ...d.places, [id]: at } };
  }
}

let markUnreadable = () => {};

export const useDesign = create<DesignState>()(persist((set, get) => {
  markUnreadable = () => set({ unreadable: true });
  let last = { key: '', at: 0 };
  const edit: DesignState['edit'] = (change, key = '') => {
    const { design, past } = get();
    const next = change(design);
    if (next === design) return;
    const merge = key !== '' && key === last.key && Date.now() - last.at < 1000;
    last = { key, at: Date.now() };
    set({ design: next, future: [], ...(merge ? {} : { past: [...past, design].slice(-HISTORY) }) });
  };
  const travel = (from: 'past' | 'future', to: 'past' | 'future') => {
    const s = get();
    const design = s[from].at(-1);
    if (!design) return;
    last = { key: '', at: 0 };
    const alive = s.selected && (s.selected === GEN || design.nodes.some((n) => n.id === s.selected));
    set({ design, [from]: s[from].slice(0, -1), [to]: [...s[to], s.design], selected: alive ? s.selected : null } as Partial<DesignState>);
  };
  return {
    design: emptyDesign(),
    selected: null,
    past: [],
    future: [],
    unreadable: false,
    edit,
    undo: () => travel('past', 'future'),
    redo: () => travel('future', 'past'),
    select: (selected) => set({ selected }),
    open: (design) => { edit(() => design); set({ selected: null }); },
    restore: (running) => {
      edit((d) => {
        const load = (id: string) => {
          const now = d.nodes.find((n) => n.id === id);
          return now && { loadRate: now.config?.loadRate, loadBodyKb: now.config?.loadBodyKb };
        };
        let next: Design = { ...d, name: slugify(d.name) === running.experimentId ? d.name : running.experimentId, nodes: running.nodes, edges: running.edges, places: { [GEN]: d.places[GEN]! } };
        for (const n of running.nodes) {
          const p = d.places[n.id];
          next = p ? { ...next, places: { ...next.places, [n.id]: p } } : next;
          const kept = load(n.id);
          if (kept) next = setConfig(next, n.id, kept);
        }
        for (const n of running.nodes) if (!next.places[n.id]) next = place(next, n.id, n.type);
        return next;
      });
      set({ selected: null });
    },
    add: (type, at) => {
      const { nodes } = get().design;
      // Random, not counted: a removed part's number would come back with its live numbers and history.
      const id = `n${Math.random().toString(36).slice(2, 10)}`;
      const used = new Set(nodes.map((n) => slugify(n.label)));
      let k = 1;
      while (used.has(slugify(`${KIND_NAME[type]} ${k}`))) k += 1;
      const config = START[type];
      edit((d) => {
        const next = { ...d, nodes: [...d.nodes, { id, type, label: `${KIND_NAME[type]} ${k}`, ...(config ? { config } : {}) }] };
        return at ? { ...next, places: { ...d.places, [id]: at } } : place(next, id, type);
      });
      set({ selected: id });
    },
    remove: (id) => {
      if (id === GEN) return;
      edit((d) => {
        const { [id]: _gone, ...places } = d.places;
        return { ...d, nodes: d.nodes.filter((n) => n.id !== id), edges: d.edges.filter((e) => e.source !== id && e.target !== id), places };
      });
      set({ selected: null });
    },
    move: (id, x, z) => edit((d) => (kindOf(d, id) && fits(d, id, x, z) ? { ...d, places: { ...d.places, [id]: { x, z } } } : d)),
    rename: (id, label) => edit((d) => ({ ...d, nodes: d.nodes.map((n) => (n.id === id ? { ...n, label } : n)) }), `name ${id}`),
    config: (id, patch) => edit((d) => setConfig(d, id, patch), `${Object.keys(patch).join()} ${id}`),
    connect: (from, to) => edit((d) => connect(d, from, to)),
    cut: (cableId) => { edit((d) => cut(d, cableId)); set({ selected: null }); },
    resize: (w, h) => edit((d) => {
      const least = smallest(d);
      const board = { w: Math.max(least.w, Math.min(BOARD.maxW, Math.round(w))), h: Math.max(least.h, Math.min(BOARD.maxH, Math.round(h))) };
      return board.w === d.board.w && board.h === d.board.h ? d : { ...d, board };
    }, 'board'),
  };
}, {
  name: 'sydes-graph',
  version: 2,
  partialize: ({ design }) => ({ design }),
  migrate: (state, version) => ({ design: readSaved({ version, state }) }),
  merge: (saved, current) => {
    if (saved === undefined) return current;
    const design = readSaved({ version: 2, state: saved });
    return design ? { ...current, design, unreadable: false } : { ...current, unreadable: true };
  },
  onRehydrateStorage: () => (_state, error) => { if (error) markUnreadable(); },
}));
