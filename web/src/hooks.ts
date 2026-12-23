import { useEffect, useRef, useState, type RefObject } from 'react';
import type { StageHandle } from './ui/Stage.js';

/** The time, renewed every second while something on screen counts. */
export function useClock(on: boolean): number {
  const [time, setTime] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    setTime(Date.now());
    const timer = setInterval(() => setTime(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return time;
}

interface Keys { select(id: null): void; drop(id: string): void; undo?(): void; redo?(): void }

/** The keyboard of a board. `drop` removes the selected part or cable. */
export function useKeys(stage: RefObject<StageHandle>, selected: string | null, keys: Keys): void {
  const latest = useRef({ selected, keys });
  latest.current = { selected, keys };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.matches('input:not([type=range]), select, textarea');
      if (typing || document.querySelector('dialog[open]')) return;
      const { selected, keys } = latest.current;
      if (e.metaKey || e.ctrlKey) {
        if (e.key.toLowerCase() !== 'z' || !keys.undo) return;
        e.preventDefault();
        if (e.shiftKey) keys.redo?.(); else keys.undo();
      } else if (e.key === 'Escape') keys.select(null);
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) { e.preventDefault(); keys.drop(selected); }
      else if (e.key === '0') stage.current?.view('fit');
      else if (e.key === '+' || e.key === '=') stage.current?.view('in');
      else if (e.key === '-') stage.current?.view('out');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stage]);
}
