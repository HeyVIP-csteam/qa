import { Check, ChevronDown } from 'lucide-react';
import {
  Children,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../lib/cn';

interface Opt {
  value: string;
  label: ReactNode;
  text: string;
  disabled: boolean;
}

function textOf(n: ReactNode): string {
  if (n == null || typeof n === 'boolean') return '';
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  if (Array.isArray(n)) return n.map(textOf).join('');
  if (isValidElement<{ children?: ReactNode }>(n)) return textOf(n.props.children);
  return '';
}

function readOptions(children: ReactNode): Opt[] {
  const out: Opt[] = [];
  for (const c of Children.toArray(children)) {
    if (!isValidElement<{ value?: string | number; children?: ReactNode; disabled?: boolean }>(c)) continue;
    const label = c.props.children;
    const text = textOf(label);
    out.push({ value: c.props.value === undefined ? text : String(c.props.value), label, text, disabled: !!c.props.disabled });
  }
  return out;
}

/**
 * A drop-down with the same props as a native <select> (value, onChange(e) reading e.target.value,
 * <option> children), drawn as a rounded menu like the account menu. The menu opens in a layer
 * above the page, so tables, side panels and dialogs never clip it.
 */
export function Select({
  value,
  defaultValue,
  onChange,
  disabled,
  className,
  children,
  id,
  name,
  required,
  title,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledby,
}: SelectHTMLAttributes<HTMLSelectElement>) {
  const opts = readOptions(children);
  const [inner, setInner] = useState(String(defaultValue ?? opts[0]?.value ?? ''));
  const current = value !== undefined ? String(value) : inner;
  const selected = opts.find((o) => o.value === current) ?? opts[0];
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; up: boolean; maxH: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ s: '', t: 0 });
  const listId = useId();

  const place = useCallback(() => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom - 8;
    const above = r.top - 8;
    const want = Math.min(288, opts.length * 36 + 12);
    const up = below < want && above > below;
    setPos({ left: r.left, top: up ? r.top - 6 : r.bottom + 6, width: r.width, up, maxH: Math.max(120, Math.min(288, up ? above : below)) });
  }, [opts.length]);

  useLayoutEffect(() => {
    if (!open) return;
    place();
    const onMove = (e: Event) => {
      if (list.current && e.target instanceof Node && list.current.contains(e.target)) return;
      place();
    };
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btn.current?.contains(t) && !list.current?.contains(t)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  function choose(o: Opt) {
    if (o.disabled) return;
    setOpen(false);
    btn.current?.focus();
    if (o.value === current) return;
    if (value === undefined) setInner(o.value);
    const target = { value: o.value, name: name ?? '', id: id ?? '' };
    onChange?.({ target, currentTarget: target } as unknown as ChangeEvent<HTMLSelectElement>);
  }

  function openAt() {
    if (disabled || opts.length === 0) return;
    setActive(Math.max(0, opts.findIndex((o) => o.value === current)));
    setOpen(true);
  }

  function step(from: number, dir: 1 | -1) {
    for (let i = 1; i <= opts.length; i++) {
      const j = (from + dir * i + opts.length) % opts.length;
      if (!opts[j]!.disabled) return j;
    }
    return from;
  }

  function onKey(e: KeyboardEvent) {
    if (disabled) return;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        openAt();
      }
      return;
    }
    if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      setOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => step(a, 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => step(a, -1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActive(step(opts.length - 1, 1));
    } else if (e.key === 'End') {
      e.preventDefault();
      setActive(step(0, -1));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const o = opts[active];
      if (o) choose(o);
    } else if (e.key.length === 1) {
      // Type the first letters of an option to jump to it.
      const now = Date.now();
      typed.current = { s: (now - typed.current.t < 700 ? typed.current.s : '') + e.key.toLowerCase(), t: now };
      const i = opts.findIndex((o) => !o.disabled && o.text.toLowerCase().startsWith(typed.current.s));
      if (i >= 0) setActive(i);
    }
  }

  return (
    <>
      <button
        ref={btn}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledby}
        aria-required={required || undefined}
        title={title}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openAt())}
        onKeyDown={onKey}
        className={cn(
          'flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-3 text-left text-sm text-slate-900 transition-colors hover:border-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100 disabled:cursor-not-allowed disabled:opacity-60',
          open && 'border-brand-500 ring-2 ring-brand-100',
          className,
        )}
      >
        <span className="min-w-0 flex-1 truncate">{selected?.label ?? ''}</span>
        <ChevronDown className={cn('size-4 shrink-0 text-slate-400 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {name && <input type="hidden" name={name} value={current} />}
      {open &&
        pos &&
        createPortal(
          <ul
            ref={list}
            id={listId}
            role="listbox"
            aria-label={ariaLabel}
            className={cn('fixed z-[200] overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl', pos.up && '-translate-y-full')}
            style={{ left: pos.left, top: pos.top, minWidth: Math.max(pos.width, 160), maxWidth: Math.max(pos.width, 360), maxHeight: pos.maxH }}
          >
            {opts.map((o, i) => {
              const isSel = o.value === current;
              return (
                <li
                  key={`${o.value}-${i}`}
                  data-i={i}
                  role="option"
                  aria-selected={isSel}
                  aria-disabled={o.disabled || undefined}
                  onMouseEnter={() => !o.disabled && setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(o)}
                  className={cn(
                    'flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm',
                    o.disabled ? 'cursor-not-allowed text-slate-400' : isSel ? 'font-medium text-brand-700' : 'text-slate-700',
                    i === active && !o.disabled && (isSel ? 'bg-brand-50' : 'bg-slate-100'),
                    i !== active && isSel && 'bg-brand-50/60',
                  )}
                >
                  <span className="min-w-0 truncate">{o.label}</span>
                  {isSel && <Check className="size-4 shrink-0" aria-hidden />}
                </li>
              );
            })}
          </ul>,
          document.body,
        )}
    </>
  );
}
