import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, type LogEntry } from '../api.js';
import { labelOf } from '../design.js';
import { useDesign } from '../store.js';
import type { Run } from '../use-run.js';

const LIMIT = 500;

export function LogDrawer({ run, part, onPart, onClose }: { run: Run; part: string; onPart(id: string): void; onClose(): void }) {
  const { design, select } = useDesign();
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [held, setHeld] = useState<LogEntry[] | null>(null); // what was on screen when it was paused
  const [away, setAway] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const atEnd = useRef(true);
  const { runId } = run;

  useEffect(() => {
    if (!runId) return; // keep the last lines readable after a stop
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const r = await api.logs(runId);
        if (active) { setEntries(r.entries ?? []); setAway(false); }
      } catch { if (active) setAway(true); }
      if (active) timer = setTimeout(poll, 2000);
    };
    poll();
    return () => { active = false; clearTimeout(timer); };
  }, [runId]);

  const name = (id: string) => run.runGraph?.nodes.find((n) => n.id === id)?.label ?? labelOf(design, id);
  const source = held ?? entries;
  const parts = [...new Set([...(run.runGraph?.nodes.map((n) => n.id) ?? []), ...source.map((e) => e.nodeId)])];
  const shown = source.filter((e) => (!part || e.nodeId === part) && (!errorsOnly || e.error)).slice(-LIMIT);
  const lastLine = shown.at(-1)?.at;
  useLayoutEffect(() => { if (atEnd.current && list.current) list.current.scrollTop = list.current.scrollHeight; }, [lastLine, shown.length]);

  return (
    <section className="log" aria-label="Log">
      <header>
        <h2>Log</h2>
        <select aria-label="Show lines from" value={part} onChange={(e) => onPart(e.target.value)}>
          <option value="">All parts</option>
          {part && !parts.includes(part) && <option value={part}>{name(part)}</option>}
          {parts.map((id) => <option key={id} value={id}>{name(id)}</option>)}
        </select>
        <button className="btn small" aria-pressed={errorsOnly} onClick={() => setErrorsOnly(!errorsOnly)}>Errors only</button>
        <button className="btn small" aria-pressed={held !== null} onClick={() => { atEnd.current = true; setHeld(held ? null : entries); }}>{held ? 'Resume' : 'Pause'}</button>
        <span role="status">{held ? 'Paused' : away ? 'The agent does not answer, these lines may be old' : `${shown.length} line${shown.length === 1 ? '' : 's'}`}</span>
        <button className="btn small" onClick={onClose}>Close</button>
      </header>
      <ul ref={list} tabIndex={0} aria-label="Log lines" onScroll={(e) => { const u = e.currentTarget; atEnd.current = u.scrollHeight - u.scrollTop - u.clientHeight < 40; }}>
        {shown.map((e, i) => (
          <li key={`${e.at} ${e.nodeId} ${i}`} className={e.error ? 'error' : undefined}>
            <time dateTime={e.at}>{new Date(e.at).toLocaleTimeString('en-GB')}</time>
            <button className="link" onClick={() => select(design.nodes.some((n) => n.id === e.nodeId) ? e.nodeId : null)}>{name(e.nodeId)}</button>
            <span>{e.text}</span>
          </li>
        ))}
        {shown.length === 0 && <li className="none">{errorsOnly ? 'No errors here.' : source.length > 0 ? 'This part has not written anything yet.' : 'Nothing yet. Start the system and its parts will report here.'}</li>}
      </ul>
    </section>
  );
}
