import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Drawer } from './Drawer.js';
import type { K6Result, NodeTiming } from './api.js';

const status = {
  runId: 'saga', state: 'running' as const,
  services: [{ name: 'order-service', state: 'running', health: undefined }],
};
const metrics = [{ service: 'order-service', cpuPercent: 12, memMB: 48 }];

const loadWith = (perNode?: NodeTiming[], perNodeComplete?: boolean): K6Result => ({
  perTarget: [],
  total: { requests: 0, targetRps: 0, achievedRps: 0, dropped: 0, droppedRps: 0, errorRate: 0 },
  perNode,
  perNodeComplete,
});
const timing = (nodeId: string, ownMs: number): NodeTiming => ({ nodeId, requests: 10, avgMs: 1005, ownMs });

describe('Drawer time per service', () => {
  const show = (perNode?: NodeTiming[], complete?: boolean) =>
    render(<Drawer open tab="metrics" onToggle={() => {}} onSelectTab={() => {}} compose="" status={null} logs="" metrics={[]} lastLoad={loadWith(perNode, complete)} nodeLabels={{ b: 'Edge B' }} />);

  it('marks a clearly slowest service, falling back to the id without a label', () => {
    show([timing('b', 1000), timing('a', 5)]);
    expect(screen.getByText('Time per service')).toBeInTheDocument();
    expect(screen.getByText('Edge B').closest('tr')).toHaveTextContent('Slowest');
    expect(screen.getByText('a').closest('tr')).not.toHaveTextContent('Slowest');
  });

  it('marks none when services are about equal, or all fast', () => {
    show([timing('b', 12), timing('a', 11)]);
    expect(screen.queryByText('Slowest')).toBeNull();
    show([timing('b', 9)]);
    expect(screen.queryByText('Slowest')).toBeNull();
  });

  it('marks none when some service could not be measured', () => {
    show([timing('b', 1000), timing('a', 5)], false);
    expect(screen.queryByText('Slowest')).toBeNull();
  });

  it('says so when times are missing', () => {
    show([]);
    expect(screen.getByText('Per-service times unavailable')).toBeInTheDocument();
  });
});

describe('Drawer', () => {
  it('shows compose content when open on the compose tab', () => {
    render(<Drawer open tab="compose" onToggle={() => {}} onSelectTab={() => {}} compose="services: {}" status={null} logs="" metrics={[]} lastLoad={null} nodeLabels={{}} />);
    expect(screen.getByText(/services:/)).toBeInTheDocument();
  });

  it('hides pane content when collapsed', () => {
    render(<Drawer open={false} tab="compose" onToggle={() => {}} onSelectTab={() => {}} compose="services: {}" status={null} logs="" metrics={[]} lastLoad={null} nodeLabels={{}} />);
    expect(screen.queryByText(/services:/)).toBeNull();
  });

  it('calls onSelectTab when the Status tab is clicked', async () => {
    const onSelectTab = vi.fn();
    render(<Drawer open tab="compose" onToggle={() => {}} onSelectTab={onSelectTab} compose="" status={status} logs="" metrics={[]} lastLoad={null} nodeLabels={{}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Status' }));
    expect(onSelectTab).toHaveBeenCalledWith('status');
  });

  it('renders the service rows on the status tab', () => {
    render(<Drawer open tab="status" onToggle={() => {}} onSelectTab={() => {}} compose="" status={status} logs="" metrics={[]} lastLoad={null} nodeLabels={{}} />);
    expect(screen.getByText('order-service')).toBeInTheDocument();
  });

  it('renders log lines on the logs tab', () => {
    render(<Drawer open tab="logs" onToggle={() => {}} onSelectTab={() => {}} compose="" status={null} logs="worker | consumed 1" metrics={[]} lastLoad={null} nodeLabels={{}} />);
    expect(screen.getByText(/consumed 1/)).toBeInTheDocument();
  });

  it('renders metric rows on the metrics tab and lets you select it', async () => {
    const onSelectTab = vi.fn();
    render(<Drawer open tab="metrics" onToggle={() => {}} onSelectTab={onSelectTab} compose="" status={null} logs="" metrics={metrics} lastLoad={null} nodeLabels={{}} />);
    expect(screen.getByText('order-service')).toBeInTheDocument();
    expect(screen.getByText(/48/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Metrics' }));
    expect(onSelectTab).toHaveBeenCalledWith('metrics');
  });

  it('renders a per-target results table with a total and highlights saturated rows', () => {
    // checkout is saturated: achieved 38/s + dropped 12/s = target 50/s (the rows reconcile)
    const lastLoad = {
      perTarget: [
        { slug: 'gateway', targetRps: 200, achievedRps: 200, requests: 2000, dropped: 0, droppedRps: 0, errorRate: 0.002, latencyAvgMs: 9, latencyP95Ms: 18, latencyMaxMs: 61, saturated: false },
        { slug: 'checkout', targetRps: 50, achievedRps: 38, requests: 380, dropped: 120, droppedRps: 12, errorRate: 0.014, latencyAvgMs: 22, latencyP95Ms: 40, latencyMaxMs: 96, saturated: true },
      ],
      total: { requests: 2380, targetRps: 250, achievedRps: 238, dropped: 120, droppedRps: 12, errorRate: 0.005 },
    };
    render(<Drawer open tab="metrics" onToggle={() => {}} onSelectTab={() => {}} compose="" status={null} logs="" metrics={[]} lastLoad={lastLoad} nodeLabels={{}} />);
    expect(screen.getByText('checkout')).toBeInTheDocument();
    expect(screen.getByText('total')).toBeInTheDocument();
    const row = screen.getByText('checkout').closest('tr')!;
    expect(row.className).toMatch(/orange|amber|bg-/);          // saturated highlight
    // dropped is shown as a per-second rate (12 = 120/10s), not the raw count (120)
    expect(screen.queryByText('120')).toBeNull();
    expect(screen.getByText('12')).toBeInTheDocument();         // total dropped/s cell
  });
  it.each([[false, 0], [true, 1]])('warns only when the agent says saturated (%s)', (saturated, warnings) => {
    const lastLoad = {
      perTarget: [{ slug: 'edge-a', targetRps: 1000, achievedRps: 993, requests: 4965, dropped: 35, droppedRps: 7, errorRate: 0, latencyAvgMs: 9, latencyP95Ms: 18, latencyMaxMs: 61, saturated }],
      total: { requests: 4965, targetRps: 1000, achievedRps: 993, dropped: 35, droppedRps: 7, errorRate: 0 },
    };
    render(<Drawer open tab="metrics" onToggle={() => {}} onSelectTab={() => {}} compose="" status={null} logs="" metrics={[]} lastLoad={lastLoad} nodeLabels={{}} />);
    expect(screen.queryAllByText(/⚠/)).toHaveLength(warnings);
  });

  it('renders Writes and Δ columns for a db row, — for a non-db row', () => {
    const m = [
      { service: 'order-service', cpuPercent: 12, memMB: 48 },
      { service: 'db-1', cpuPercent: 17, memMB: 97, writes: 208803, writesPerSec: 402 },
    ];
    render(<Drawer open tab="metrics" onToggle={() => {}} onSelectTab={() => {}} compose="" status={null} logs="" metrics={m} lastLoad={null} nodeLabels={{}} />);
    expect(screen.getByText(/208,803/)).toBeInTheDocument();
    expect(screen.getByText(/\+402/)).toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBeGreaterThan(0); // non-db writes/Δ cells
  });
});
