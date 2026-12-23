import { useEffect, useId, useState } from 'react';

interface Props {
  label: string;
  value: number | undefined;
  min: number;
  max: number;
  whole?: boolean;
  step?: number;
  slider?: { min?: number; max: number; step: number }; // the handy range; the box takes anything from min to max
  unit?: string;
  disabled?: boolean;
  onChange(value: number): void;
  onClear?(): void; // allows an empty box
}

/** A number the person can type or slide. Only usable values are passed on, so the drawing never holds a bad one. */
export function NumberField({ label, value, min, max, whole = true, step = 1, slider, unit, disabled, onChange, onClear }: Props) {
  const id = useId();
  const stored = value === undefined ? '' : String(value);
  const [text, setText] = useState(stored);
  useEffect(() => setText((t) => (t !== '' && Number(t) === value ? t : stored)), [stored, value]);
  const problem = (t: string): string | null => {
    const n = Number(t);
    if (t.trim() === '') return onClear ? null : 'Enter a number';
    return Number.isFinite(n) && n >= min && n <= max && (!whole || Number.isInteger(n)) ? null : `Use a ${whole ? 'whole ' : ''}number from ${min} to ${max.toLocaleString('en-US')}`;
  };
  const wrong = problem(text);
  const type = (t: string) => {
    setText(t);
    if (problem(t) !== null) return;
    if (t.trim() === '') onClear?.(); else if (Number(t) !== value) onChange(Number(t));
  };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <span className="num">
        <input id={id} type="number" min={min} max={max} step={whole ? step : 'any'} value={text} disabled={disabled} aria-invalid={wrong !== null}
          aria-describedby={wrong ? `${id}-why` : undefined} onChange={(e) => type(e.target.value)} onBlur={() => { if (wrong) setText(stored); }} />
        {unit && <span>{unit}</span>}
      </span>
      {slider && <input type="range" aria-label={`${label}, slider`} min={slider.min ?? min} max={slider.max} step={slider.step} value={value ?? min} disabled={disabled} onChange={(e) => onChange(Math.max(min, Number(e.target.value)))} />}
      {wrong && <p id={`${id}-why`} className="wrong">{wrong}</p>}
    </div>
  );
}
