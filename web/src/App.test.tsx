import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { BoardEvents, BoardScene } from './board/board.js';
import { GEN, emptyDesign, fromGraph, type Graph } from './design.js';
import { useLive } from './live-store.js';
import { useDesign } from './store.js';

// jsdom has no WebGL, so the drawing itself is replaced; the browser check covers it.
const board = vi.hoisted(() => ({ scene: null as unknown, on: null as unknown, parties: 0, broken: false }));
vi.mock('./board/board.js', () => ({
  Board: class {
    constructor(_host: unknown, on: unknown) { if (board.broken) throw new Error('no WebGL'); board.on = on; }
    show(scene: unknown) { board.scene = scene; }
    celebrate() { board.parties += 1; }
    tool() {} view() {} take() {} dispose() {}
  },
}));
vi.mock('./board/models.js', () => ({ pictures: () => ({}), CABLE_COLOR: {}, PART_COLOR: {} }));
const { App } = await import('./App.js');
const scene = () => board.scene as BoardScene;
const on = () => board.on as BoardEvents;

class MockWS { static last: MockWS; onmessage?: (e: { data: string }) => void; onclose?: () => void; constructor() { MockWS.last = this; } close() {} }
const saga: Graph = {
  experimentId: 'saga',
  nodes: [
    { id: 'o', type: 'service', label: 'Order', config: { latencyMs: 20, loadRate: 100 } }, { id: 'k', type: 'kafka', label: 'Events' },
    { id: 'p', type: 'worker', label: 'Payment', config: { latencyMs: 5 } },
  ],
  edges: [{ source: 'o', target: 'k' }, { source: 'p', target: 'k' }],
};
const services = saga.nodes.map((n) => ({ name: `sds-saga-${n.label.toLowerCase()}-1`, state: 'running', health: 'healthy' }));
const result = (over: object = {}) => ({
  startedAt: 1, perNode: [{ nodeId: 'o', requests: 900, avgMs: 22, ownMs: 21, ok: 900, failedOwn: 0, failedCall: 0, failedPublish: 0, refused: 0 }], perNodeComplete: true, queues: [{ nodeId: 'k', published: 900, grew: 0, behind: false }],
  perTarget: [{ slug: 'order', targetRps: 100, achievedRps: 90, requests: 900, dropped: 100, droppedRps: 10, errorRate: 0, latencyAvgMs: 22, answeredAvgMs: 22, latencyP95Ms: 31, latencyMaxMs: 64, saturated: false }],
  total: { requests: 900, targetRps: 100, achievedRps: 90, dropped: 100, droppedRps: 10, errorRate: 0 }, ...over,
});
let replies: Record<string, unknown>;
let sent: [string, any][];
function serve(over: Record<string, unknown> = {}) {
  replies = {
    '/api/examples': [{ id: 'saga', label: 'saga', graph: saga }], '/api/runs': [], '/api/compile': { ok: true, output: { compose: 'services: {}' } },
    '/api/run': { runId: 'saga', state: 'starting' }, '/api/stop': { state: 'stopped' }, '/api/status/': { state: 'running', services }, '/api/logs/': { entries: [] }, ...over,
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = Object.keys(replies).filter((p) => url.startsWith(p)).sort((a, b) => b.length - a.length)[0]!;
    if (init?.method === 'POST') sent.push([url, JSON.parse(String(init.body))]);
    return new Response(JSON.stringify(await replies[path]));
  }));
}
const live = (over: object = {}) => ({ '/api/runs': [{ runId: 'saga', state: 'running', graph: saga, ...over }] });
const draw = (g: Graph) => act(() => useDesign.getState().open(fromGraph(g)));
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const pick = (id: string | null) => act(() => on().select(id));
const nodes = () => useDesign.getState().design.nodes;
const set = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const solid = () => [...document.querySelectorAll('.btn.main:not(:disabled)')].map((b) => b.textContent);
const frame = (parts: object[]) => act(() => MockWS.last.onmessage?.({ data: JSON.stringify(parts.map((p) => ({ service: 'x', cpuPercent: 2, memMB: 11, ...p }))) }));

beforeEach(() => {
  localStorage.clear();
  sent = [];
  Object.assign(board, { parties: 0, broken: false });
  vi.stubGlobal('WebSocket', MockWS);
  useDesign.setState({ design: emptyDesign(), selected: null, past: [], future: [], unreadable: false });
  useLive.getState().reset();
  serve();
});
async function running(over: object = {}, more: Record<string, unknown> = {}) {
  draw(saga);
  serve({ ...live(over), ...more });
  render(<App />);
  await screen.findByText(/^3 containers running/);
}

describe('building', () => {
  it('starts with a generator that cannot be removed', () => {
    render(<App />);
    expect(scene().parts.map((p) => p.id)).toEqual([GEN]);
    pick(GEN);
    expect(screen.queryByRole('button', { name: 'Remove part' })).toBeNull();
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(scene().parts).toHaveLength(1);
  });
  it('can be done with the keyboard alone', async () => {
    render(<App />);
    for (const name of ['Service', 'Kafka', 'Worker']) { button(name).focus(); await userEvent.keyboard('{Enter}'); }
    expect(new Set(scene().parts.map((p) => p.z)).size).toBe(1); // one line, left to right
    pick(GEN);
    await userEvent.click(button('Connect'));
    pick(nodes()[0]!.id);
    expect(within(screen.getByLabelText('Connect to')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Kafka 1']);
    await userEvent.click(button('Connect'));
    pick(nodes()[1]!.id);
    await userEvent.click(button('Connect'));
    expect(scene().cables.map((c) => c.kind)).toEqual(['request', 'event', 'event']);
    expect(useDesign.getState().design.edges[1]).toEqual({ source: nodes()[2]!.id, target: nodes()[1]!.id });
  });
  it('opens an example with its generator connected, and Undo brings the old drawing back', async () => {
    render(<App />);
    await userEvent.click(button('Database'));
    await screen.findByRole('option', { name: 'saga' });
    await userEvent.selectOptions(screen.getByLabelText('Open example'), 'saga');
    expect(scene().cables[0]).toMatchObject({ from: GEN, to: 'o' });
    await userEvent.click(button('Undo'));
    expect(nodes().map((n) => n.type)).toEqual(['db']);
  });
  it('shows failures as a percentage and stores the share', () => {
    render(<App />);
    draw(saga);
    pick('o');
    set('Requests that fail', '12.5');
    expect(nodes()[0]!.config?.errorRate).toBe(0.125);
    expect(screen.getByLabelText('Requests that fail')).toHaveValue(12.5);
  });
  it('says what is wrong with a number and keeps the last good one', () => {
    render(<App />);
    draw(saga);
    pick('o');
    set('Time per request', '2.5');
    expect(screen.getByText(/whole number from 0/)).toBeInTheDocument();
    expect(nodes()[0]!.config?.latencyMs).toBe(20);
  });
  it('shows a saved number it would not accept, without changing it', () => {
    render(<App />);
    draw({ ...saga, nodes: [{ id: 'o', type: 'service', label: 'O', config: { latencyMs: 2.5, loadRate: 5000 } }], edges: [] });
    pick('o');
    expect(screen.getByLabelText('Time per request')).toHaveValue(2.5);
    expect(screen.getByLabelText('Requests/s')).toHaveValue(5000);
    expect(nodes()[0]!.config).toEqual({ latencyMs: 2.5, loadRate: 5000 });
  });
  it('explains what partitions mean for the workers', () => {
    render(<App />);
    draw(saga);
    pick('k');
    set('Partitions', '3');
    expect(screen.getByText(/room for 2 more/)).toBeInTheDocument();
  });
  it('keeps payload settings: extra time per KB and the size of requests', () => {
    render(<App />);
    draw(saga);
    pick('o');
    set('Extra time per KB received', '0.5');
    pick(`${GEN} o`);
    set('Size of each request', '64');
    expect(nodes()[0]!.config).toMatchObject({ msPerKb: 0.5, loadBodyKb: 64 });
    set('Size of each request', '');
    expect(nodes()[0]!.config).not.toHaveProperty('loadBodyKb');
  });
  it('explains an old cable from a service to a database', () => {
    render(<App />);
    draw({ experimentId: 'x', nodes: [saga.nodes[0]!, { id: 'd', type: 'db', label: 'D' }], edges: [{ source: 'o', target: 'd' }] });
    pick('o d');
    expect(screen.getByText('This cable does nothing: services do not write to databases.')).toBeInTheDocument();
  });
  it('says so when the last drawing could not be read', () => {
    useDesign.setState({ unreadable: true });
    render(<App />);
    expect(screen.getByText(/could not be read/)).toBeInTheDocument();
  });
  it('says why there is no board without WebGL', () => {
    board.broken = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<App />);
    expect(screen.getByText(/WebGL is off/)).toBeInTheDocument();
  });
});

describe('starting', () => {
  it('is locked with the compiler’s reason, which leads to the part', async () => {
    serve({ '/api/compile': { ok: false, errors: [{ nodeId: 'k', message: 'Events needs a worker that reads from it' }] } });
    draw(saga);
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: /Events needs a worker/ }));
    expect(useDesign.getState().selected).toBe('k');
    expect(button('Start 3 containers')).toBeDisabled();
  });
  it('sends a free display name as a name Docker accepts', async () => {
    draw(saga);
    render(<App />);
    set('Design name', 'My Shop');
    await waitFor(() => expect(button('Start 3 containers')).toBeEnabled());
    await userEvent.click(button('Start 3 containers'));
    expect(sent.find(([u]) => u === '/api/run')![1].graph.experimentId).toBe('my-shop');
    expect(screen.getByLabelText('Design name')).toHaveValue('My Shop');
  });
  it('lights the lamps as containers come up', async () => {
    draw(saga);
    serve({ '/api/runs': [{ runId: 'saga', state: 'starting', graph: saga }], '/api/status/': { state: 'starting', services: services.slice(0, 1) } });
    render(<App />);
    expect(await screen.findByText(/^1 of 3 containers ready/)).toBeInTheDocument();
    expect(scene().parts.map((p) => p.lamp)).toEqual([undefined, 'on', 'wait', 'wait']);
    expect(button('Cancel')).toBeEnabled();
  });
  it('can clean up a system that failed to start', async () => {
    draw(saga);
    serve({ '/api/runs': [{ runId: 'saga', state: 'error', error: 'port taken', graph: saga }], '/api/status/': { state: 'error', error: 'port taken', services: [] } });
    render(<App />);
    expect(await screen.findByRole('alert')).toHaveTextContent('port taken');
    await userEvent.click(button('Stop system'));
    expect(sent.at(-1)).toEqual(['/api/stop', { runId: 'saga' }]);
    expect(await screen.findByText('Not running')).toBeInTheDocument();
  });
  it('shows the compose file', async () => {
    draw(saga);
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'View compose file' }));
    expect(screen.getByText('services: {}')).toBeInTheDocument();
  });
  it('points at one next step at a time', async () => {
    draw(saga);
    serve({ '/api/compile': new Promise((r) => { setTimeout(() => r({ ok: true, output: { compose: '' } }), 1); }) });
    render(<App />);
    await waitFor(() => expect(solid()).toEqual(['Start 3 containers']));
    await userEvent.click(button('Start 3 containers'));
    await waitFor(() => expect(solid()).toEqual(['Send traffic']));
    act(() => useDesign.getState().config('o', { latencyMs: 480 }));
    await waitFor(() => expect(solid()).toEqual(['Restart with changes']));
  });
});

describe('changing a running system', () => {
  it('locks traffic until the change runs, and Discard puts the drawing back', async () => {
    await running();
    act(() => useDesign.getState().config('o', { latencyMs: 480 }));
    expect(await screen.findByText(/^Your changes are not running yet/)).toBeInTheDocument();
    expect(button('Send traffic')).toBeDisabled();
    pick('o');
    expect(screen.getByText('Still running with the old settings.')).toBeInTheDocument();
    await userEvent.click(button('Discard'));
    expect(nodes()).toEqual(saga.nodes);
    expect(button('Send traffic')).toBeEnabled();
  });
  it('shows no numbers of another design that happens to use the same ids', async () => {
    await running();
    frame([{ nodeId: 'o', at: 1000, inFlight: 7 }]);
    expect(scene().parts[1]!.note).toBe('7 inside');
    draw({ ...saga, experimentId: 'other' });
    expect(scene().parts[1]!.note).toBe('Takes 20 ms');
    expect(scene().flow).toBeNull();
  });
});

describe('live numbers', () => {
  it('are gone a few seconds after the readings stop', async () => {
    await running();
    frame([{ nodeId: 'o', at: 1000, inFlight: 7 }]);
    expect(scene().parts[1]!.note).toBe('7 inside');
    const later = Date.now() + 6000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    await waitFor(() => expect(scene().parts[1]!.note).toBe('No live data'), { timeout: 2000 });
    clock.mockRestore();
    expect(scene().flow).toEqual({ rate: {}, inside: {} });
  });
  it('keep their chart over a restart, with a mark', async () => {
    await running();
    frame([{ nodeId: 'o', at: 1000, inFlight: 7 }]);
    act(() => useDesign.getState().config('o', { latencyMs: 480 }));
    await waitFor(() => expect(button('Restart with changes')).toBeEnabled());
    await userEvent.click(button('Restart with changes'));
    await waitFor(() => expect(useLive.getState().marks).toHaveLength(1));
    expect(useLive.getState().history.o!.some(([, v]) => v === 7)).toBe(true);
  });
  it('are not drawn while the system is still starting', async () => {
    draw(saga);
    serve({ '/api/runs': [{ runId: 'saga', state: 'starting', graph: saga }], '/api/status/': { state: 'starting', services: [] } });
    render(<App />);
    await screen.findByText(/^0 of 3 containers ready/);
    expect(scene().flow).toBeNull();
  });
  it('do not show on a part that became another kind', async () => {
    await running();
    frame([{ nodeId: 'o', at: 1000, inFlight: 7 }]);
    draw({ ...saga, nodes: [{ id: 'o', type: 'db', label: 'Store' }, ...saga.nodes.slice(1)], edges: [saga.edges[1]!] });
    expect(scene().parts[1]!.note).toBe('Database');
  });
  it('name a part that was removed from the drawing', async () => {
    await running();
    act(() => useDesign.getState().remove('o'));
    pick(null);
    expect(screen.getByText('Order').parentElement).toHaveTextContent('OrderRemoved');
  });
  it('lists every part, and a click opens it with CPU and memory under it', async () => {
    await running();
    frame([{ nodeId: 'o', at: 1000, inFlight: 7 }, { nodeId: 'k', at: 1000, published: 5, waiting: 3 }]);
    const side = within(screen.getByLabelText('Settings'));
    expect(side.getByText('7 inside')).toBeInTheDocument();
    expect(side.getByText('3 waiting')).toBeInTheDocument();
    expect(side.getByText('No live data')).toBeInTheDocument(); // the worker did not answer
    await userEvent.click(side.getByRole('button', { name: 'Order' }));
    expect(screen.getByText('A slow service here only waits, so its CPU stays low.')).toBeInTheDocument();
    expect(screen.getByText('11 MB')).toBeInTheDocument();
  });
  it('states the worker limit as a ceiling', async () => {
    await running();
    pick('p');
    expect(screen.getByText('at most 200/s')).toBeInTheDocument();
  });
});

describe('traffic', () => {
  it('is set by the slider while there is one cable', () => {
    render(<App />);
    draw(saga);
    const slider = screen.getByLabelText('Requests/s, slider') as HTMLInputElement;
    expect((400 - Number(slider.min)) % Number(slider.step)).toBe(0); // jsdom does not apply steps, a browser does
    fireEvent.change(slider, { target: { value: '400' } });
    expect(nodes()[0]!.config?.loadRate).toBe(400);
    expect(scene().parts[0]!.note).toBe('Set to 400 requests/s');
  });
  it('is a total with two cables, each changed on its own', async () => {
    render(<App />);
    draw({ experimentId: 'x', nodes: [saga.nodes[0]!, { id: 'b', type: 'service', label: 'Cart', config: { loadRate: 50 } }], edges: [] });
    expect(screen.getByText('150 requests/s')).toBeInTheDocument();
    await userEvent.click(within(document.querySelector('.traffic') as HTMLElement).getByRole('button', { name: 'Cart' }));
    set('Requests/s', '70');
    expect(screen.getByText('170 requests/s')).toBeInTheDocument();
  });
  it('sends every connected part, counts the seconds and then shows the result', async () => {
    let finish = (_: unknown) => {};
    await running({}, { '/api/load/': new Promise((r) => { finish = r; }) });
    set('For', '30');
    await userEvent.click(button('Send traffic'));
    expect(sent.at(-1)).toEqual(['/api/load/saga', { durationSec: 30, targets: [{ nodeId: 'o', rate: 100 }] }]);
    expect(screen.getByText('Measuring, 0 of 30 s')).toBeInTheDocument();
    expect(screen.getByLabelText('Requests/s')).toBeDisabled();
    expect(button('Stop traffic')).toBeEnabled();
    for (const id of [GEN, `${GEN} o`]) {
      pick(id);
      for (const box of within(screen.getByLabelText('Settings')).getAllByRole('spinbutton', { hidden: true })) expect(box).toBeDisabled();
    }
    act(() => finish(result()));
    expect(await screen.findByText('22 ms')).toBeInTheDocument();
    expect(screen.getByText('average, goal reached')).toBeInTheDocument();
    expect(board.parties).toBe(1);
    await userEvent.click(button('Details'));
    expect(screen.getByRole('row', { name: /order 100 90 10 0.0% 22.0 31 64/ })).toBeInTheDocument();
    pick(GEN);
    expect(screen.getByText(/of 100 requests\/s answered/)).toBeInTheDocument();
  });
  it('says there is no average after an early stop', async () => {
    await running({}, { '/api/load/': { stopped: true } });
    await userEvent.click(button('Send traffic'));
    expect(await screen.findByText('Stopped early, no average')).toBeInTheDocument();
    expect(board.parties).toBe(0);
  });
  it('labels a result that is older than the drawing, and does not celebrate old news', async () => {
    await running({ lastLoad: result() });
    expect(screen.getByText('22 ms')).toBeInTheDocument();
    expect(board.parties).toBe(0);
    act(() => useDesign.getState().config('o', { latencyMs: 480 }));
    expect(screen.getByText('Before your changes')).toBeInTheDocument();
  });
});

describe('the log', () => {
  const entries = [
    { nodeId: 'o', at: '2026-12-23T08:00:00Z', text: 'listening', error: false },
    { nodeId: 'o', at: '2026-12-23T08:00:01Z', text: 'error: 40 requests failed in the last second (500)', error: true },
    { nodeId: 'p', at: '2026-12-23T08:00:02Z', text: 'reading', error: false },
  ];
  const lines = () => within(screen.getByLabelText('Log lines')).getAllByRole('listitem').map((l) => l.textContent);
  it('filters by part and by errors, and its names select the part', async () => {
    await running({}, { '/api/logs/': { entries } });
    await userEvent.click(button('Log'));
    await waitFor(() => expect(lines()).toHaveLength(3));
    await userEvent.selectOptions(screen.getByLabelText('Show lines from'), 'Payment');
    expect(lines()).toHaveLength(1);
    await userEvent.selectOptions(screen.getByLabelText('Show lines from'), 'All parts');
    await userEvent.click(button('Errors only'));
    expect(lines()[0]).toMatch(/40 requests failed/);
    await userEvent.click(within(screen.getByLabelText('Log lines')).getByRole('button', { name: 'Order' }));
    expect(useDesign.getState().selected).toBe('o');
  });
  it('holds still while paused and catches up after', async () => {
    await running({}, { '/api/logs/': { entries: entries.slice(0, 1) } });
    await userEvent.click(button('Log'));
    await waitFor(() => expect(lines()[0]).toMatch(/listening/));
    await userEvent.click(button('Pause'));
    replies['/api/logs/'] = { entries };
    await new Promise((r) => setTimeout(r, 2200));
    expect(lines()).toHaveLength(1);
    await userEvent.click(button('Resume'));
    expect(lines()).toHaveLength(3);
  });
  it('opens on one part from its panel', async () => {
    await running({}, { '/api/logs/': { entries } });
    pick('p');
    await userEvent.click(button('Open its log'));
    await waitFor(() => expect(lines()).toHaveLength(1));
  });
});
