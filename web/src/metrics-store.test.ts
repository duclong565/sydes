import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useMetricsStore } from './metrics-store.js';

beforeEach(() => useMetricsStore.setState({ byNode: {} }));

describe('metrics-store', () => {
  it('setSnapshot keys metrics by node id, or by service when there is none', () => {
    useMetricsStore.getState().setSnapshot([
      { service: 'order-service', cpuPercent: 12, memMB: 48 },
      { service: 'payment-worker', nodeId: 'p', cpuPercent: 5, memMB: 30 },
    ]);
    const { byNode } = useMetricsStore.getState();
    expect(byNode['order-service']).toEqual({ service: 'order-service', cpuPercent: 12, memMB: 48 });
    expect(byNode['p']!.memMB).toBe(30);
  });
  it('clear empties the store', () => {
    useMetricsStore.getState().setSnapshot([{ service: 'x', cpuPercent: 1, memMB: 1 }]);
    useMetricsStore.getState().clear();
    expect(useMetricsStore.getState().byNode).toEqual({});
  });
});

describe('metrics-store writes Δ/s', () => {
  beforeEach(() => useMetricsStore.setState({ byNode: {}, lastT: undefined }));

  it('keeps the writes count but no delta on the first snapshot', () => {
    useMetricsStore.getState().setSnapshot([{ service: 'db-1', cpuPercent: 1, memMB: 1, writes: 100 }]);
    const e = useMetricsStore.getState().byNode['db-1']!;
    expect(e.writes).toBe(100);
    expect(e.writesPerSec).toBeUndefined();
  });

  it('computes a positive rate on the next snapshot', () => {
    const t0 = 1_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(t0);
    useMetricsStore.getState().setSnapshot([{ service: 'db-1', cpuPercent: 1, memMB: 1, writes: 100 }]);
    vi.spyOn(Date, 'now').mockReturnValue(t0 + 2000); // +2s
    useMetricsStore.getState().setSnapshot([{ service: 'db-1', cpuPercent: 1, memMB: 1, writes: 900 }]);
    expect(useMetricsStore.getState().byNode['db-1']!.writesPerSec).toBeCloseTo(400, 0); // (900-100)/2
    vi.restoreAllMocks();
  });

  it('clamps the rate to 0 on a decrease (stats reset)', () => {
    const t0 = 1_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(t0);
    useMetricsStore.getState().setSnapshot([{ service: 'db-1', cpuPercent: 1, memMB: 1, writes: 900 }]);
    vi.spyOn(Date, 'now').mockReturnValue(t0 + 1500);
    useMetricsStore.getState().setSnapshot([{ service: 'db-1', cpuPercent: 1, memMB: 1, writes: 5 }]);
    expect(useMetricsStore.getState().byNode['db-1']!.writesPerSec).toBe(0);
    vi.restoreAllMocks();
  });
});
