import { useEffect, useState } from 'react';
import { api } from './api.js';
import type { Graph } from './design.js';

export type Check = { ok: true; compose: string } | { ok: false; message: string; nodeId?: string };
const EMPTY: Check = { ok: false, message: 'Add a part to begin' };

/** Asks the compiler whether this drawing can run, shortly after it stops changing. The last answer stays until then. */
export function useCompile(graph: Graph): Check {
  const [check, setCheck] = useState<Check>({ ok: false, message: 'Checking your design' });
  const key = JSON.stringify(graph);
  const empty = graph.nodes.length === 0;
  useEffect(() => {
    if (empty) return;
    let timer: ReturnType<typeof setTimeout>;
    let current = true;
    const ask = async () => {
      try {
        const r = await api.compile(JSON.parse(key) as Graph);
        const first = r.ok ? undefined : r.errors[0];
        if (current) setCheck(r.ok ? { ok: true, compose: r.output.compose } : { ok: false, message: first?.message ?? 'This design cannot run', ...(first?.nodeId ? { nodeId: first.nodeId } : {}) });
      } catch {
        if (!current) return;
        setCheck({ ok: false, message: 'Cannot reach the agent. Is it running?' });
        timer = setTimeout(ask, 3000);
      }
    };
    timer = setTimeout(ask, 300);
    return () => { current = false; clearTimeout(timer); };
  }, [key, empty]);
  return empty ? EMPTY : check;
}
