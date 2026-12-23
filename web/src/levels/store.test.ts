import { beforeEach, describe, it, expect } from 'vitest';
import type { Level } from '../api.js';
import { emptyDesign } from '../design.js';
import { isOpen, useProgress } from './store.js';

const levels = [0, 1, 2, 3, 4].map((id) => ({ id, chapter: id < 3 ? 'A' : 'B' }) as Level);
const open = (...done: number[]) => levels.filter((l) => isOpen(levels, Object.fromEntries(done.map((id) => [id, { done: true as const }])), l)).map((l) => l.id);
beforeEach(() => { localStorage.clear(); useProgress.setState({ boards: {}, marks: {} }); });

describe('progress', () => {
  it('lets one unsolved level of a chapter be skipped', () => {
    expect(open()).toEqual([0, 1]);
    expect(open(1)).toEqual([0, 1, 2]);
    expect(open(0, 1)).toEqual([0, 1, 2, 3, 4]); // the next chapter opens with one left behind
    expect(open(0, 2)).toEqual([0, 1, 2, 3, 4]);
  });
  it('survives a reload, and leaves out what cannot be read', async () => {
    localStorage.setItem('sydes-levels', JSON.stringify({ version: 1, state: { marks: { 0: { done: true }, 1: 'x' }, boards: { 0: emptyDesign(), 1: { nodes: 3 } } } }));
    await useProgress.persist.rehydrate();
    expect(useProgress.getState().marks).toEqual({ 0: { done: true }, 1: {} });
    expect(Object.keys(useProgress.getState().boards)).toEqual(['0']);
    expect(localStorage.getItem('sydes-graph')).toBeNull();
  });
});
