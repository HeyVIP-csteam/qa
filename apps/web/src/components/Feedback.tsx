import { AlertTriangle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '../lib/cn';

// ---------------------------------------------------------------- confirm dialog

interface ConfirmOptions {
  title: string;
  message?: string;
  confirmLabel?: string;
  /** Red button: deleting or removing something. */
  danger?: boolean;
}
type Pending = ConfirmOptions & { resolve: (ok: boolean) => void };
let show: ((p: Pending) => void) | null = null;

/** The app's own confirmation window (instead of the browser's grey pop-up). Resolves true on confirm. */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    if (!show) return resolve(window.confirm([opts.title, opts.message].filter(Boolean).join('\n\n')));
    show({ ...opts, resolve });
  });
}

export function ConfirmHost() {
  const [p, setP] = useState<Pending | null>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    show = setP;
    return () => {
      show = null;
    };
  }, []);
  useEffect(() => {
    if (!p) return;
    okRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(false);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  function close(ok: boolean) {
    p?.resolve(ok);
    setP(null);
  }
  if (!p) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-slate-900/40 p-4 pt-[18vh]" onMouseDown={() => close(false)}>
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        className="w-full max-w-md overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex gap-3 p-5">
          <span className={cn('grid size-10 shrink-0 place-items-center rounded-full', p.danger ? 'bg-red-50 text-red-600' : 'bg-brand-50 text-brand-600')}>
            <AlertTriangle className="size-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <h2 id="confirm-title" className="text-base font-semibold text-slate-900">
              {p.title}
            </h2>
            {p.message && <p className="mt-1 text-sm text-slate-600">{p.message}</p>}
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <button type="button" onClick={() => close(false)} className="h-9 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-100">
            Cancel
          </button>
          <button
            ref={okRef}
            type="button"
            onClick={() => close(true)}
            className={cn('h-9 rounded-lg px-4 text-sm font-semibold text-white', p.danger ? 'bg-red-600 hover:bg-red-700' : 'bg-brand-600 hover:bg-brand-700')}
          >
            {p.confirmLabel ?? (p.danger ? 'Delete' : 'Continue')}
          </button>
        </div>
      </div>
    </div>
  );
}
