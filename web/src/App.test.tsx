import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from './App.js';
import { api } from './api.js';
import { useGraphStore, type Graph } from './store.js';
import { useMetricsStore } from './metrics-store.js';

const exampleList = [
  { id: 'saga', label: 'saga', graph: { experimentId: 'saga', nodes: [], edges: [] } },
];

// Minimal controllable WebSocket mock (jsdom has none).
class MockWS {
  static last: MockWS | null = null;
  url: string;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(url: string) { this.url = url; MockWS.last = this; setTimeout(() => this.onopen?.(), 0); }
  send() {}
  close() { this.closed = true; this.onclose?.(); }
}

function runningFetch() {
  return vi.fn(async (url: string) => {
    if (url === '/api/examples') return new Response(JSON.stringify(exampleList));
    if (url === '/api/run') return new Response(JSON.stringify({ runId: 'saga', state: 'starting' }));
    if (url.startsWith('/api/status/')) return new Response(JSON.stringify({ runId: 'saga', state: 'running', services: [] }));
    return new Response(JSON.stringify({}));
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
  useGraphStore.setState({ experimentId: 'untitled', nodes: [], edges: [], selectedId: null });
  useMetricsStore.setState({ byNode: {} });
  MockWS.last = null;
  vi.stubGlobal('WebSocket', MockWS as unknown as typeof WebSocket);
});

describe('App brick 4 (metrics WS)', () => {
  it('opens a metrics WS once running and shows live metrics in the Metrics tab', async () => {
    vi.stubGlobal('fetch', runningFetch());
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(screen.getByText(/Running/)).toBeInTheDocument()); // status flipped to running
    await waitFor(() => expect(MockWS.last).not.toBeNull()); // WS opened
    expect(MockWS.last!.url).toContain('/api/metrics/saga');

    MockWS.last!.onmessage?.({ data: JSON.stringify([{ service: 'order-service', cpuPercent: 12, memMB: 48 }]) });
    await userEvent.click(screen.getByRole('button', { name: 'Metrics' }));
    await waitFor(() => expect(screen.getByText('order-service')).toBeInTheDocument());
  });

  it('closes the WS and clears metrics on Stop', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/examples') return new Response(JSON.stringify(exampleList));
      if (url === '/api/run') return new Response(JSON.stringify({ runId: 'saga', state: 'starting' }));
      if (url === '/api/stop') return new Response(JSON.stringify({ runId: 'saga', state: 'stopped' }));
      if (url.startsWith('/api/status/')) return new Response(JSON.stringify({ runId: 'saga', state: 'running', services: [] }));
      return new Response(JSON.stringify({}));
    }));
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(MockWS.last).not.toBeNull());
    const sock = MockWS.last!;
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(sock.closed).toBe(true));
    expect(useMetricsStore.getState().byNode).toEqual({});
  });
});

describe('App brick 3', () => {
  it('shows the "Warming up…" badge immediately after Run', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/examples') return new Response(JSON.stringify(exampleList));
      if (url === '/api/run') return new Response(JSON.stringify({ runId: 'saga', state: 'starting' }));
      return new Response(JSON.stringify({ runId: 'saga', state: 'starting', services: [] }));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(screen.getByText(/warming up/i)).toBeInTheDocument());
  });

  it('shows a dismissible error banner on a compile 400', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/examples') return new Response(JSON.stringify(exampleList));
      if (url === '/api/compile') return new Response(JSON.stringify({ ok: false, errors: [{ message: 'Kafka needs a publisher' }] }), { status: 400 });
      return new Response(JSON.stringify({}));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(screen.getByText(/Kafka needs a publisher/)).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: /dismiss/i }));
    expect(screen.queryByText(/Kafka needs a publisher/)).toBeNull();
  });

  it('Stop shows the Stopped badge', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/examples') return new Response(JSON.stringify(exampleList));
      if (url === '/api/run') return new Response(JSON.stringify({ runId: 'saga', state: 'starting' }));
      if (url === '/api/stop') return new Response(JSON.stringify({ runId: 'saga', state: 'stopped' }));
      return new Response(JSON.stringify({ runId: 'saga', state: 'starting', services: [] }));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(screen.getByText(/Stopped/)).toBeInTheDocument());
  });

  it('lets you Stop an errored run to tear down the half-up stack', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/examples') return new Response(JSON.stringify(exampleList));
      if (url === '/api/run') return new Response(JSON.stringify({ runId: 'saga', state: 'starting' }));
      if (url === '/api/stop') return new Response(JSON.stringify({ runId: 'saga', state: 'stopped' }));
      if (url.startsWith('/api/status/')) return new Response(JSON.stringify({ runId: 'saga', state: 'error', error: 'compose up failed', services: [] }));
      return new Response(JSON.stringify({}));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    // run goes to error → Stop must be clickable so the user can clean up the partial stack
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/stop', expect.objectContaining({ method: 'POST' })));
    await waitFor(() => expect(screen.getByText(/Stopped/)).toBeInTheDocument());
  });

  it('polls /api/logs when the Logs tab is open', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/examples') return new Response(JSON.stringify(exampleList));
      if (url === '/api/run') return new Response(JSON.stringify({ runId: 'saga', state: 'starting' }));
      if (url.startsWith('/api/logs/')) return new Response(JSON.stringify({ runId: 'saga', lines: 'worker | consumed 1' }));
      return new Response(JSON.stringify({ runId: 'saga', state: 'running', services: [] }));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await userEvent.click(screen.getByRole('button', { name: 'Logs' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/logs/saga', expect.anything()));
  });
});

describe('App brick 5 (run load)', () => {
  it('shows the load control only while running', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/examples') return new Response(JSON.stringify(exampleList));
      if (url === '/api/run') return new Response(JSON.stringify({ runId: 'saga', state: 'starting' }));
      if (url.startsWith('/api/status/')) return new Response(JSON.stringify({ runId: 'saga', state: 'running', services: [] }));
      return new Response(JSON.stringify({}));
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('WebSocket', MockWS as unknown as typeof WebSocket);
    render(<App />);
    expect(screen.queryByRole('button', { name: 'Run load' })).toBeNull(); // hidden before running
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run load' })).toBeInTheDocument());
  });

  it('disables Run load when no node is a load source', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/examples') return new Response(JSON.stringify(exampleList));
      if (url === '/api/run') return new Response(JSON.stringify({ runId: 'saga', state: 'starting' }));
      if (url.startsWith('/api/status/')) return new Response(JSON.stringify({ runId: 'saga', state: 'running', services: [] }));
      return new Response(JSON.stringify({}));
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('WebSocket', MockWS as unknown as typeof WebSocket);
    // no nodes in store → sources = []
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run load' })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Run load' })).toBeDisabled();
  });

  it('Run load posts targets built from marked nodes', async () => {
    const result = { perTarget: [], total: { requests: 0, targetRps: 0, achievedRps: 0, dropped: 0, droppedRps: 0, errorRate: 0 } };
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/examples') return new Response(JSON.stringify(exampleList));
      if (url === '/api/run') return new Response(JSON.stringify({ runId: 'saga', state: 'starting' }));
      if (url.startsWith('/api/status/')) return new Response(JSON.stringify({ runId: 'saga', state: 'running', services: [] }));
      if (url.startsWith('/api/load/')) return new Response(JSON.stringify(result));
      return new Response(JSON.stringify({}));
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('WebSocket', MockWS as unknown as typeof WebSocket);
    // seed a service node with loadRate = 50
    useGraphStore.setState({
      experimentId: 'untitled',
      nodes: [{
        id: 'svc-1',
        type: 'serviceNode',
        position: { x: 0, y: 0 },
        data: { label: 'svc-1', type: 'service', config: { loadRate: 50 } },
      }],
      edges: [],
      selectedId: null,
    });
    const spy = vi.spyOn(api, 'load').mockResolvedValue(result);
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run load' })).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run load' })).not.toBeDisabled());
    await userEvent.click(screen.getByRole('button', { name: 'Run load' }));
    await waitFor(() => expect(spy).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Number),
      [{ nodeId: 'svc-1', rate: 50 }],
    ));
    spy.mockRestore();
  });

  it('includes bodyKb in the load targets when set', async () => {
    const spy = vi.spyOn(api, 'load').mockResolvedValue({ perTarget: [], total: { requests: 0, targetRps: 0, achievedRps: 0, dropped: 0, droppedRps: 0, errorRate: 0 } });
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/examples') return new Response(JSON.stringify(exampleList));
      if (url === '/api/run') return new Response(JSON.stringify({ runId: 'saga', state: 'starting' }));
      if (url.startsWith('/api/status/')) return new Response(JSON.stringify({ runId: 'saga', state: 'running', services: [] }));
      return new Response(JSON.stringify({}));
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('WebSocket', MockWS as unknown as typeof WebSocket);
    // arrange a running experiment with a service node config { loadRate: 50, loadBodyKb: 64 }
    useGraphStore.setState({
      experimentId: 'untitled',
      nodes: [{
        id: 'svc-1',
        type: 'serviceNode',
        position: { x: 0, y: 0 },
        data: { label: 'svc-1', type: 'service', config: { loadRate: 50, loadBodyKb: 64 } },
      }],
      edges: [],
      selectedId: null,
    });
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run load' })).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run load' })).not.toBeDisabled());
    await userEvent.click(screen.getByRole('button', { name: 'Run load' }));
    await waitFor(() => expect(spy).toHaveBeenCalledWith(expect.any(String), expect.any(Number),
      [expect.objectContaining({ rate: 50, bodyKb: 64 })]));
    spy.mockRestore();
  });

  it('does not count a node with fractional loadRate as a source', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/examples') return new Response(JSON.stringify(exampleList));
      if (url === '/api/run') return new Response(JSON.stringify({ runId: 'saga', state: 'starting' }));
      if (url.startsWith('/api/status/')) return new Response(JSON.stringify({ runId: 'saga', state: 'running', services: [] }));
      return new Response(JSON.stringify({}));
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('WebSocket', MockWS as unknown as typeof WebSocket);
    useGraphStore.setState({
      experimentId: 'untitled',
      nodes: [{
        id: 'svc-2',
        type: 'serviceNode',
        position: { x: 0, y: 0 },
        data: { label: 'svc-2', type: 'service', config: { loadRate: 2.5 } },
      }],
      edges: [],
      selectedId: null,
    });
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run load' })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Run load' })).toBeDisabled();
  });
});

const sagaGraph: Graph = {
  experimentId: 'saga',
  nodes: [
    { id: 'o', type: 'service', label: 'Order Service', config: { latencyMs: 20, loadRate: 50 } },
    { id: 'k', type: 'kafka', label: 'Order Events' },
  ],
  edges: [{ source: 'o', target: 'k' }],
};
const activeRun = (graph: Graph) => ({ runId: graph.experimentId, state: 'running', graph, loadInFlight: false });
type Reply = unknown | ((body: string) => Response | Promise<Response>);
/** Agent stand-in: longest matching path wins; a function reply can fail or change over time. */
function agent(replies: Record<string, Reply>) {
  const all: Record<string, Reply> = { '/api/examples': [], '/api/status/': { runId: 'saga', state: 'running', services: [] }, ...replies };
  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    const path = Object.keys(all).filter((p) => url.startsWith(p)).sort((a, b) => b.length - a.length)[0];
    const reply = path ? all[path] : {};
    return typeof reply === 'function' ? reply(String(init?.body ?? '')) : new Response(JSON.stringify(reply));
  });
  vi.stubGlobal('fetch', mock);
  return { calls: () => mock.mock.calls.map(([url]) => url) };
}
const store = () => useGraphStore.getState();

describe('App reattach after refresh', () => {
  it('picks up the live run on an empty canvas', async () => {
    agent({ '/api/runs': [activeRun(sagaGraph)] });
    render(<App />);
    await waitFor(() => expect(store().toGraph()).toEqual(sagaGraph));
    expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled();
    await waitFor(() => expect(MockWS.last?.url).toContain('/api/metrics/saga'));
  });

  it('prefers the run that matches the canvas', async () => {
    store().loadExample({ ...sagaGraph, experimentId: 'b' });
    agent({ '/api/runs': [activeRun(sagaGraph), activeRun({ ...sagaGraph, experimentId: 'b' })] });
    render(<App />);
    await waitFor(() => expect(MockWS.last?.url).toContain('/api/metrics/b'));
  });

  it('keeps the drawing and says so when the agent is unreachable', async () => {
    store().loadExample(sagaGraph);
    agent({ '/api/runs': () => Promise.reject(new Error('down')) });
    render(<App />);
    await waitFor(() => expect(screen.getByText(/reach the agent/)).toBeInTheDocument());
    expect(store().toGraph()).toEqual(sagaGraph);
  });

  it('follows a load that was already running, then shows its result', async () => {
    let done = false;
    const lastLoad = {
      perTarget: [{ slug: 'order-service', targetRps: 50, achievedRps: 50, requests: 500, dropped: 0, droppedRps: 0, errorRate: 0, latencyAvgMs: 9, latencyP95Ms: 18, latencyMaxMs: 61, saturated: false }],
      total: { requests: 500, targetRps: 50, achievedRps: 50, dropped: 0, droppedRps: 0, errorRate: 0 }, perNode: [],
    };
    agent({
      '/api/runs': [{ ...activeRun(sagaGraph), loadInFlight: true }],
      '/api/status/': () => new Response(JSON.stringify({ runId: 'saga', state: 'running', services: [], ...(done ? { loadInFlight: false, lastLoad } : { loadInFlight: true }) })),
    });
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Running load…' })).toBeDisabled();
    done = true;
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run load' })).toBeEnabled(), { timeout: 4000 });
    await userEvent.click(screen.getByRole('button', { name: 'Metrics' }));
    if (!screen.queryByText('Load results')) await userEvent.click(screen.getByRole('button', { name: /expand/ }));
    expect(screen.getByText('order-service')).toBeInTheDocument();
  });

  it('recovers when a failed run is started again under the same name', async () => {
    let runs = 0;
    agent({
      '/api/run': () => { runs += 1; return new Response(JSON.stringify({ runId: 'saga', state: 'starting' })); },
      '/api/runs': [],
      '/api/status/': () => new Response(JSON.stringify({ runId: 'saga', services: [], ...(runs > 1 ? { state: 'running' } : { state: 'error', error: 'port taken' }) })),
    });
    store().loadExample(sagaGraph);
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(screen.getAllByText(/port taken/).length).toBeGreaterThan(0));
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(screen.getByText('● Running')).toBeInTheDocument());
  });
});

describe('App when the drawing no longer matches the run', () => {
  const NOTICE = 'Drawing has changed since this run started.';
  const latency = (latencyMs: number) => act(() => store().updateNode('o', { config: { latencyMs, loadRate: 50 } }));
  async function running(replies: Record<string, Reply> = {}) {
    const a = agent({
      '/api/runs': [activeRun(sagaGraph)],
      '/api/compile': { ok: true, output: { compose: '' } },
      '/api/stop': { runId: 'saga', state: 'stopped' },
      '/api/run': (body: string) => new Response(JSON.stringify({ runId: JSON.parse(body).graph.experimentId, state: 'starting' })),
      ...replies,
    });
    render(<App />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run load' })).toBeEnabled());
    expect(screen.queryByText(NOTICE)).toBeNull();
    return a;
  }
  const posts = (calls: string[]) => calls.filter((u) => ['/api/compile', '/api/stop', '/api/run'].includes(u));

  it('locks Run load, and Discard changes puts the drawing back', async () => {
    await running();
    latency(500);
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run load' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(store().toGraph()).toEqual(sagaGraph);
  });

  it('Restart with changes runs the new drawing', async () => {
    let sent = '';
    await running({ '/api/run': (body: string) => { sent = body; return new Response(JSON.stringify({ runId: 'saga', state: 'starting' })); } });
    latency(500);
    await userEvent.click(screen.getByRole('button', { name: 'Restart with changes' }));
    await waitFor(() => expect(screen.queryByText(NOTICE)).toBeNull());
    expect(JSON.parse(sent).graph.nodes[0].config.latencyMs).toBe(500);
  });

  it('stops the old experiment before running under a new name', async () => {
    const a = await running();
    act(() => store().setExperimentId('b'));
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(posts(a.calls())).toEqual(['/api/compile', '/api/stop', '/api/run']));
  });

  it('leaves the old experiment alone when the new drawing is invalid', async () => {
    const a = await running({ '/api/compile': { ok: false, errors: [{ message: 'Kafka needs a publisher' }] } });
    act(() => store().setExperimentId('b'));
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(screen.getByText(/Kafka needs a publisher/)).toBeInTheDocument());
    expect(posts(a.calls())).toEqual(['/api/compile']);
  });

  it('does not start the new experiment when the old one cannot be stopped', async () => {
    const a = await running({ '/api/stop': { error: 'docker is not responding' } });
    act(() => store().setExperimentId('b'));
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(screen.getByText(/docker is not responding/)).toBeInTheDocument());
    expect(posts(a.calls())).toEqual(['/api/compile', '/api/stop']);
  });

  it('labels results that predate the change', async () => {
    const lastLoad = { perTarget: [], total: { requests: 0, targetRps: 0, achievedRps: 0, dropped: 0, droppedRps: 0, errorRate: 0 }, perNode: [] };
    await running({ '/api/runs': [{ ...activeRun(sagaGraph), lastLoad }] });
    await userEvent.click(screen.getByRole('button', { name: 'Metrics' }));
    await userEvent.click(screen.getByRole('button', { name: /expand/ }));
    expect(screen.queryByText('Before your changes')).toBeNull();
    latency(500);
    expect(screen.getByText('Before your changes')).toBeInTheDocument();
  });

  it('explains how to clean up when the agent restarted and forgot the run', async () => {
    await running({ '/api/stop': { error: 'unknown runId' } });
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(screen.getByText(/Run "saga" again, then press Stop/)).toBeInTheDocument());
  });
});
