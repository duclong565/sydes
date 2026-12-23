import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Level } from '../api.js';
import { readSaved, type Design } from '../design.js';

export interface Mark { done?: true; called?: true } // called: named the jammed part before a run that failed
interface Progress {
  boards: Record<number, Design>;
  marks: Record<number, Mark>;
  keep(id: number, board: Design): void;
  mark(id: number, mark: Mark): void;
}

const object = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});

/** Progress in the levels. Kept apart from the free drawing. */
export const useProgress = create<Progress>()(persist((set) => ({
  boards: {},
  marks: {},
  keep: (id, board) => set((s) => ({ boards: { ...s.boards, [id]: board } })),
  mark: (id, mark) => set((s) => ({ marks: { ...s.marks, [id]: { ...s.marks[id], ...mark } } })),
}), {
  name: 'sydes-levels',
  version: 1,
  partialize: ({ boards, marks }) => ({ boards, marks }),
  merge: (raw, current) => {
    const saved = object(raw);
    const boards = Object.entries(object(saved.boards)).flatMap(([id, design]) => { const d = readSaved({ version: 2, state: { design } }); return d ? [[id, d]] : []; });
    const marks = Object.entries(object(saved.marks)).map(([id, m]) => [id, { ...(object(m).done === true ? { done: true } : {}), ...(object(m).called === true ? { called: true } : {}) }]);
    return { ...current, boards: Object.fromEntries(boards), marks: Object.fromEntries(marks) };
  },
}));

/** One unsolved level per chapter may be left behind. */
export const isOpen = (levels: Level[], marks: Record<number, Mark>, level: Level): boolean =>
  [...new Set(levels.map((l) => l.chapter))].every((c) => levels.filter((l) => l.chapter === c && l.id < level.id && !marks[l.id]?.done).length <= 1);
