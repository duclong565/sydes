import { useEffect, useRef, useState } from 'react';
import { api, type Problem } from './api.js';
import type { Graph } from './design.js';

export type Check = { ok: true; compose: string } | { ok: false; message: string; nodeId?: string };
type Answer = { ok: true; output?: { compose: string } } | { ok: false; errors: Problem[] };
const EMPTY: Check = { ok: false, message: 'Add a part to begin' };

/** Asks the agent whether this can run, shortly after `key` stops changing. The last answer stays until then. null: nothing to ask. */
export function useCheck(key: string | null, ask: (key: string) => Promise<Answer>): Check {
  const [check, setCheck] = useState<Check>({ ok: false, message: 'Checking your design' });
  const latest = useRef(ask);
  latest.current = ask;
  useEffect(() => {
    if (key === null) return;
    let timer: ReturnType<typeof setTimeout>;
    let current = true;
    const go = async () => {
      try {
        const r = await latest.current(key);
        const first = r.ok ? undefined : r.errors[0];
        if (current) setCheck(r.ok ? { ok: true, compose: r.output?.compose ?? '' } : { ok: false, message: first?.message ?? 'This design cannot run', ...(first?.nodeId ? { nodeId: first.nodeId } : {}) });
      } catch {
        if (!current) return;
        setCheck({ ok: false, message: 'Cannot reach the agent. Is it running?' });
        timer = setTimeout(go, 3000);
      }
    };
    timer = setTimeout(go, 300);
    return () => { current = false; clearTimeout(timer); };
  }, [key]);
  return check;
}

/** The compiler's opinion of a drawing. */
export function useCompile(graph: Graph): Check {
  const empty = graph.nodes.length === 0;
  const check = useCheck(empty ? null : JSON.stringify(graph), (key) => api.compile(JSON.parse(key) as Graph));
  return empty ? EMPTY : check;
}
