/**
 * Date range picker: preset list on the left, two months side by side, From / To below, and
 * "N days selected · Clear · Apply range" at the bottom. Dates are calendar days (YYYY-MM-DD, UTC),
 * the same days the reports and the dashboard count by.
 */
import { CalendarDays, ChevronLeft, ChevronRight, Save, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { cn } from '../lib/cn';

export interface DateRange {
  from: string;
  to: string;
}

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const parse = (d: string) => Date.parse(`${d}T00:00:00Z`);
const todayIso = () => iso(Date.now());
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
  const empty = !value.from || !value.to;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn(
          'inline-flex h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-800 hover:border-slate-400 hover:bg-slate-50',
          className,
        )}
      >
        <CalendarDays className="size-4 text-slate-500" aria-hidden />
        <span className="truncate">{empty ? 'Any date' : rangeLabel(value)}</span>
      </button>
      {open && (
        <DateRangePicker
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

export function DateRangePicker({
  value,
  onApply,
  onClose,
  allowEmpty,
}: {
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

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

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4 pt-20" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Select date range"
        className="w-full max-w-[46rem] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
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
      </div>
    </div>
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
