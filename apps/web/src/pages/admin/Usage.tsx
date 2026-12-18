import { AlertTriangle, CheckCircle2, PauseCircle, Play } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, PageHeader, formatDateTime } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { ACCENT, ACCENT_TRACK, STATUS, fmtBytes, fmtInt } from '../../lib/charts';

interface Metric {
  metric: string;
  label: string;
  unit: string;
  period: string;
  used: number;
  reserved: number;
  warn: number;
  pause: number | null;
  freeAllowance: number;
  state: 'ok' | 'warn' | 'paused';
  billedWhenExceeded: boolean;
  resetsAt: string;
}

const fmt = (m: Metric, v: number) => (m.unit === 'bytes' ? fmtBytes(v) : fmtInt(Math.round(v)));

const STATE = {
  ok: { icon: CheckCircle2, label: 'OK', color: STATUS.good, text: 'text-emerald-700' },
  warn: { icon: AlertTriangle, label: 'Warning', color: STATUS.warning, text: 'text-amber-800' },
  paused: { icon: PauseCircle, label: 'Paused', color: STATUS.critical, text: 'text-red-700' },
} as const;

/** Meter list: one row per metric, bar = usage against the configured pause threshold. */
export function Usage() {
  const { can } = useAuth();
  const [metrics, setMetrics] = useState<Metric[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ metrics: Metric[] }>('/usage/status').then((r) => setMetrics(r.metrics), (e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  return (
    <div className="space-y-6 p-4 sm:p-6 xl:p-8">
      <PageHeader
        title="Free-tier usage"
        description="Usage against the limits this system sets for itself, below Cloudflare's free allowances. When a limit is reached the feature pauses; no paid service is ever used."
      />
      {error && <Alert>{error}</Alert>}
      <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
        {metrics.map((m) => {
          const limit = m.pause ?? m.freeAllowance;
          const total = m.used + m.reserved;
          const pct = Math.min(100, (total / limit) * 100);
          const s = STATE[m.state];
          const Icon = s.icon;
          const fill = m.state === 'ok' ? ACCENT : s.color;
          return (
            <div key={m.metric}>
            <div className="grid gap-3 p-5 md:grid-cols-[17rem_1fr_auto] md:items-center">
              <div>
                <div className="flex items-center gap-2 text-sm font-medium">
                  {m.label} {m.billedWhenExceeded && <span className="whitespace-nowrap"><Badge tone="amber">billed if exceeded</Badge></span>}
                </div>
                <div className="text-xs text-slate-500">
                  {m.period.length === 10 ? 'Today (UTC)' : 'This month'} · resets {formatDateTime(m.resetsAt)}
                </div>
              </div>
              <div>
                <div className="relative h-3 rounded-sm" style={{ background: ACCENT_TRACK }} role="meter" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={m.label}>
                  <div className="h-full rounded-sm" style={{ width: `${pct}%`, background: fill }} />
                  {m.pause !== null && (
                    <div className="absolute top-[-3px] h-[18px] w-0.5 bg-slate-500" style={{ left: `${Math.min(100, (m.warn / limit) * 100)}%` }} title={`Warning at ${fmt(m, m.warn)}`} />
                  )}
                </div>
                <div className="mt-1.5 flex justify-between text-xs text-slate-500">
                  <span className="tabular-nums">
                    {fmt(m, total)} of {fmt(m, limit)} {m.pause === null ? '(free allowance)' : 'limit'}
                  </span>
                  <span>
                    {m.metric === 'd1_rows_written' || m.metric === 'd1_rows_read'
                      ? `Workers Paid plan: included in the monthly fee (free plan: ${fmt(m, m.freeAllowance)} a day)`
                      : `Cloudflare free allowance: ${fmt(m, m.freeAllowance)}`}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-3 md:justify-end">
                <span className={`inline-flex items-center gap-1 text-sm font-medium ${s.text}`}>
                  <Icon className="size-4" style={{ color: s.color }} /> {s.label}
                </span>
                {m.state === 'paused' && can('settings.usage_limits') && (
                  <Button
                    onClick={async () => {
                      try {
                        await api(`/settings/usage/${m.metric}/resume`, { method: 'POST' });
                        load();
                      } catch (e) {
                        setError(errorMessage(e));
                      }
                    }}
                  >
                    <Play className="size-4" /> Resume
                  </Button>
                )}
              </div>
            </div>
            </div>
          );
        })}
      </div>
      <p className="text-xs text-slate-500">
        Workers AI, R2 and import usage is counted by the system before each call. Worker requests are counted by Cloudflare; this page shows
        them once account analytics are connected.
      </p>
    </div>
  );
}
