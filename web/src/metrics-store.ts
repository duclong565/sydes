import { create } from 'zustand';

export interface ServiceMetric {
  service: string;
  nodeId?: string;
  cpuPercent: number;
  memMB: number;
  writes?: number;        // raw cumulative insert count (db services only)
  writesPerSec?: number;  // derived; absent on the wire
}

interface MetricEntry {
  service: string;
  cpuPercent: number;
  memMB: number;
  writes?: number;
  writesPerSec?: number;
}

interface MetricsState {
  byNode: Record<string, MetricEntry>; // by node id, so a rename keeps its metrics
  lastT?: number; // wall-clock of the previous snapshot, for Δ/s
  setSnapshot(list: ServiceMetric[]): void;
  clear(): void;
}

export const useMetricsStore = create<MetricsState>((set, get) => ({
  byNode: {},
  lastT: undefined,
  setSnapshot: (list) => {
    const now = Date.now();
    const prev = get().byNode;
    const prevT = get().lastT;
    const byNode: Record<string, MetricEntry> = {};
    for (const m of list) {
      const key = m.nodeId ?? m.service;
      const entry: MetricEntry = { service: m.service, cpuPercent: m.cpuPercent, memMB: m.memMB };
      if (m.writes !== undefined) {
        entry.writes = m.writes;
        const p = prev[key];
        if (p?.writes === undefined || prevT === undefined) {
          // first tick for this service — no delta yet
        } else if (m.writes < p.writes) {
          entry.writesPerSec = 0; // stats reset / crash recovery — re-baseline, never negative
        } else {
          const dt = (now - prevT) / 1000;
          entry.writesPerSec = dt > 0 ? (m.writes - p.writes) / dt : 0;
        }
      }
      byNode[key] = entry;
    }
    set({ byNode, lastT: now });
  },
  clear: () => set({ byNode: {}, lastT: undefined }),
}));
