import type { LoadResult } from './api.js';
import type { Graph } from './design.js';
import { num } from './live.js';

export interface Verdict {
  avg: number | null; // ms
  met: boolean;
  status: string;     // next to the average
  title: string;      // what is in the way
  detail: string;
  nodeId?: string;    // the part to look at
}

/** Reads one finished load: was the goal reached, and which part is in the way. `graph` is the one it ran on. */
export function judge(result: LoadResult, graph: Graph, goal: number): Verdict {
  // Only answered requests count: a refusal comes back at once and would make a full system look fast.
  const answered = result.perTarget.map((t) => ({ n: t.answeredAvgMs === null ? 0 : t.requests * (1 - t.errorRate), ms: t.answeredAvgMs ?? 0 }));
  const count = answered.reduce((s, t) => s + t.n, 0);
  const avg = count > 0 ? answered.reduce((s, t) => s + t.ms * t.n, 0) / count : null;
  const failed = result.total.errorRate;
  const missed = result.perTarget.filter((t) => t.saturated).reduce((s, t) => s + Math.max(0, t.targetRps - t.achievedRps), 0);
  const behind = result.queues?.filter((q) => q.behind) ?? [];

  const wrong =
    avg === null ? 'No request was answered'
    : failed > 0.01 ? `average, ${num(failed * 100)}% failed`
    : avg > goal ? `average, ${num(Math.max(1, avg - goal))} ms over goal`
    : result.perTarget.some((t) => t.saturated) ? `average, but ${num(missed)} requests/s were not completed`
    : behind.length > 0 ? 'average, but work piles up'
    : !result.queues ? 'average. Could not check the workers'
    : null;
  return { avg, met: wrong === null, status: wrong ?? 'average, goal reached', ...blame(result, graph, behind.map((q) => q.nodeId), wrong === null) };
}

function blame(result: LoadResult, graph: Graph, behind: string[], met: boolean): Pick<Verdict, 'title' | 'detail' | 'nodeId'> {
  const name = (id: string) => graph.nodes.find((n) => n.id === id)?.label ?? id;
  const is = (id: string, type: string) => graph.nodes.some((n) => n.id === id && n.type === type);

  if (result.total.errorRate > 0.01) {
    // 500 is the service's own failure. 502 means the one it calls failed, so it is never blamed for that.
    const most = (k: 'failedOwn' | 'failedPublish' | 'refused') => [...result.perNode].sort((a, b) => b[k] - a[k]).find((t) => t[k] > 0);
    const own = most('failedOwn');
    if (own) return { nodeId: own.nodeId, title: `${name(own.nodeId)} is failing requests`, detail: `${num((own.failedOwn / own.requests) * 100)}% of what it receives comes back as an error. Open the log to see when it happens.` };
    const full = most('refused');
    if (full) return { nodeId: full.nodeId, title: `${name(full.nodeId)} is full`, detail: `It turned away ${num((full.refused / (full.requests + full.refused)) * 100)}% of the requests it got. Let it handle more at once, make it faster, or share the work.` };
    const sender = most('failedPublish')?.nodeId;
    const kafka = graph.edges.find((e) => e.source === sender && is(e.target, 'kafka'))?.target;
    if (sender && kafka) return { nodeId: kafka, title: `${name(kafka)} is not taking events`, detail: `${name(sender)} could not send to it in time. Open the log to see why.` };
    return { title: 'Requests are failing', detail: 'No service reported the failure itself, so requests were probably cut off. Open the log to see more.' };
  }
  const queue = behind[0];
  if (queue) {
    const workers = graph.edges.filter((e) => e.target === queue && is(e.source, 'worker')).map((e) => e.source);
    return {
      nodeId: workers.length === 1 ? workers[0] : queue,
      title: `${workers.map(name).join(' and ')} cannot keep up`,
      detail: `Events pile up in ${name(queue)}. Try a faster worker, or one more worker and partition.`,
    };
  }
  if (!result.perNodeComplete) return { title: 'Not every service could be measured', detail: 'So no part can be called the slowest. Try again with less traffic.' };
  const [first, second] = [...result.perNode].sort((a, b) => b.ownMs - a.ownMs);
  if (first && first.ownMs >= 10 && (!second || first.ownMs >= 2 * second.ownMs)) {
    const times = `It keeps each request for ${num(first.ownMs)} ms${second ? `; ${name(second.nodeId)} takes ${second.ownMs < 1 ? 'under 1' : num(second.ownMs)} ms` : ''}.`;
    return met
      ? { nodeId: first.nodeId, title: `${name(first.nodeId)} takes the most time`, detail: `${times} That is fine for your goal. Raise the traffic or lower the goal to go further.` }
      : { nodeId: first.nodeId, title: `${name(first.nodeId)} is holding your system back`, detail: `${times} Try a shorter time, or another service to share the work.` };
  }
  return { title: 'No single part stands out as slow', detail: 'Raise the traffic to find where it starts to pile up.' };
}
