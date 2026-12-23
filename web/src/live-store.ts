import { create } from 'zustand';
import type { Graph, LoadTarget } from './design.js';
import { facts, rates, type Live, type Now, type Reading } from './live.js';

export type Point = [time: number, value: number | null];
const KEEP = 61_000;
export const STALE = 5_000;

interface LiveState {
  now: Now;                         // only parts with a reading from the last 5 s
  history: Record<string, Point[]>; // the leading number of each part, 60 s
  marks: number[];                  // when the system was restarted
  push(graph: Graph, frame: Reading[], load: LoadTarget[], time: number): void;
  /** Call every second: forgets what is too old to show. */
  tick(time: number): void;
  mark(time: number): void;
  reset(): void;
}

const answered = (r: Reading): boolean => [r.inFlight, r.consumed, r.published, r.writes].some((v) => v !== undefined);

/** Ends the line of every part that is no longer in `now`. */
function gaps(history: LiveState['history'], now: Now, time: number): LiveState['history'] {
  return Object.fromEntries(Object.entries(history).map(([id, h]) => [id, !now[id] && h.at(-1)?.[1] != null ? [...h, [time, null] as Point] : h]));
}

export const useLive = create<LiveState>((set, get) => ({
  now: {},
  history: {},
  marks: [],
  push: (graph, frame, load, time) => {
    const { now: old, history, marks } = get();
    const now: Now = { ...old };
    const fresh = new Set<string>();
    for (const reading of frame) {
      const id = reading.nodeId;
      const isLb = graph.nodes.find((n) => n.id === id)?.type === 'lb';
      if (!id || old[id]?.reading.at === reading.at || !(answered(reading) || isLb)) continue;
      now[id] = { reading, rates: rates(old[id]?.reading, reading), seenAt: time } satisfies Live;
      fresh.add(id);
    }
    if (fresh.size === 0) return;
    const next = { ...history };
    for (const id of fresh) {
      next[id] = [...(history[id] ?? []), [time, facts(graph, id, now, load).value] as Point].filter(([t]) => t > time - KEEP);
    }
    set({ now, history: next, marks: marks.filter((t) => t > time - KEEP) });
  },
  tick: (time) => {
    const { now: old, history } = get();
    const now = Object.fromEntries(Object.entries(old).filter(([, l]) => l && time - l.seenAt < STALE));
    if (Object.keys(now).length < Object.keys(old).length) set({ now, history: gaps(history, now, time) });
  },
  mark: (time) => set((s) => ({ now: {}, history: gaps(s.history, {}, time), marks: [...s.marks, time] })),
  reset: () => set({ now: {}, history: {}, marks: [] }),
}));
