import { businessDay } from '@icx/shared';
/**
 * Date range picker: preset list on the left, two months side by side, From / To below, and
 * "N days selected · Clear · Apply range" at the bottom. Dates are calendar days (YYYY-MM-DD, GMT+8),
 * the same days the reports and the dashboard count by (GMT+8).
 */
import { CalendarDays, ChevronLeft, ChevronRight, Save, X } from 'lucide-react';
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../lib/cn';

export interface DateRange {
  from: string;
  to: string;
}

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const parse = (d: string) => Date.parse(`${d}T00:00:00Z`);
const todayIso = () => businessDay(); // today in GMT+8
const addDays = (d: string, n: number) => iso(parse(d) + n * DAY);
const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
const addMonths = (d: string, n: number) => {
  const x = new Date(parse(monthStart(d)));
  x.setUTCMonth(x.getUTCMonth() + n);
  return iso(x.getTime());
};
const monthEnd = (d: string) => addDays(addMonths(d, 1), -1);
const fmt = (d: string) => new Date(parse(d)).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const daysBetween = (a: string, b: string) => Math.round((parse(b) - parse(a)) / DAY) + 1;

export const DATE_PRESETS = [
  { id: 'today', label: 'Today', range: (): DateRange => ({ from: todayIso(), to: todayIso() }) },
  { id: 'yesterday', label: 'Yesterday', range: (): DateRange => ({ from: addDays(todayIso(), -1), to: addDays(todayIso(), -1) }) },
  { id: '7d', label: 'Last 7 Days', range: (): DateRange => ({ from: addDays(todayIso(), -6), to: todayIso() }) },
  { id: 'month', label: 'This Month', range: (): DateRange => ({ from: monthStart(todayIso()), to: todayIso() }) },
  { id: 'lastmonth', label: 'Last Month', range: (): DateRange => ({ from: addMonths(todayIso(), -1), to: addDays(monthStart(todayIso()), -1) }) },
] as const;

/** Which preset a range is, if any ("Custom range" otherwise). */
export function presetOf(r: DateRange): string {
  return DATE_PRESETS.find((p) => {
    const x = p.range();
    return x.from === r.from && x.to === r.to;
  })?.id ?? 'custom';
}

/** Short text for the button that opens the picker. */
export function rangeLabel(r: DateRange): string {
  const p = DATE_PRESETS.find((x) => x.id === presetOf(r));
  const days = r.from === r.to ? fmt(r.from) : `${fmt(r.from)} – ${fmt(r.to)}`;
  return p ? `${p.label} (${days})` : days;
}

/** The button that shows the range and opens the picker. */
export function DateRangeButton({ value, onChange, className, allowEmpty }: { value: DateRange; onChange: (r: DateRange) => void; className?: string; allowEmpty?: boolean }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const empty = !value.from || !value.to;
  return (
    <>
      <button
        ref={btn}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={cn(
          'inline-flex h-9 items-center gap-2 rounded-lg border bg-white px-3 text-sm text-slate-800 hover:border-slate-400 hover:bg-slate-50',
          open ? 'border-brand-500 ring-2 ring-brand-100' : 'border-slate-300',
          className,
        )}
      >
        <CalendarDays className="size-4 text-slate-500" aria-hidden />
        <span className="truncate">{empty ? 'Any date' : rangeLabel(value)}</span>
      </button>
      {open && (
        <DateRangePicker
          anchor={btn}
          value={empty ? null : value}
          allowEmpty={allowEmpty}
          onClose={() => setOpen(false)}
          onApply={(r) => {
            onChange(r ?? { from: '', to: '' });
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

/** Where the dropdown goes: just below the button, kept inside the window. */
function useDropdownPosition(anchor: RefObject<HTMLElement | null>, panel: RefObject<HTMLElement | null>) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    function place() {
      const a = anchor.current?.getBoundingClientRect();
      const p = panel.current;
      if (!a || !p) return;
      const w = p.offsetWidth;
      const h = p.offsetHeight;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const left = Math.max(8, Math.min(a.left, vw - w - 8));
      let top = a.bottom + 6;
      // Not enough room below and more room above: open upwards.
      if (top + h > vh - 8 && a.top - h - 6 > 8) top = a.top - h - 6;
      setPos({ top, left });
    }
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchor, panel]);
  return pos;
}

export function DateRangePicker({
  anchor,
  value,
  onApply,
  onClose,
  allowEmpty,
}: {
  /** The button the dropdown opens under. */
  anchor: RefObject<HTMLElement | null>;
  value: DateRange | null;
  onApply: (r: DateRange | null) => void;
  onClose: () => void;
  /** Clear + Apply means "any date" (chat filters); otherwise Apply needs a range. */
  allowEmpty?: boolean;
}) {
  const [from, setFrom] = useState<string | null>(value?.from ?? null);
  const [to, setTo] = useState<string | null>(value?.to ?? null);
  const [hover, setHover] = useState<string | null>(null);
  const [preset, setPreset] = useState<string>(value ? presetOf(value) : 'custom');
  // The left month: the month of the end date, minus one, so the chosen range is in view.
  const [left, setLeft] = useState(() => addMonths(value?.from ?? todayIso(), 0));

  const panel = useRef<HTMLDivElement>(null);
  const pos = useDropdownPosition(anchor, panel);

  // Esc or a click outside the dropdown (and outside its button) closes it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panel.current?.contains(t) || anchor.current?.contains(t)) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [onClose, anchor]);

  function pickPreset(id: string) {
    setPreset(id);
    const p = DATE_PRESETS.find((x) => x.id === id);
    if (!p) return;
    const r = p.range();
    setFrom(r.from);
    setTo(r.to);
    setLeft(monthStart(r.from));
  }

  function pickDay(d: string) {
    setPreset('custom');
    if (!from || (from && to)) {
      setFrom(d);
      setTo(null);
    } else if (d < from) {
      setTo(from);
      setFrom(d);
    } else setTo(d);
  }

  const end = to ?? (from && hover && hover >= from ? hover : null);
  const count = from && to ? daysBetween(from, to) : from ? 1 : 0;

  return createPortal(
      <div
        ref={panel}
        role="dialog"
        aria-label="Select date range"
        style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, visibility: pos ? 'visible' : 'hidden' }}
        className="fixed z-50 w-[46rem] max-w-[calc(100vw-1rem)] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
      >
        {/* Title */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <CalendarDays className="size-5 text-brand-600" aria-hidden /> Select date range
          </h2>
          <button type="button" onClick={onClose} className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800" aria-label="Close">
            <X className="size-5" />
          </button>
        </div>

        <div className="flex">
          {/* Presets */}
          <nav className="w-36 shrink-0 space-y-1 border-r border-slate-200 bg-slate-50 p-2" aria-label="Quick ranges">
            {[...DATE_PRESETS.map((p) => ({ id: p.id, label: p.label })), { id: 'custom', label: 'Custom range' }].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => pickPreset(p.id)}
                aria-pressed={preset === p.id}
                className={cn(
                  'block w-full rounded-lg px-3 py-2 text-left text-sm font-medium',
                  preset === p.id ? 'bg-brand-600 text-white' : 'text-slate-700 hover:bg-slate-200/70',
                )}
              >
                {p.label}
              </button>
            ))}
          </nav>

          <div className="min-w-0 flex-1">
            {/* Two months */}
            <div className="grid grid-cols-1 gap-6 px-5 pt-4 pb-3 sm:grid-cols-2">
              {[0, 1].map((k) => (
                <Month
                  key={k}
                  month={addMonths(left, k)}
                  from={from}
                  to={end}
                  onPick={pickDay}
                  onHover={setHover}
                  prev={k === 0 ? () => setLeft(addMonths(left, -1)) : undefined}
                  next={k === 1 ? () => setLeft(addMonths(left, 1)) : undefined}
                />
              ))}
            </div>
            {/* From / To */}
            <div className="border-t border-slate-200 px-5 py-4">
              <div className="grid grid-cols-2 gap-4">
                <DateBox label="From" value={from} />
                <DateBox label="To" value={to} />
              </div>
              <p className="mt-2 text-xs text-slate-500">{from && !to ? 'Now select the end date.' : 'Select a start date, then an end date.'}</p>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-3">
          <span className="text-sm font-semibold text-slate-800">
            {count === 0 ? 'No dates selected' : `${count} day${count === 1 ? '' : 's'} selected`}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setFrom(null);
                setTo(null);
                setPreset('custom');
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
            >
              <X className="size-4" /> Clear
            </button>
            <button
              type="button"
              disabled={!(from && (to || from)) && !allowEmpty}
              onClick={() => onApply(from ? { from, to: to ?? from } : null)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand-600 px-4 text-sm font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Save className="size-4" /> Apply range
            </button>
          </div>
        </div>
      </div>,
    document.body,
  );
}

function DateBox({ label, value }: { label: string; value: string | null }) {
  return (
    <div>
      <div className="mb-1.5 text-xs font-semibold text-slate-600">{label}</div>
      <div className="flex h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900">
        <CalendarDays className="size-4 text-slate-500" aria-hidden />
        {value ? fmt(value) : <span className="font-normal text-slate-400">dd Mmm yyyy</span>}
      </div>
    </div>
  );
}

const WEEK = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

function Month({
  month,
  from,
  to,
  onPick,
  onHover,
  prev,
  next,
}: {
  month: string;
  from: string | null;
  to: string | null;
  onPick: (d: string) => void;
  onHover: (d: string | null) => void;
  prev?: () => void;
  next?: () => void;
}) {
  const days = useMemo(() => {
    const first = new Date(parse(month)).getUTCDay();
    const last = Number(monthEnd(month).slice(8));
    return [...Array<null>(first).fill(null), ...Array.from({ length: last }, (_, i) => `${month.slice(0, 8)}${String(i + 1).padStart(2, '0')}`)];
  }, [month]);
  const today = todayIso();
  const title = new Date(parse(month)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return (
    <div>
      <div className="mb-2 flex h-8 items-center justify-between">
        {prev ? (
          <button type="button" onClick={prev} aria-label="Previous month" className="grid size-8 place-items-center rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-100">
            <ChevronLeft className="size-4" />
          </button>
        ) : (
          <span className="size-8" />
        )}
        <span className="text-sm font-semibold text-slate-900">{title}</span>
        {next ? (
          <button type="button" onClick={next} aria-label="Next month" className="grid size-8 place-items-center rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-100">
            <ChevronRight className="size-4" />
          </button>
        ) : (
          <span className="size-8" />
        )}
      </div>
      <div className="grid grid-cols-7 text-center text-xs text-slate-500">
        {WEEK.map((w) => (
          <div key={w} className="py-1">
            {w}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-y-1 text-center text-sm" onMouseLeave={() => onHover(null)}>
        {days.map((d, i) => {
          if (!d) return <div key={`e${i}`} />;
          const isEdge = d === from || d === to;
          const inRange = from && to && d > from && d < to;
          return (
            <button
              key={d}
              type="button"
              onClick={() => onPick(d)}
              onMouseEnter={() => onHover(d)}
              aria-pressed={isEdge}
              aria-label={fmt(d)}
              className={cn(
                'mx-auto grid h-9 w-9 place-items-center rounded-lg tabular-nums',
                isEdge ? 'bg-brand-600 font-semibold text-white' : inRange ? 'bg-brand-50 text-brand-700' : 'text-slate-800 hover:bg-slate-100',
                !isEdge && d === today && 'ring-1 ring-brand-300',
              )}
            >
              {Number(d.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}
