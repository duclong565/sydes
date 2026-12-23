import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Board, type BoardEvents, type BoardScene } from '../board/board.js';
import { PILE, SLOW } from '../board/rules.js';
import type { NodeType } from '../design.js';

export interface StageHandle { take(kind: NodeType, e: { clientX: number; clientY: number }): void; view(what: 'fit' | 'in' | 'out' | 'full'): void; celebrate(): void }
/** What a person can do to the drawing; whoever owns the drawing decides what happens. */
export type BoardActions = Omit<BoardEvents, 'say' | 'zoom' | 'scale'>;
interface Props { scene: BoardScene; actions: BoardActions; hint: string; logOpen?: boolean; onLog?(): void }

const calm = () => matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const Icon = ({ d }: { d: string }) => <svg viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;

/** Holds the 3D board and passes what the person does there to the drawing. */
export const Stage = forwardRef<StageHandle, Props>(function Stage({ scene, actions, hint, logOpen, onLog }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const board = useRef<Board | null>(null);
  const latest = useRef(scene);
  latest.current = scene;
  const act = useRef(actions);
  act.current = actions;
  const [missing, setMissing] = useState(false);
  const [message, setMessage] = useState<{ text: string; problem: boolean } | null>(null);
  const [percent, setPercent] = useState(100);
  const [perCube, setPerCube] = useState(1);
  const [tool, setTool] = useState<'turn' | 'move'>('turn');

  useEffect(() => {
    const on: BoardEvents = {
      select: (id) => act.current.select(id),
      move: (id, x, z) => act.current.move(id, x, z),
      add: (kind, x, z) => act.current.add(kind, x, z),
      connect: (from, to) => act.current.connect(from, to),
      remove: (id) => act.current.remove(id),
      resize: (w, h) => act.current.resize(w, h),
      free: (id, kind, x, z) => act.current.free(id, kind, x, z),
      may: (from, to) => act.current.may(from, to),
      smallest: () => act.current.smallest(),
      say: (text, problem = false) => setMessage(text === null ? null : { text, problem }),
      zoom: setPercent,
      scale: setPerCube,
    };
    try { board.current = new Board(host.current!, on, calm()); } catch (e) { console.error(e); setMissing(true); return; }
    board.current.show(latest.current);
    return () => { board.current?.dispose(); board.current = null; };
  }, []);
  useEffect(() => { board.current?.show(scene); }, [scene]);
  useEffect(() => { board.current?.tool(tool); }, [tool]);
  // A complaint about one move is out of date after a while.
  useEffect(() => {
    if (!message?.problem) return;
    const timer = setTimeout(() => setMessage(null), 6000);
    return () => clearTimeout(timer);
  }, [message]);
  useImperativeHandle(ref, () => ({
    take: (kind, e) => board.current?.take(kind, e),
    view: (what) => board.current?.view(what),
    celebrate: () => board.current?.celebrate(),
  }), []);

  const view = (what: 'fit' | 'in' | 'out' | 'full') => board.current?.view(what);
  const moving = scene.flow !== null && Object.values(scene.flow.rate).some((r) => r > 0);
  const cut = moving && Object.values(scene.flow!.inside).some((n) => n / perCube > PILE);
  const speed = `${calm() ? '' : `Shown at 1/${SLOW} speed. `}${perCube === 1 ? 'Each cube is 1 request.' : `Each cube is ${perCube.toLocaleString('en-US')} requests.`}${cut ? ' Tall piles are cut short.' : ''}`;
  return (
    <main className="stage">
      <div className="board" ref={host} />
      {missing && <p className="missing" role="alert">This browser cannot show 3D graphics (WebGL is off), so the board cannot be drawn. Turn on hardware acceleration, or open sydes in another browser.</p>}
      {(message || moving || hint) && <p className="say" role="status" data-problem={message?.problem || undefined}>{message?.text ?? (moving ? speed : hint)}</p>}
      <div className="tools" role="toolbar" aria-label="View">
        <div className="group">
          <button className="btn" aria-pressed={tool === 'turn'} title="Dragging empty space turns the board" onClick={() => setTool('turn')}>Turn</button>
          <button className="btn" aria-pressed={tool === 'move'} title="Dragging empty space moves the board" onClick={() => setTool('move')}>Move</button>
        </div>
        <div className="group">
          <button className="btn square" aria-label="Zoom out" title="Zoom out" onClick={() => view('out')}><Icon d="M5 12h14" /></button>
          <button className="btn percent" title="Zoom to 100%" onClick={() => view('full')}>{percent}%</button>
          <button className="btn square" aria-label="Zoom in" title="Zoom in" onClick={() => view('in')}><Icon d="M5 12h14M12 5v14" /></button>
        </div>
        <button className="btn" title="Show the whole board" onClick={() => view('fit')}>Reset view</button>
        {onLog && <button className="btn" aria-pressed={logOpen} onClick={onLog}>Log</button>}
      </div>
    </main>
  );
});
