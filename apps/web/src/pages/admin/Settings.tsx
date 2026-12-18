import { SEVERITY_LABELS, type QaThresholds, type Severity } from '@icx/shared';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Alert, Button, Field, Input, PageHeader, Select } from '../../components/ui';
import { ApiError, api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtBytes, fmtInt } from '../../lib/charts';

interface Limit {
  warn: number;
  pause: number | null;
}
interface Def {
  key: string;
  label: string;
  unit: string;
  period: 'day' | 'month';
  freeAllowance: number;
  billedWhenExceeded: boolean;
}
interface SettingsData {
  usageLimits: Record<string, Limit>;
  usageDefinitions: Record<string, Def>;
  qaThresholds: QaThresholds;
  translation: { defaultTargetLang: string; perUserDailyNeurons: number };
  translationTargets: string[];
}

const GB = 1024 ** 3;
const problemText = (e: unknown) =>
  e instanceof ApiError && Array.isArray(e.detail) ? (e.detail as { message: string }[]).map((d) => d.message).join(' ') : errorMessage(e);

function Section({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
      <div>
        <h2 className="text-base font-semibold text-slate-900">{title}</h2>
        <p className="text-xs text-slate-500">{description}</p>
      </div>
      {children}
    </section>
  );
}

export function Settings({ embedded = false }: { embedded?: boolean } = {}) {
  const { can } = useAuth();
  const [data, setData] = useState<SettingsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<SettingsData>('/settings').then(setData, (e) => setError(errorMessage(e)));
  }, []);

  return (
    <div className="space-y-6 p-4 sm:p-6 xl:p-8">
      {!embedded && <PageHeader title="Settings" description="Every change is recorded in the activity log." />}
      {error && <Alert>{error}</Alert>}
      {data && (
        <>
          <QaSection initial={data.qaThresholds} editable={can('settings.qa_thresholds')} />
          <UsageSection limits={data.usageLimits} defs={data.usageDefinitions} editable={can('settings.usage_limits')} />
          <TranslationSection initial={data.translation} targets={data.translationTargets} editable={can('settings.usage_limits')} />
        </>
      )}
    </div>
  );
}

function QaSection({ initial, editable }: { initial: QaThresholds; editable: boolean }) {
  const [t, setT] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api('/settings/qa-thresholds', { method: 'PUT', json: t });
      setMsg({ tone: 'success', text: 'Saved. New results use these rules; existing results change only when re-checked.' });
    } catch (err) {
      setMsg({ tone: 'error', text: problemText(err) });
    } finally {
      setBusy(false);
    }
  };
  const sev: Severity[] = ['critical', 'major', 'minor', 'opportunity_for_improvement'];
  return (
    <Section title="QA judgement rules" description="How a chat is marked PASS, FAIL or REVIEW, and how its score is calculated.">
      <form onSubmit={save} className="space-y-4">
        <fieldset disabled={!editable} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" className="size-4 accent-brand-600" checked={t.failOnConfirmedCritical} onChange={(e) => setT({ ...t, failOnConfirmedCritical: e.target.checked })} />
            FAIL when there is at least one confirmed Critical mistake
          </label>
          <Field label="FAIL when confirmed Major mistakes reach">
            <Input type="number" min={1} max={20} value={t.failMajorCount} onChange={(e) => setT({ ...t, failMajorCount: Number(e.target.value) })} />
          </Field>
          <Field label="Send to REVIEW when detection confidence is below" hint="0 to 1, e.g. 0.7">
            <Input type="number" step="0.05" min={0} max={1} value={t.reviewConfidenceBelow} onChange={(e) => setT({ ...t, reviewConfidenceBelow: Number(e.target.value) })} />
          </Field>
          <Field label="Randomly sample PASS chats for review (%)" hint="Catches mistakes the rules miss. 0–50%.">
            <Input
              type="number"
              step="1"
              min={0}
              max={50}
              value={Math.round(t.passSampleRate * 100)}
              onChange={(e) => setT({ ...t, passSampleRate: Number(e.target.value) / 100 })}
            />
          </Field>
          <Field label="Repeat mistake = same agent, same rule, at least" hint="times in the report period">
            <Input type="number" min={2} max={50} value={t.repeatMistakeThreshold} onChange={(e) => setT({ ...t, repeatMistakeThreshold: Number(e.target.value) })} />
          </Field>
          <div className="sm:col-span-2">
            <p className="text-sm font-medium text-slate-700">Points deducted from 100 per confirmed mistake</p>
            <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {sev.map((s) => (
                <Field key={s} label={SEVERITY_LABELS[s]}>
                  <Input type="number" min={0} max={100} value={t.deductions[s]} onChange={(e) => setT({ ...t, deductions: { ...t.deductions, [s]: Number(e.target.value) } })} />
                </Field>
              ))}
            </div>
          </div>
        </fieldset>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        {editable && (
          <Button type="submit" variant="primary" loading={busy}>
            Save QA rules
          </Button>
        )}
      </form>
    </Section>
  );
}

function UsageSection({ limits, defs, editable }: { limits: Record<string, Limit>; defs: Record<string, Def>; editable: boolean }) {
  const [l, setL] = useState(limits);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const toInput = (d: Def, v: number) => (d.unit === 'bytes' ? +(v / GB).toFixed(2) : v);
  const fromInput = (d: Def, v: number) => (d.unit === 'bytes' ? Math.round(v * GB) : v);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api('/settings/usage-limits', { method: 'PUT', json: l });
      setMsg({ tone: 'success', text: 'Saved. Limits apply immediately.' });
    } catch (err) {
      setMsg({ tone: 'error', text: problemText(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section
      title="Free-tier usage limits"
      description="The system pauses a feature at its pause limit. Limits can be lowered, but never raised above Cloudflare's free allowance."
    >
      <form onSubmit={save} className="space-y-4">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500">
            <tr>
              <th className="py-2 pr-3 font-medium">Metric</th>
              <th className="py-2 pr-3 font-medium">Warn at</th>
              <th className="py-2 pr-3 font-medium">Pause at</th>
              <th className="py-2 font-medium">Free allowance</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {Object.values(defs).map((d) => {
              const v = l[d.key]!;
              const unit = d.unit === 'bytes' ? 'GB' : d.unit;
              return (
                <tr key={d.key}>
                  <td className="py-2 pr-3">
                    {d.label}
                    <div className="text-xs text-slate-500">per {d.period}</div>
                  </td>
                  <td className="py-2 pr-3">
                    <Input
                      type="number"
                      step="any"
                      disabled={!editable}
                      aria-label={`${d.label} warning`}
                      value={toInput(d, v.warn)}
                      onChange={(e) => setL({ ...l, [d.key]: { ...v, warn: fromInput(d, Number(e.target.value)) } })}
                    />
                  </td>
                  <td className="py-2 pr-3">
                    {v.pause === null ? (
                      <span className="text-xs text-slate-500">warn only (Cloudflare stops it, no charge)</span>
                    ) : (
                      <Input
                        type="number"
                        step="any"
                        disabled={!editable}
                        aria-label={`${d.label} pause`}
                        value={toInput(d, v.pause)}
                        onChange={(e) => setL({ ...l, [d.key]: { ...v, pause: fromInput(d, Number(e.target.value)) } })}
                      />
                    )}
                  </td>
                  <td className="py-2 text-slate-500">
                    {d.unit === 'bytes' ? fmtBytes(d.freeAllowance) : `${fmtInt(d.freeAllowance)} ${unit}`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        {editable && (
          <Button type="submit" variant="primary" loading={busy}>
            Save usage limits
          </Button>
        )}
      </form>
    </Section>
  );
}

function TranslationSection({ initial, targets, editable }: { initial: SettingsData['translation']; targets: string[]; editable: boolean }) {
  const [t, setT] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api('/settings/translation', { method: 'PUT', json: t });
      setMsg({ tone: 'success', text: 'Saved.' });
    } catch (err) {
      setMsg({ tone: 'error', text: problemText(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="Translation" description="Workers AI free translation. Each person has a daily share so one user cannot use the whole day's allowance.">
      <form onSubmit={save} className="space-y-4">
        <fieldset disabled={!editable} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <Field label="Default target language">
            <Select value={t.defaultTargetLang} onChange={(e) => setT({ ...t, defaultTargetLang: e.target.value })}>
              {targets.map((x) => (
                <option key={x} value={x}>
                  {x[0]!.toUpperCase() + x.slice(1)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Daily translation limit per person (Neurons)" hint="About 47 Neurons translate a 30-message chat.">
            <Input type="number" min={0} value={t.perUserDailyNeurons} onChange={(e) => setT({ ...t, perUserDailyNeurons: Number(e.target.value) })} />
          </Field>
        </fieldset>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        {editable && (
          <Button type="submit" variant="primary" loading={busy}>
            Save translation settings
          </Button>
        )}
      </form>
    </Section>
  );
}
