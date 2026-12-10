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

const FEATURE_LABEL: Record<string, string> = {
  translation: 'Translation',
  ai_review_auto: 'AI review (automatic)',
  ai_review: 'AI review (button)',
  picture: 'Read text in pictures',
  voice: 'Transcribe voice',
};

/** What used today's Workers AI Neurons, and the automatic AI review setting. */
function AiBreakdown({ features, limit, onSaved }: { features: { feature: string; used: number; calls: number }[]; limit: number; onSaved: () => void }) {
  const { can } = useAuth();
  const [s, setS] = useState<{ auto: boolean; autoDailyNeurons: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ aiReview: { auto: boolean; autoDailyNeurons: number } }>('/settings/ai-review').then((r) => setS(r.aiReview), () => undefined);
  }, []);
  const total = features.reduce((n, f) => n + f.used, 0);
  const editable = can('settings.usage_limits');
  return (
    <div className="space-y-3 border-t border-slate-100 bg-slate-50/60 px-5 py-4 text-sm">
      <div>
        <div className="mb-1.5 text-xs font-medium text-slate-600">Used today by</div>
        {features.length === 0 ? (
          <p className="text-xs text-slate-500">Nothing recorded yet today. (Usage from before this update is counted in the bar but not split by feature.)</p>
        ) : (
          <table className="w-full max-w-xl text-xs">
            <tbody>
              {features.map((f) => (
                <tr key={f.feature} className="border-b border-slate-200/70 last:border-0">
                  <td className="py-1 pr-3 text-slate-700">{FEATURE_LABEL[f.feature] ?? f.feature}</td>
                  <td className="py-1 pr-3 text-right tabular-nums text-slate-900">{fmtInt(Math.round(f.used))} Neurons</td>
                  <td className="py-1 pr-3 text-right tabular-nums text-slate-500">{fmtInt(f.calls)} times</td>
                  <td className="py-1 text-right tabular-nums text-slate-500">{total ? Math.round((f.used / total) * 100) : 0}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {s && (
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={s.auto} disabled={!editable} onChange={(e) => setS({ ...s, auto: e.target.checked })} className="size-4" />
            Automatic AI review
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            at most
            <input
              type="number"
              min={0}
              max={limit}
              step={100}
              value={s.autoDailyNeurons}
              disabled={!editable || !s.auto}
              onChange={(e) => setS({ ...s, autoDailyNeurons: Math.max(0, Math.round(Number(e.target.value) || 0)) })}
              className="h-8 w-24 rounded-md border border-slate-300 bg-white px-2 text-sm tabular-nums"
            />
            Neurons a day
          </label>
          {editable && (
            <Button
              className="h-8 px-3 text-xs"
              doneLabel="Saved"
              onClick={async () => {
                setError(null);
                try {
                  await api('/settings/ai-review', { method: 'PUT', json: s });
                  onSaved();
                  return true;
                } catch (e) {
                  setError(errorMessage(e));
                  return false;
                }
              }}
            >
              Save
            </Button>
          )}
          <span className="text-xs text-slate-500">About 100–250 Neurons per chat; only chats marked Review / Fail. The rest of the day stays for translation and the buttons.</span>
          {error && <span className="text-xs text-red-600">{error}</span>}
        </div>
      )}
    </div>
  );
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
  const [aiByFeature, setAiByFeature] = useState<{ feature: string; used: number; calls: number }[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ metrics: Metric[]; aiByFeature?: { feature: string; used: number; calls: number }[] }>('/usage/status').then(
      (r) => {
        setMetrics(r.metrics);
        setAiByFeature(r.aiByFeature ?? []);
      },
      (e) => setError(errorMessage(e)),
    );
  }, []);
  useEffect(load, [load]);

  return (
    <div className="space-y-6 p-8">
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
                  <span>Cloudflare free allowance: {fmt(m, m.freeAllowance)}</span>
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
            {m.metric === 'ai_neurons' && <AiBreakdown features={aiByFeature} limit={limit} onSaved={load} />}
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
