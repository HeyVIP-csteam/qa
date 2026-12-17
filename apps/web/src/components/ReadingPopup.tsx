import { CheckCircle2, Loader2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { cn } from '../lib/cn';

export interface Progress {
  autoReading: boolean;
  chatsPerRun: number;
  manualChatsPerRun: number;
  running: boolean;
  storedToday: number;
  lastRunAt: string | null;
  waiting: number;
  workspaces: { workspace: string; waiting: number; readToday: number; oldestMs: number | null; newestMs: number | null }[];
  pastPeriod: { fromMs: number; toMs: number; queued: number; alreadyHad?: number; reachedMs?: number | null; paused?: boolean; workspacesLeft: string[] } | null;
}
interface RunResult {
  ran: boolean;
  reason?: string;
  stored: number;
  replaced: number;
  errors: string[];
}

/** Ask the pop-up to read everything that is waiting now (the "Sync now" button). */
export function startReadingAll() {
  window.dispatchEvent(new Event('icx-read-all'));
}

const timeText = (ms: number | null) =>
  ms == null ? '—' : new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Taipei' }).format(ms);

/**
 * Bottom-right pop-up while ICX chats are being read: what is waiting per workspace and about how
 * long it takes. It closes by itself when everything is read. Only for people who manage ICX.
 */
export function ReadingPopup() {
  const { can } = useAuth();
  const allowed = can('integrations.manage');
  const [p, setP] = useState<Progress | null>(null);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const manual = useRef(false);
  const dismissed = useRef(false);
  const readInRun = useRef(0);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const finish = useCallback((text: string) => {
    setDone(text);
    window.dispatchEvent(new Event('icx-read-done'));
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      setOpen(false);
      setDone(null);
    }, 3500);
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await api<Progress>('/icx/progress');
      setP((prev) => {
        // Automatic reading: show while something is waiting; say "done" once the queue is empty.
        if (!manual.current && next.autoReading) {
          if (next.waiting > 0 && !dismissed.current) {
            setOpen(true);
            setDone(null);
          } else if (next.waiting === 0 && prev && prev.waiting > 0) {
            dismissed.current = false;
            finish('All waiting chats are read.');
          }
        }
        return next;
      });
      return next;
    } catch {
      return null;
    }
  }, [finish]);

  // Background check: every 20 s while open or reading automatically, else every 2 minutes.
  useEffect(() => {
    if (!allowed) return;
    void load();
    const t = setInterval(() => void load(), open || p?.autoReading ? 20_000 : 120_000);
    return () => clearInterval(t);
  }, [allowed, load, open, p?.autoReading]);

  // "Sync now": read run after run until nothing is waiting.
  useEffect(() => {
    if (!allowed) return;
    const readAll = async () => {
      if (manual.current) {
        setOpen(true);
        return;
      }
      manual.current = true;
      dismissed.current = false;
      readInRun.current = 0;
      setError(null);
      setDone(null);
      setOpen(true);
      try {
        for (let i = 0; i < 120; i++) {
          const r = await api<RunResult>('/icx/sync', { method: 'POST' });
          if (!r.ran) {
            if (r.reason === 'locked') {
              await new Promise((ok) => setTimeout(ok, 4000)); // another run is busy: wait for it
              continue;
            }
            setError(r.reason === 'no_account' ? 'Save the Genie account first.' : r.reason === 'usage_paused' ? 'Paused: the daily free allowance is nearly used.' : r.reason === 'rate_paused' ? 'Paused: ICX asked us to slow down. It resumes in a few minutes.' : `Not read (${r.reason}).`);
            break;
          }
          readInRun.current += r.stored + r.replaced;
          const next = await load();
          if (r.errors.some((e) => e.startsWith('login'))) {
            setError('ICX sign-in failed. Check the Genie account.');
            break;
          }
          if (!next || (next.waiting === 0 && !next.pastPeriod)) {
            finish(readInRun.current ? `${readInRun.current} chat${readInRun.current === 1 ? '' : 's'} read and checked.` : 'Nothing new to read.');
            break;
          }
        }
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        manual.current = false;
      }
    };
    const h = () => void readAll();
    window.addEventListener('icx-read-all', h);
    return () => window.removeEventListener('icx-read-all', h);
  }, [allowed, load, finish]);

  if (!allowed || !open || !p) return null;
  const perMinute = p.autoReading && !manual.current ? p.chatsPerRun : p.manualChatsPerRun * 6;
  const minutes = Math.max(1, Math.ceil(p.waiting / Math.max(1, perMinute)));

  return (
    <div role="status" aria-live="polite" className="fixed right-4 bottom-4 z-40 w-[22rem] max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-4 shadow-xl">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          {done ? <CheckCircle2 className="size-5 text-emerald-600" /> : <Loader2 className="size-5 animate-spin text-brand-600 motion-reduce:animate-none" />}
          <div>
            <div className="text-sm font-semibold text-slate-900">{done ? 'All chats read' : 'Reading ICX chats'}</div>
            <div className="text-xs text-slate-500">
              {done ?? (p.waiting ? `${p.waiting} waiting · about ${minutes} min left` : p.pastPeriod ? 'Looking for chats in the past period…' : 'Checking ICX for new chats…')}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            dismissed.current = true;
            setOpen(false);
          }}
          className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          aria-label="Hide (reading goes on)"
          title="Hide (reading goes on)"
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="mt-3 space-y-2.5">
        {p.workspaces.map((w) => {
          const total = w.readToday + w.waiting;
          const pct = total ? Math.round((w.readToday / total) * 100) : 100;
          return (
            <div key={w.workspace}>
              <div className="flex items-center gap-2.5 text-xs">
                <span className="w-11 rounded-md bg-slate-100 py-0.5 text-center font-semibold text-slate-700">{w.workspace}</span>
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                  <div className={cn('h-full rounded-full transition-all duration-500', done || w.waiting === 0 ? 'bg-emerald-500' : 'bg-brand-600')} style={{ width: `${pct}%` }} />
                </div>
                <span className="w-8 text-right font-semibold text-slate-800 tabular-nums">{w.waiting}</span>
              </div>
              {w.waiting > 0 && (
                <div className="mt-0.5 pl-[3.4rem] text-[11px] text-slate-500">
                  Waiting from {timeText(w.oldestMs)} to {timeText(w.newestMs)}
                </div>
              )}
            </div>
          );
        })}
        {p.workspaces.length === 0 && !done && <p className="text-xs text-slate-500">Nothing is waiting yet.</p>}
      </div>
      {p.pastPeriod && (
        <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
          <span className="font-semibold text-slate-700">
            Reading missing chats of {timeText(p.pastPeriod.fromMs)} – {timeText(p.pastPeriod.toMs)}
            {p.pastPeriod.workspacesLeft.length ? ` (${p.pastPeriod.workspacesLeft.join(', ')} left)` : ''}
          </span>
          <br />
          {p.pastPeriod.reachedMs == null || p.pastPeriod.reachedMs > p.pastPeriod.toMs
            ? `Step 1: looking through newer chats in ICX first${p.pastPeriod.reachedMs ? ` (now at ${timeText(p.pastPeriod.reachedMs)})` : ''}. Missing chats are added once the period is reached.`
            : `Step 2: inside the period (now at ${timeText(p.pastPeriod.reachedMs)}): ${p.pastPeriod.queued} missing chats added to the reading queue, ${p.pastPeriod.alreadyHad ?? 0} were already read.`}
          {p.pastPeriod.paused && (
            <>
              <br />
              <span className="text-amber-700">Paused: today's free database allowance has no room to spare; it continues when there is room (after 08:00 at the latest).</span>
            </>
          )}
        </p>
      )}
      {error && <p className="mt-3 text-xs font-medium text-red-600">{error}</p>}
    </div>
  );
}
