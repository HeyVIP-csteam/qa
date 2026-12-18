import { Check, Copy, Loader2, X } from 'lucide-react';
import { useEffect, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../lib/cn';

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';

/**
 * Button. While working it turns red with a spinner (`loading`, or while an onClick that returns a
 * promise is running); when that promise finishes it turns blue with a check and `doneLabel` for
 * 2 seconds. A promise that resolves to `false` means it did not work: no "done" then.
 */
export function Button({
  variant = 'secondary',
  loading,
  doneLabel = 'Done',
  className,
  children,
  onClick,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & {
  variant?: Variant;
  loading?: boolean;
  doneLabel?: string;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => unknown;
}) {
  const [phase, setPhase] = useState<'idle' | 'working' | 'done'>('idle');
  useEffect(() => {
    if (phase !== 'done') return;
    const t = setTimeout(() => setPhase('idle'), 2000);
    return () => clearTimeout(t);
  }, [phase]);
  const working = loading || phase === 'working';
  const done = phase === 'done' && !working;
  return (
    <button
      // Never submit a surrounding form by accident (e.g. a Copy button inside a form); submit buttons say type="submit".
      type="button"
      {...props}
      onClick={(e) => {
        const r = onClick?.(e);
        if (r && typeof (r as Promise<unknown>).then === 'function') {
          setPhase('working');
          (r as Promise<unknown>).then(
            (v) => setPhase(v === false ? 'idle' : 'done'),
            () => setPhase('idle'),
          );
        }
      }}
      disabled={props.disabled || working}
      aria-busy={working || undefined}
      className={cn(
        'inline-flex h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3.5 text-sm font-medium transition-colors disabled:cursor-not-allowed',
        !working && !done && 'disabled:opacity-50',
        !working && !done && variant === 'primary' && 'bg-brand-600 text-white hover:bg-brand-700',
        !working && !done && variant === 'secondary' && 'border border-slate-300 bg-white text-slate-800 hover:border-slate-400 hover:bg-slate-50',
        !working && !done && variant === 'danger' && 'border border-red-200 bg-white text-red-700 hover:border-red-300 hover:bg-red-50',
        !working && !done && // Quiet, but still clearly a button: same height and outline as the others.
        !working && !done && variant === 'ghost' && 'border border-slate-200 bg-transparent text-slate-700 hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900',
        working && 'border border-red-300 bg-red-50 text-red-700',
        done && 'border border-brand-300 bg-brand-50 text-brand-700',
        className,
      )}
    >
      {working && <Loader2 className="size-4 animate-spin text-red-600 motion-reduce:animate-none" aria-hidden />}
      {done ? (
        <>
          <Check className="size-4" aria-hidden /> {doneLabel}
        </>
      ) : (
        children
      )}
    </button>
  );
}

/** The look of a secondary Button, for links that act as buttons (Back, Open in …). */
export const linkButton =
  'inline-flex h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3.5 text-sm font-medium text-slate-800 transition-colors hover:border-slate-400 hover:bg-slate-50';

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="font-medium text-slate-800">{label}</span>
      <div className="mt-1.5">{children}</div>
      {hint && <span className="mt-1.5 block text-xs leading-relaxed text-slate-500">{hint}</span>}
    </label>
  );
}

const control =
  'block h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 hover:border-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100 disabled:bg-slate-50';

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cn(control, props.className)} />;
}

export { Select } from './Select';

export function Alert({ tone = 'error', children }: { tone?: 'error' | 'success' | 'info'; children: ReactNode }) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'rounded-lg border px-3.5 py-2.5 text-sm leading-relaxed',
        tone === 'error' && 'border-red-200 bg-red-50 text-red-800',
        tone === 'success' && 'border-emerald-200 bg-emerald-50 text-emerald-800',
        tone === 'info' && 'border-brand-100 bg-brand-50 text-brand-700',
      )}
    >
      {children}
    </div>
  );
}

export function Badge({ tone = 'slate', children }: { tone?: 'slate' | 'green' | 'amber' | 'red' | 'blue'; children: ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium',
        tone === 'slate' && 'bg-slate-100 text-slate-700',
        tone === 'green' && 'bg-emerald-50 text-emerald-700',
        tone === 'amber' && 'bg-amber-50 text-amber-800',
        tone === 'red' && 'bg-red-50 text-red-700',
        tone === 'blue' && 'bg-brand-50 text-brand-700',
      )}
    >
      {children}
    </span>
  );
}

export function Modal({ title, onClose, children, wide, xwide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; /** For tables: almost the full window width. */ xwide?: boolean }) {
  useEffect(() => {
    // Esc closes only this dialog, not the window it was opened from (e.g. the chat review).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // An open drop-down inside the dialog closes first.
      if ((e.target as HTMLElement | null)?.closest?.('[aria-expanded="true"]')) return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  // Drawn at the top of the page (not inside the panel that opened it), so no panel can clip or trap it.
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4 pt-24" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cn('w-full rounded-xl border border-slate-200 bg-white shadow-2xl', xwide ? 'max-w-[1440px]' : wide ? 'max-w-2xl' : 'max-w-md')}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-base font-semibold text-slate-900">{title}</h2>
          <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600" aria-label="Close">
            <X className="size-4" />
          </button>
        </div>
        <div className="space-y-4 p-5">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/** Shows a one-time link with a copy button (activation / reset links are shared via internal channels). */
export function CopyLink({ link, note }: { link: string; note: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2">
      <p className="text-sm text-slate-600">{note}</p>
      <div className="flex gap-2">
        <Input readOnly value={link} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
        <Button
          onClick={async () => {
            await navigator.clipboard.writeText(link);
            setCopied(true);
          }}
        >
          {copied ? <Check className="size-4 text-emerald-600" /> : <Copy className="size-4" />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-5">
      <div className="min-w-0 flex-1 basis-80">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
        {description && <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-slate-600">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 gap-2">{actions}</div>}
    </div>
  );
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** A filter panel: labelled fields in a grid, applied with "Search". */
export function FilterPanel({
  children,
  onSearch,
  searchLabel = 'Search',
  grid,
}: {
  children: ReactNode;
  onSearch?: () => void;
  searchLabel?: string;
  /** Many fields: rows of 4, the Search button in the cell after the last field. */
  grid?: boolean;
}) {
  const button = onSearch && (
    <div className="flex shrink-0 items-end">
      <button type="submit" className="inline-flex h-9 items-center gap-2 rounded-lg bg-brand-600 px-5 text-sm font-semibold text-white hover:bg-brand-700">
        {searchLabel}
      </button>
    </div>
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSearch?.();
      }}
      className={cn(
        'min-w-0 rounded-xl border border-slate-200 bg-white p-4',
        grid ? 'grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-4 [&>*]:min-w-0' : 'flex flex-col gap-3 lg:flex-row lg:items-end lg:gap-4',
      )}
    >
      {grid ? (
        <>
          {children}
          {button}
        </>
      ) : (
        <>
          {/* All fields in one row on wide screens, the Search button at the end of it. */}
          <div className="grid min-w-0 flex-1 grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:auto-cols-[minmax(0,1fr)] lg:grid-flow-col lg:grid-cols-none [&>*]:min-w-0">{children}</div>
          {button}
        </>
      )}
    </form>
  );
}

export function FilterField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="mb-1.5 text-sm font-semibold text-slate-800">{label}</div>
      {children}
    </div>
  );
}
