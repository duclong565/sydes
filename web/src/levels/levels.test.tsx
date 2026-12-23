import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { BoardEvents, BoardScene } from '../board/board.js';
import type { Level, Outcome } from '../api.js';
import { GEN, emptyDesign, fromGraph } from '../design.js';
import { useDesign } from '../store.js';
import { useProgress } from './store.js';

const board = vi.hoisted(() => ({ scene: null as unknown, on: null as unknown, parties: 0 }));
vi.mock('../board/board.js', () => ({
  Board: class { constructor(_h: unknown, on: unknown) { board.on = on; } show(s: unknown) { board.scene = s; } celebrate() { board.parties += 1; } tool() {} view() {} take() {} dispose() {} },
}));
vi.mock('../board/models.js', () => ({ pictures: () => ({}), CABLE_COLOR: {}, PART_COLOR: {} }));
const { Root } = await import('../Root.js');
const scene = () => board.scene as BoardScene;
const on = () => board.on as BoardEvents;

const chapter = 'Hold the rush';
const service = (key: string, name: string, latencyMs: number, concurrency: number) => ({ key, type: 'service' as const, name, latencyMs, concurrency, count: 1 });
const levels: Level[] = [
  { id: 0, chapter, title: 'First order', story: 'A lunch place.', traffic: { rate: 50, durationSec: 10 }, goalMs: 100, maxParts: 1, hints: ['a', 'b', 'c'],
    start: { parts: [{ id: 'slow-1', brick: 'slow' }], cables: [{ from: GEN, to: 'slow-1' }] }, bricks: [service('slow', 'Slow menu', 300, 30), service('quick', 'Quick menu', 40, 8)] },
  { id: 1, chapter, title: 'Doors open', story: 'Tickets.', traffic: { rate: 150, durationSec: 10 }, goalMs: 80, maxParts: 3, hints: ['one', 'two', 'three'], bricks: [service('desk', 'Desk', 40, 4), service('hall', 'Hall', 150, 18)] },
  { id: 2, chapter, title: 'Equal shares', story: 'Resale.', traffic: { rate: 240, durationSec: 10 }, goalMs: 80, hints: [], bricks: [service('big', 'Big', 40, 8)] },
];
const FULL: Outcome = { result: 'failed', avgMs: 77, refused: 0.35, jam: { nodeId: 'desk-1', perSec: 150, refusedPerSec: 52, ownMs: 41, waitMs: 0 } };
const PASSED: Outcome = { result: 'passed', avgMs: 41, refused: 0 };

let replies: Record<string, unknown>;
let sent: string[];
class MockWS { onmessage = null; onclose = null; close() {} }
const show = (hash: string, over: Record<string, unknown> = {}) => {
  Object.assign(replies, over);
  location.hash = hash;
  return render(<Root />);
};
const end = (outcome: Outcome) => ({ '/api/status/': { state: 'running', services: [], outcome } });
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const press = async (name: string | RegExp) => { const b = await button(name); await waitFor(() => expect(b).not.toBeDisabled()); await act(async () => { fireEvent.click(b); }); };
const goTo = (hash: string) => act(async () => { location.hash = hash; window.dispatchEvent(new HashChangeEvent('hashchange')); });
const say = () => document.querySelector('.say')?.textContent;

beforeEach(() => {
  localStorage.clear();
  sent = [];
  board.parties = 0;
  vi.stubGlobal('WebSocket', MockWS);
  useProgress.setState({ boards: {}, marks: {}, failed: {} });
  useDesign.setState({ design: emptyDesign(), selected: null, past: [], future: [] });
  replies = {
    '/api/levels': levels, '/api/runs': [], '/api/examples': [], '/api/compile': { ok: true, output: { compose: '' } }, '/api/stop': { state: 'stopped' }, '/api/status/': { state: 'starting', services: [] },
    '/api/levels/0/check': { ok: true }, '/api/levels/1/check': { ok: true }, '/api/levels/0/run': { runId: 'lv_0', state: 'starting' }, '/api/levels/1/run': { runId: 'lv_1', state: 'starting' },
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = Object.keys(replies).filter((p) => url.startsWith(p)).sort((a, b) => b.length - a.length)[0]!;
    if (init?.method === 'POST' && !url.endsWith('/check')) sent.push(`${url} ${String(init.body)}`);
    return new Response(JSON.stringify(replies[path]));
  }));
});
afterEach(() => { cleanup(); location.hash = ''; });

describe('the list of levels', () => {
  it('opens a level when at most one before it is unsolved', async () => {
    show('#levels');
    expect(await button(/First order/)).not.toBeDisabled();
    expect(await button(/Doors open/)).not.toBeDisabled();
    expect(await button(/Equal shares/)).toBeDisabled();
    await press(/First order/);
    expect(location.hash).toBe('#level-0');
  });
  it('does not open a closed level by its address', async () => {
    show('#level-2');
    expect(await button(/Equal shares/)).toBeDisabled();
  });
  it('has a last word when everything is solved', async () => {
    useProgress.setState({ marks: Object.fromEntries(levels.map((l) => [l.id, { done: true }])) });
    show('#levels');
    expect(await screen.findByText(/You solved all \d+ levels/)).toBeInTheDocument();
  });
  it('leaves a run of another tab alone', async () => {
    show('#levels', { '/api/runs': [{ runId: 'lv_1', state: 'running', graph: levels[0] }] });
    await button(/First order/);
    expect(sent).toEqual([]);
  });
  it('takes over what another tab solved, instead of writing over it', async () => {
    show('#levels');
    expect(await button(/Equal shares/)).toBeDisabled();
    localStorage.setItem('sydes-levels', JSON.stringify({ version: 1, state: { marks: { 0: { done: true } }, boards: {} } }));
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'sydes-levels' })); });
    await waitFor(() => expect(screen.getByRole('button', { name: /Equal shares/ })).not.toBeDisabled());
  });
  it('says so when the agent is away', async () => {
    show('#levels', { '/api/levels': undefined });
    expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument();
  });
});

describe('level 0', () => {
  it('leads from the slow menu to the quick one', async () => {
    show('#level-0', end({ result: 'failed', avgMs: 301, refused: 0, jam: { nodeId: 'slow-1', perSec: 50, refusedPerSec: 0, ownMs: 301, waitMs: 0 } }));
    await waitFor(() => expect(say()).toMatch(/Press Run it/));
    await press('Run it');
    expect(await screen.findByText('301 ms. The goal is under 100')).toBeInTheDocument();
    expect(screen.getByText('Slow menu keeps every request for 301 ms.')).toBeInTheDocument();
    expect(say()).toMatch(/Too slow/);
    expect(scene().parts.find((p) => p.id === 'slow-1')!.lamp).toBe('bad');
    act(() => on().select('slow-1'));
    await press('Remove part');
    expect(say()).toMatch(/Drag Quick menu/);
    Object.assign(replies, { '/api/levels/0/check': { ok: false, errors: [{ message: 'Pull a cable from the traffic to a brick' }] } });
    await press(/^Quick menu/);
    expect(await screen.findByText('Pull a cable from the traffic to a brick')).toBeInTheDocument();
    expect(say()).toMatch(/white plug/);
    Object.assign(replies, { '/api/levels/0/check': { ok: true } }, end(PASSED));
    act(() => on().connect(GEN, 'quick-1'));
    await waitFor(() => expect(say()).toMatch(/Run it again/));
    await press('Run it');
    expect(await screen.findByText('Solved')).toBeInTheDocument();
    expect(board.parties).toBe(1);
    expect(useProgress.getState().marks[0]).toEqual({ done: true });
    expect(screen.queryByText('Call it')).toBeNull();
    await press('Next level');
    expect(location.hash).toBe('#level-1');
  });
});

describe('a run', () => {
  const one = async (over: Record<string, unknown> = {}) => {
    show('#level-1', over);
    await press(/^Desk/);
    act(() => on().connect(GEN, 'desk-1'));
  };
  it('sends the bricks only, says what was full, and remembers a right call once', async () => {
    await one(end(FULL));
    expect(await button('Desk')).toBeDisabled(); // nothing to guess with one kind
    await press(/^Hall/);
    act(() => on().connect('desk-1', 'hall-1'));
    await press('Desk');
    await press('Run it');
    expect(await screen.findByText('Desk was full')).toBeInTheDocument();
    expect(screen.getByText('150 requests came in each second. It turned away 52 of them.')).toBeInTheDocument();
    expect(screen.getByText('You called it: Desk.')).toBeInTheDocument();
    expect(sent.find((s) => s.includes('/run '))).toBe(`/api/levels/1/run ${JSON.stringify({ build: { parts: [{ id: 'desk-1', brick: 'desk' }, { id: 'hall-1', brick: 'hall' }], cables: [{ from: GEN, to: 'desk-1' }, { from: 'desk-1', to: 'hall-1' }] } })}`);
    expect(useProgress.getState().marks[1]).toEqual({ called: true });
    expect(screen.getByRole('button', { name: 'Desk' })).toBeDisabled(); // the answer is known now
    await goTo('#levels');
    await goTo('#level-1');
    expect(await button('Desk')).toBeDisabled(); // also on the next visit
  });
  it('says how long requests kept their place, when that is what filled it', async () => {
    await one(end({ ...FULL, jam: { ...FULL.jam!, waitMs: 254 } }));
    await press(/^Hall/);
    act(() => on().connect('desk-1', 'hall-1'));
    await press('Run it');
    expect(await screen.findByText(/kept its place for 295 ms, and 254 ms of that was waiting for Hall\./)).toBeInTheDocument();
  });
  it('keeps the last numbers in sight after a change', async () => {
    await one(end(FULL));
    await press('Run it');
    await screen.findByText('Desk was full');
    act(() => on().select('desk-1'));
    await press('Remove part');
    expect(await screen.findByText('Last run: 77 ms, 35% refused')).toBeInTheDocument();
    expect(screen.queryByText('Desk was full')).toBeNull();
  });
  it('does not count when it could not be measured', async () => {
    await one(end({ result: 'unclear', avgMs: 90, refused: 0.1 }));
    await press('Run it');
    expect(await screen.findByText(/too busy to measure this fairly/)).toBeInTheDocument();
    expect(screen.getAllByLabelText('Not measured yet')).toHaveLength(2);
    expect(useProgress.getState().marks).toEqual({});
  });
  it('shows what Docker said when it did not start', async () => {
    await one({ '/api/status/': { state: 'error', services: [], error: 'Docker is not running' } });
    await press('Run it');
    expect(await screen.findByText('Docker is not running')).toBeInTheDocument();
    expect(await button('Run it')).not.toBeDisabled();
  });
  it('can be stopped, and changes wait until then', async () => {
    await one();
    await press('Run it');
    await button('Stop');
    act(() => on().remove('desk-1'));
    expect(scene().parts).toHaveLength(2);
    expect(on().may(GEN, 'desk-1')).toMatch(/Wait until this run is over/);
    act(() => on().move('desk-1', 9, 6));
    expect(scene().parts[1]).toMatchObject({ x: 9, z: 6 });
    await waitFor(() => expect(sent.some((s) => s.includes('/run '))).toBe(true));
    await press('Stop');
    await waitFor(() => expect(sent.at(-1)).toBe('/api/stop {"runId":"lv_1"}'));
    expect(await button('Run it')).not.toBeDisabled();
  });
  it('is cleaned up when the person leaves', async () => {
    await one();
    await press('Run it');
    await waitFor(() => expect(sent.some((s) => s.includes('/run '))).toBe(true));
    await goTo('#levels');
    await waitFor(() => expect(sent.at(-1)).toBe('/api/stop {"runId":"lv_1"}'));
  });
  it('asks before it stops the person’s own system', async () => {
    await one();
    Object.assign(replies, { '/api/runs': [{ runId: 'mine', state: 'running', graph: levels[0] }] });
    await press('Run it');
    expect(await screen.findByText(/Stop mine and run this level/)).toBeInTheDocument();
    expect(sent).toEqual([]);
    await press('Stop it and run the level');
    await waitFor(() => expect(sent.map((s) => s.split(' ')[0])).toEqual(['/api/stop', '/api/levels/1/run']));
  });
  it('allows one cable from the traffic, and never touches the free drawing', async () => {
    const mine = fromGraph({ experimentId: 'mine', nodes: [{ id: 'a', type: 'service', label: 'A' }], edges: [] });
    useDesign.setState({ design: mine });
    await one();
    await press(/^Hall/);
    expect(on().may(GEN, 'hall-1')).toMatch(/one cable/);
    expect(on().may('desk-1', 'hall-1')).toBe(true);
    expect(useDesign.getState().design).toBe(mine);
  });
});

describe('free building', () => {
  it('does not take a level for the person’s own run', async () => {
    show('', { '/api/runs': [{ runId: 'lv_1', state: 'running', graph: { experimentId: 'lv_1', nodes: [{ id: 'desk-1', type: 'service', label: 'Desk' }], edges: [] } }] });
    expect(await screen.findByText('Not running')).toBeInTheDocument();
    expect(useDesign.getState().design.nodes).toEqual([]);
  });
});
