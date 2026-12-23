import type { Graph } from '../compiler/types.js';
import { slugify } from '../compiler/util.js';
import type { MetricsCollector, MetricsSnapshot } from '../engine/metrics.js';
import type { Runner } from '../engine/runner.js';
import { queues } from './backlog.js';
import { dbWrites } from './db-rows.js';
import { serviceName } from './metrics-stream.js';
import { scrape, type Samples, type ServiceSample } from './node-timing.js';

/** One part in a metrics frame. Totals count from container start; the reader works out rates. */
export interface FrameEntry extends Partial<Omit<ServiceSample, 'sum' | 'count' | 'wait' | 'line' | 'waiting'>> {
  service: string;
  nodeId?: string;
  cpuPercent: number;
  memMB: number;
  at: number;          // when the totals were read, ms
  finished?: number;   // service: requests completed
  busySec?: number;    // service: time spent on them
  waitSec?: number;    // service: part of it spent waiting on others
  lineSec?: number;    // service: part of it spent in line for a free place
  inLine?: number;     // service: part of inFlight still in that line
  consumed?: number;   // worker
  published?: number;  // kafka
  waiting?: number;    // kafka: sent and not yet consumed
  writes?: number;     // db
}
export interface Tick { frame: FrameEntry[]; samples: Samples }
interface Subscriber { tick(t: Tick): void; end?(): void }

/** Reads one run on a fixed beat for everyone who is watching it, and not at all when nobody is. */
export class Sampler {
  private readonly subs = new Set<Subscriber>();
  private timer?: ReturnType<typeof setInterval>;
  private reading?: Promise<void>;
  private usage: MetricsSnapshot[] = [];
  private usageRead?: Promise<void>;
  private stopped = false;

  constructor(
    private readonly runner: Runner,
    private readonly collector: Pick<MetricsCollector, 'sample'>,
    private readonly run: { id: string; graph: Graph },
    private readonly intervalMs = 1500,
  ) {}

  subscribe(sub: Subscriber): () => void {
    this.subs.add(sub);
    this.start();
    return () => {
      this.subs.delete(sub);
      if (this.subs.size === 0) this.halt();
    };
  }

  /** Stops reading and waits for the reading in progress, so nothing still holds the network. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.halt();
    await this.reading;
  }

  resume(): void {
    this.stopped = false;
    if (this.subs.size > 0) this.start();
  }

  /** The run is gone: tells everyone and forgets them. */
  end(): void {
    const subs = [...this.subs];
    this.subs.clear();
    this.halt();
    for (const s of subs) s.end?.();
  }

  private start(): void {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => this.beat(), this.intervalMs);
    this.beat();
  }

  private halt(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private beat(): void {
    if (this.reading) return; // the last one is still running: skip, never overlap
    this.reading = this.read().catch(() => { /* transient: skip this beat */ }).finally(() => { this.reading = undefined; });
  }

  private async read(): Promise<void> {
    // Docker needs over a second per CPU reading, so it runs beside the beat instead of in it.
    this.usageRead ??= this.collector.sample(this.run.id)
      .then((u) => { this.usage = u; }, () => { this.usage = []; })
      .finally(() => { this.usageRead = undefined; });
    const [samples] = await Promise.all([
      scrape(this.runner, this.run.id, this.run.graph),
      this.usage.length === 0 ? this.usageRead : undefined,
    ]);
    const frame = await this.frame(samples);
    for (const s of [...this.subs]) s.tick({ frame, samples });
  }

  private frame(samples: Samples): Promise<FrameEntry[]> {
    const { id, graph } = this.run;
    const nodes = new Map(graph.nodes.map((n) => [slugify(n.label), n]));
    const waiting = queues(graph, samples);
    return Promise.all(this.usage.map(async (u): Promise<FrameEntry> => {
      const service = serviceName(u.name, id);
      const node = nodes.get(service);
      const entry: FrameEntry = { service, nodeId: node?.id, cpuPercent: u.cpuPercent, memMB: u.memMB, at: samples.at };
      const s = samples.services.get(service);
      if (s) {
        const { sum, count, wait, line, waiting: inLine, ...rest } = s;
        return { ...entry, ...rest, finished: count, busySec: sum, waitSec: wait, lineSec: line, inLine };
      }
      if (node?.type === 'db') return { ...entry, writes: await dbWrites(this.runner, u.name) };
      return { ...entry, ...samples.workers.get(service), ...(node ? waiting.get(node.id) : undefined) };
    }));
  }
}
