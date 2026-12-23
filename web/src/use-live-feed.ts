import { useEffect, useRef } from 'react';
import type { Graph, LoadTarget } from './design.js';
import { useLive } from './live-store.js';

/** Live numbers, for as long as the system runs. Pass a new `run` object for a new start. */
export function useLiveFeed(run: { id: string; graph: Graph } | null, up: boolean, load: LoadTarget[] | undefined): void {
  const targets = useRef<LoadTarget[]>([]);
  targets.current = load ?? [];
  useEffect(() => {
    if (!run || !up) return;
    let active = true;
    let socket: WebSocket;
    let timer: ReturnType<typeof setTimeout>;
    const open = () => {
      socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/metrics/${run.id}`);
      socket.onmessage = (ev) => {
        try { useLive.getState().push(run.graph, JSON.parse(ev.data), targets.current, Date.now()); } catch { /* a broken frame: wait for the next */ }
      };
      socket.onclose = () => { if (active) timer = setTimeout(open, 1000); };
    };
    open();
    return () => { active = false; clearTimeout(timer); socket.close(); };
  }, [run, up]);
  useEffect(() => {
    const timer = setInterval(() => useLive.getState().tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
}
