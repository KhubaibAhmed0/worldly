import { useEffect, useRef, useState } from 'react';

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format?: (value: number) => string;
  disabled?: boolean;
  /** Reports the uncommitted value while editing, then null once editing ends. */
  onPreviewChange?: (value: number | null) => void;
  onChange: (value: number) => void;
}

/** Slider that tracks a local draft while dragged and commits once, on release. */
export function SliderRow({
  label,
  value,
  min,
  max,
  step,
  format,
  disabled,
  onPreviewChange,
  onChange,
}: SliderRowProps) {
  const [draft, setDraft] = useState<number | null>(null);
  const draftRef = useRef<number | null>(null);
  const interactingRef = useRef(false);

  const updateDraft = (next: number | null) => {
    draftRef.current = next;
    setDraft(next);
    onPreviewChange?.(next);
  };

  const commit = () => {
    interactingRef.current = false;
    const next = draftRef.current;
    if (next === null) return;
    updateDraft(null);
    if (next !== value) onChange(next);
  };

  // Pointer release can happen outside the slider, so listen on window through the latest closure
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => {
    const handleRelease = () => commitRef.current();
    window.addEventListener('pointerup', handleRelease);
    window.addEventListener('pointercancel', handleRelease);
    return () => {
      window.removeEventListener('pointerup', handleRelease);
      window.removeEventListener('pointercancel', handleRelease);
    };
  }, []);

  const shown = draft ?? value;

  return (
    <label className="block space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-zinc-400">{label}</span>
        <span className="font-mono text-zinc-200">{format ? format(shown) : shown.toFixed(2)}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={shown}
        disabled={disabled}
        onPointerDown={() => {
          interactingRef.current = true;
        }}
        onKeyDown={() => {
          interactingRef.current = true;
        }}
        onChange={(e) => {
          const next = Number(e.target.value);
          if (interactingRef.current) updateDraft(next);
          else onChange(next);
        }}
        onKeyUp={commit}
        onBlur={commit}
        className="w-full cursor-pointer disabled:opacity-40"
      />
    </label>
  );
}

interface TextRowProps {
  label: string;
  value: string;
  disabled?: boolean;
  mono?: boolean;
  onChange: (value: string) => void;
}

/** Text field that commits on Enter or blur; Escape or an empty value reverts. */
export function TextRow({ label, value, disabled, mono, onChange }: TextRowProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);

  const updateDraft = (next: string | null) => {
    draftRef.current = next;
    setDraft(next);
  };

  const commit = () => {
    const next = draftRef.current;
    if (next === null) return;
    updateDraft(null);
    if (next.trim() && next !== value) onChange(next);
  };

  return (
    <label className="block space-y-1">
      <span className="text-[11px] text-zinc-400">{label}</span>
      <input
        type="text"
        disabled={disabled}
        value={draft ?? value}
        onChange={(e) => updateDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') updateDraft(null);
          if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
        }}
        onBlur={commit}
        className={`w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-100 focus:border-amber-500 focus:outline-none disabled:opacity-40 ${
          mono ? 'font-mono' : ''
        }`}
      />
    </label>
  );
}

interface ColorRowProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
}

/** Color picker that commits once when the picker closes rather than on every drag tick. */
export function ColorRow({ label, value, onChange }: ColorRowProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);

  const commitRef = useRef(onChange);
  commitRef.current = onChange;
  const valueRef = useRef(value);
  valueRef.current = value;

  // React's onChange is the native "input" event; the native "change" event fires on close
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const handleCommit = () => {
      const next = el.value;
      setDraft(null);
      if (next !== valueRef.current) commitRef.current(next);
    };
    el.addEventListener('change', handleCommit);
    return () => el.removeEventListener('change', handleCommit);
  }, []);

  return (
    <label className="flex items-center justify-between pt-1">
      <span className="text-[11px] text-zinc-400">{label}</span>
      <input
        ref={inputRef}
        type="color"
        value={draft ?? value}
        onChange={(e) => setDraft(e.target.value)}
        className="h-6 w-12 cursor-pointer rounded border border-zinc-700 bg-zinc-900"
      />
    </label>
  );
}
