import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { api, type CompileResult } from './api.js';
import type { Graph } from './design.js';
import { useCompile } from './use-compile.js';

const graph = (label: string): Graph => ({ experimentId: 'x', nodes: [{ id: 'a', type: 'service', label }], edges: [] });
const bad = (message: string): CompileResult => ({ ok: false, errors: [{ nodeId: 'a', message }] });
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('useCompile', () => {
  it('asks once, 300 ms after the last change', async () => {
    const spy = vi.spyOn(api, 'compile').mockResolvedValue({ ok: true, output: { compose: 'yml' } });
    const { result, rerender } = renderHook(({ g }) => useCompile(g), { initialProps: { g: graph('A') } });
    await wait(200);
    rerender({ g: graph('B') });
    await wait(299);
    expect(spy).not.toHaveBeenCalled();
    await wait(1);
    expect(spy.mock.calls).toEqual([[graph('B')]]);
    expect(result.current).toEqual({ ok: true, compose: 'yml' });
  });
  it('gives the first problem and its part', async () => {
    vi.spyOn(api, 'compile').mockResolvedValue(bad('A is not connected to anything'));
    const { result } = renderHook(() => useCompile(graph('A')));
    await wait(300);
    expect(result.current).toEqual({ ok: false, message: 'A is not connected to anything', nodeId: 'a' });
  });
  it('ignores an answer about an older drawing', async () => {
    const answers: ((r: CompileResult) => void)[] = [];
    vi.spyOn(api, 'compile').mockImplementation(() => new Promise((r) => { answers.push(r); }));
    const { result, rerender } = renderHook(({ g }) => useCompile(g), { initialProps: { g: graph('A') } });
    await wait(300);
    rerender({ g: graph('B') });
    await wait(300);
    await act(async () => { answers[1]!(bad('new')); });
    await act(async () => { answers[0]!(bad('old')); });
    expect(result.current).toMatchObject({ message: 'new' });
  });
  it('does not ask about an empty board', async () => {
    const spy = vi.spyOn(api, 'compile');
    const { result } = renderHook(() => useCompile({ experimentId: 'x', nodes: [], edges: [] }));
    await wait(1000);
    expect(spy).not.toHaveBeenCalled();
    expect(result.current).toEqual({ ok: false, message: 'Add a part to begin' });
  });
  it('locks Start while the agent is away and asks again until it is back', async () => {
    const spy = vi.spyOn(api, 'compile').mockRejectedValue(new Error('down'));
    const { result } = renderHook(() => useCompile(graph('A')));
    await wait(300);
    expect(result.current).toMatchObject({ ok: false, message: expect.stringMatching(/reach the agent/) });
    spy.mockResolvedValue({ ok: true, output: { compose: 'yml' } });
    await wait(3000);
    expect(result.current.ok).toBe(true);
  });
});
