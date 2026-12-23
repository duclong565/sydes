import { useEffect, useRef, type ReactNode } from 'react';

export function Dialog({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    // Not closed on unmount: that would report a close to the next one React mounts.
    if (d.showModal) { if (!d.open) d.showModal(); } else d.setAttribute('open', '');
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onClose={onClose}>
      <header><h2>{title}</h2><button className="btn small" onClick={() => { if (ref.current?.close) ref.current.close(); else onClose(); }}>Close</button></header>
      {children}
    </dialog>
  );
}
