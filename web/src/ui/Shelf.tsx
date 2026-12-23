import { useMemo } from 'react';
import { CABLE_COLOR, pictures } from '../board/models.js';
import { KIND_NAME, type NodeType } from '../design.js';
import { useDesign } from '../store.js';

const KINDS: NodeType[] = ['service', 'lb', 'kafka', 'worker', 'db'];

/** Parts to drag onto the board. A click or Enter puts one on the first free place. */
export function Shelf({ take }: { take(kind: NodeType, e: React.PointerEvent): void }) {
  const add = useDesign((s) => s.add);
  const images = useMemo(() => pictures(KINDS), []);
  return (
    <nav className="shelf" aria-label="Parts">
      <h2>Parts</h2>
      <p>Drag onto board</p>
      <div className="bricks">
        {KINDS.map((k) => (
          <button key={k} onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); e.currentTarget.releasePointerCapture?.(e.pointerId); take(k, e); } }}
            onClick={() => add(k)}>
            {images[k] && <img src={images[k]} alt="" />}{KIND_NAME[k]}
          </button>
        ))}
      </div>
      <div className="cables">
        <h2>Cables</h2>
        <span><i style={{ background: CABLE_COLOR.request }} />Requests</span>
        <span><i style={{ background: `repeating-linear-gradient(90deg, ${CABLE_COLOR.event} 0 13px, #fff 13px 19px)` }} />Events</span>
        <span><i style={{ background: `repeating-linear-gradient(90deg, ${CABLE_COLOR.write} 0 5px, #fff 5px 10px)` }} />Writes</span>
      </div>
    </nav>
  );
}
