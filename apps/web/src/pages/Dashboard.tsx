import { CATEGORY_LABELS, businessDay } from '@icx/shared';
import { AlertTriangle, ArrowDownRight, ArrowUpRight, CheckCircle2, Gauge, MessagesSquare, Minus, ShieldCheck, UserCheck, XCircle } from 'lucide-react';
import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, LabelList, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from 'recharts';
import type { NameType, ValueType } from 'recharts/types/component/DefaultTooltipContent';
import { Link } from 'react-router';
import { DateRangeButton, presetOf } from '../components/DateRangePicker';
import { Alert, FilterField, FilterPanel, PageHeader, Select } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ACCENT, ACCENT_TRACK, CHART_SURFACE, GRID, INK_2, SEVERITY_COLORS, fmtDay, fmtInt, fmtPct, fmtScore } from '../lib/charts';
import { cn } from '../lib/cn';

interface Totals {
  chats: number;
  agents: number;
  evaluated: number;
  pass: number;
  fail: number;
  review: number;
  /** Review chats nobody has reviewed yet. */
  pendingReview?: number;
  /** Every chat a person reviewed in the period. */
  reviewedChats?: number;
  passRate: number | null;
  failRate: number | null;
  findings: number;
  critical: number;
  major: number;
  minor: number;
  ofi: number;
  sopCompliance: number | null;
  avgScore: number | null;
}
interface DashboardData {
  range: { from: string; to: string; previousFrom: string; previousTo: string };
  totals: Totals;
  previous: Totals;
  trend: { date: string; chats: number; critical: number; major: number; minor: number; ofi: number; passRate: number | null }[];
  categories: { category: string; count: number }[];
  agents:
    | { agentId: string; name: string; agentCode: string; teamName: string | null; chats: number; evaluated: number; findings: number; critical: number; avgScore: number | null; failRate: number | null }[]
    | null;
}

const today = () => businessDay();
const daysAgo = (n: number) => businessDay(Date.now() - n * 86_400_000);
const shiftDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const longDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
const PRESETS = [
  { id: '1', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: '7', label: 'Last 7 days' },
  { id: '30', label: 'Last 30 days' },
  { id: '90', label: 'Last 90 days' },
  { id: 'custom', label: 'Custom range' },
];

// ---------------------------------------------------------------- stat tile
function Delta({ now, before, goodWhenUp, kind, vs }: { now: number | null; before: number | null; goodWhenUp: boolean; kind: 'count' | 'rate'; vs: string }) {
  if (now === null || before === null || (kind === 'count' && before === 0)) return null;
  const diff = kind === 'rate' ? (now - before) * 100 : ((now - before) / before) * 100;
  if (Math.abs(diff) < 0.05) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
        <Minus className="size-3" /> same as {vs}
      </span>
    );
  }
  const up = diff > 0;
  const good = up === goodWhenUp;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-medium',
        good ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-200' : 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-200',
      )}
    >
      <Icon className="size-3" />
      {Math.abs(diff).toFixed(1)}
      {kind === 'rate' ? ' pts' : '%'} <span className="font-normal opacity-80">vs {vs}</span>
    </span>
  );
}

function StatTile({
  label,
  value,
  sub,
  delta,
  swatch,
  icon: Icon,
  tone = 'slate',
}: {
  label: string;
  value: string;
  sub?: ReactNode;
  delta?: ReactNode;
  swatch?: string;
  icon?: ComponentType<{ className?: string }>;
  tone?: 'slate' | 'brand' | 'green' | 'red' | 'amber';
}) {
  const chip = {
    slate: 'bg-slate-100 text-slate-600',
    brand: 'bg-brand-50 text-brand-700',
    green: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-200',
    red: 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-200',
    amber: 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-200',
  }[tone];
  return (
    <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-white p-4">
      {swatch && <span className="absolute inset-y-0 left-0 w-1" style={{ background: swatch }} aria-hidden />}
      <div className="flex items-start justify-between gap-2">
        <div className="text-xs font-medium text-slate-500">{label}</div>
        {Icon && (
          <span className={cn('grid size-7 shrink-0 place-items-center rounded-lg', chip)}>
            <Icon className="size-4" />
          </span>
        )}
      </div>
      <div className="mt-1 text-3xl font-semibold tabular-nums tracking-tight">{value}</div>
      <div className="mt-1.5 flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1">
        {sub && <span className="text-xs text-slate-500">{sub}</span>}
        {delta}
      </div>
    </div>
  );
}

function Card({ title, subtitle, children, className }: { title: string; subtitle?: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-xl border border-slate-200 bg-white p-5', className)}>
      <h2 className="text-base font-semibold text-slate-900">{title}</h2>
      {subtitle && <p className="text-xs text-slate-500">{subtitle}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

// ---------------------------------------------------------------- tooltips
function SeverityTooltip({ active, payload, label }: TooltipContentProps<ValueType, NameType>) {
  if (!active || !payload?.length) return null;
  const total = payload.reduce((s, p) => s + (Number(p.value) || 0), 0);
  return (
    <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs shadow-md">
      <div className="mb-1 font-semibold">{fmtDay(String(label))}</div>
      {[...payload].reverse().map((p) => (
        <div key={String(p.dataKey)} className="flex items-center justify-between gap-6">
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm" style={{ background: p.color }} />
            {p.name}
          </span>
          <span className="tabular-nums">{p.value}</span>
        </div>
      ))}
      <div className="mt-1 flex justify-between gap-6 border-t border-slate-100 pt-1 font-medium">
        <span>Total</span>
        <span className="tabular-nums">{total}</span>
      </div>
    </div>
  );
}

function RateTooltip({ active, payload, label }: TooltipContentProps<ValueType, NameType>) {
  if (!active || !payload?.length) return null;
  const p = payload[0]!.payload as { passRate: number | null; chats: number };
  return (
    <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs shadow-md">
      <div className="font-semibold">{fmtDay(String(label))}</div>
      <div>Pass rate: {fmtPct(p.passRate)}</div>
      <div className="text-slate-500">{p.chats} chats</div>
    </div>
  );
}

const SEVERITY_SERIES = [
  { key: 'ofi', name: 'Opportunity', color: SEVERITY_COLORS.ofi },
  { key: 'minor', name: 'Minor', color: SEVERITY_COLORS.minor },
  { key: 'major', name: 'Major', color: SEVERITY_COLORS.major },
  { key: 'critical', name: 'Critical', color: SEVERITY_COLORS.critical },
] as const;

type SortKey = 'chats' | 'avgScore' | 'failRate' | 'findings' | 'critical';

// ---------------------------------------------------------------- page
export function Dashboard() {
  const { user, can } = useAuth();
  const [range, setRange] = useState({ from: today(), to: today() });
  const [trend, setTrend] = useState<DashboardData['trend'] | null>(null);
  const [workspace, setWorkspace] = useState('');
  const [agentId, setAgentId] = useState('');
  const [draft, setDraft] = useState({ from: today(), to: today(), workspace: '', agentId: '' });
  const apply = (next: typeof draft) => {
    setDraft(next);
    setRange({ from: next.from, to: next.to });
    setWorkspace(next.workspace);
    setAgentId(next.agentId);
  };
  const [teams, setTeams] = useState<{ id: string; name: string; workspace: string | null }[]>([]);
  // Currencies = the ICX workspaces of the teams this account can see (INR, PKR).
  const currencies = useMemo(() => [...new Set(teams.map((t) => t.workspace).filter((w): w is string => !!w))].sort(), [teams]);
  const [agentList, setAgentList] = useState<{ id: string; name: string; teamId: string | null }[]>([]);
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: 'chats', asc: false });
  // Day under the pointer in "Mistakes per day": its numbers are shown on the points.
  const [hoverDay, setHoverDay] = useState<number | null>(null);

  useEffect(() => {
    api<{ teams: { id: string; name: string; workspace: string | null }[] }>('/teams').then((r) => setTeams(r.teams), () => undefined);
    if (can('dashboard.view')) api<{ agents: { id: string; name: string; teamId: string | null }[] }>('/agents?kind=agent').then((r) => setAgentList(r.agents), () => undefined);
  }, [can]);

  useEffect(() => {
    const qs = new URLSearchParams({ from: range.from, to: range.to, ...(workspace ? { workspace } : {}), ...(agentId ? { agentId } : {}) });
    setError(null);
    api<DashboardData>(`/dashboard?${qs}`).then(
      (d) => {
        setData(d);
      },
      (e) => setError(errorMessage(e)),
    );
    // A single day has no trend of its own: the charts show the 7 days up to it.
    if (range.from === range.to) {
      const t = new URLSearchParams({ from: shiftDay(range.to, -6), to: range.to, ...(workspace ? { workspace } : {}), ...(agentId ? { agentId } : {}) });
      api<DashboardData>(`/dashboard?${t}`).then((d) => setTrend(d.trend), () => setTrend(null));
    } else setTrend(null);
  }, [range, workspace, agentId]);

  const singleDay = range.from === range.to;
  const which = presetOf(range);
  const vs = which === 'today' ? 'yesterday' : which === 'yesterday' ? 'the day before' : 'previous period';
  const chartTrend = (singleDay ? trend : data?.trend) ?? [];

  const agents = useMemo(() => {
    if (!data?.agents) return null;
    const v = (a: NonNullable<DashboardData['agents']>[number]) => a[sort.key] ?? (sort.asc ? Infinity : -Infinity);
    return [...data.agents].sort((a, b) => (sort.asc ? v(a) - v(b) : v(b) - v(a)));
  }, [data, sort]);

  const t = data?.totals;
  const p = data?.previous;
  const maxCategory = Math.max(1, ...(data?.categories.map((c) => c.count) ?? [1]));
  const ticks = chartTrend.length > 14 ? Math.ceil(chartTrend.length / 8) - 1 : 0;

  return (
    <div className="space-y-6 p-4 sm:p-6 xl:p-8">
      <PageHeader
        title="Dashboard"
        description={`${singleDay ? longDay(range.from) : `${longDay(range.from)} – ${longDay(range.to)}`} · ${user?.role === 'team_leader' ? 'your team only' : workspace || (currencies.length === 1 ? currencies[0] : 'all currencies')} · dates in GMT+8`}
      />

      {/* Filters: labelled fields, applied as soon as one changes */}
      <FilterPanel>
        <FilterField label="Period">
          <DateRangeButton className="w-full" value={{ from: draft.from, to: draft.to }} onChange={(r) => apply({ ...draft, ...r })} />
        </FilterField>
        {currencies.length > 1 && (
          <FilterField label="Currency">
            <Select value={draft.workspace} onChange={(e) => apply({ ...draft, workspace: e.target.value, agentId: '' })}>
              <option value="">All currencies</option>
              {currencies.map((w) => (
                <option key={w} value={w}>
                  {w}
                </option>
              ))}
            </Select>
          </FilterField>
        )}
        {agentList.length > 0 && (
          <FilterField label="Agent">
            <Select value={draft.agentId} onChange={(e) => apply({ ...draft, agentId: e.target.value })}>
              <option value="">All agents</option>
              {agentList
                .filter((a) => !draft.workspace || teams.some((t) => t.id === a.teamId && t.workspace === draft.workspace))
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </Select>
          </FilterField>
        )}
      </FilterPanel>

      {error && <Alert>{error}</Alert>}
      {data && t && p && t.chats === 0 && (
        <Alert tone="info">
          No evaluated chats in this period yet. Figures appear once chats are imported and checked by the QA engine.
        </Alert>
      )}

      {t && p && (
        <>
          {/* KPI row */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <StatTile icon={MessagesSquare} tone="brand" label="Chats monitored" value={fmtInt(t.chats)} sub={`${fmtInt(t.agents)} agent${t.agents === 1 ? '' : 's'}`} delta={<Delta now={t.chats} before={p.chats} goodWhenUp kind="count" vs={vs} />} />
            <StatTile icon={CheckCircle2} tone="green" label="QA pass rate" value={fmtPct(t.passRate)} sub={`${fmtInt(t.pass)} passed`} delta={<Delta now={t.passRate} before={p.passRate} goodWhenUp kind="rate" vs={vs} />} />
            <StatTile icon={XCircle} tone="red" label="QA fail rate" value={fmtPct(t.failRate)} sub={`${fmtInt(t.fail)} failed`} delta={<Delta now={t.failRate} before={p.failRate} goodWhenUp={false} kind="rate" vs={vs} />} />
            <StatTile icon={Gauge} tone="brand" label="Average QA score" value={fmtScore(t.avgScore)} sub="out of 100" />
            <StatTile icon={ShieldCheck} tone="green" label="SOP compliance" value={fmtPct(t.sopCompliance)} sub="chats without SOP violation" delta={<Delta now={t.sopCompliance} before={p.sopCompliance} goodWhenUp kind="rate" vs={vs} />} />
            <StatTile icon={UserCheck} tone="amber" label="Pending review" value={fmtInt(t.pendingReview ?? t.review)} sub={`waiting for a reviewer · ${fmtInt(t.reviewedChats ?? 0)} chats reviewed`} />
          </div>

          {can('chats.view') && can('reports.view') && <ReadingCard workspace={workspace} />}

          {/* Severity row */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <StatTile icon={AlertTriangle} label="Total mistakes" value={fmtInt(t.findings)} delta={<Delta now={t.findings} before={p.findings} goodWhenUp={false} kind="count" vs={vs} />} />
            <StatTile label="Critical" value={fmtInt(t.critical)} swatch={SEVERITY_COLORS.critical} delta={<Delta now={t.critical} before={p.critical} goodWhenUp={false} kind="count" vs={vs} />} />
            <StatTile label="Major" value={fmtInt(t.major)} swatch={SEVERITY_COLORS.major} delta={<Delta now={t.major} before={p.major} goodWhenUp={false} kind="count" vs={vs} />} />
            <StatTile label="Minor" value={fmtInt(t.minor)} swatch={SEVERITY_COLORS.minor} delta={<Delta now={t.minor} before={p.minor} goodWhenUp={false} kind="count" vs={vs} />} />
            <StatTile label="Opportunity" value={fmtInt(t.ofi)} swatch={SEVERITY_COLORS.ofi} />
          </div>

          {/* Trends */}
          <div className="grid gap-4 xl:grid-cols-5">
            <Card title="Mistakes per day" subtitle={singleDay ? 'By severity · the 7 days up to the selected day' : 'By severity'} className="xl:col-span-3">
              <div className="mb-2 flex flex-wrap gap-4 text-xs text-slate-600" aria-label="Legend">
                {[...SEVERITY_SERIES].reverse().map((s) => (
                  <span key={s.key} className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-sm" style={{ background: s.color }} />
                    {s.name}
                  </span>
                ))}
              </div>
              <ResponsiveContainer width="100%" height={240}>
                <LineChart
                  data={chartTrend}
                  margin={{ top: 18, right: 16, bottom: 0, left: -16 }}
                  onMouseMove={(st: { activeTooltipIndex?: number | string | null }) => setHoverDay(st?.activeTooltipIndex == null ? null : Number(st.activeTooltipIndex))}
                  onMouseLeave={() => setHoverDay(null)}
                >
                  <CartesianGrid vertical={false} stroke={GRID} />
                  <XAxis dataKey="date" tickFormatter={fmtDay} interval={ticks} tick={{ fontSize: 11, fill: INK_2 }} axisLine={false} tickLine={false} padding={{ left: 12, right: 12 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: INK_2 }} axisLine={false} tickLine={false} />
                  <Tooltip content={() => null} cursor={{ stroke: INK_2, strokeDasharray: '3 3' }} />
                  {/* One line per severity; the numbers of a day appear on its points while the pointer is on that day. */}
                  {SEVERITY_SERIES.map((s) => (
                    <Line
                      key={s.key}
                      type="monotone"
                      dataKey={s.key}
                      name={s.name}
                      stroke={s.color}
                      strokeWidth={2}
                      dot={{ r: 3, fill: s.color, stroke: CHART_SURFACE, strokeWidth: 1 }}
                      activeDot={{ r: 5, stroke: CHART_SURFACE, strokeWidth: 2 }}
                      isAnimationActive={false}
                    >
                      <LabelList
                        dataKey={s.key}
                        content={(lp: { x?: number | string; y?: number | string; value?: unknown; index?: number }) =>
                          lp.index === hoverDay && Number(lp.value) > 0 ? (
                            <text x={Number(lp.x)} y={Number(lp.y) - 8} textAnchor="middle" fontSize={11} fontWeight={600} fill={s.color} stroke={CHART_SURFACE} strokeWidth={3} paintOrder="stroke">
                              {fmtInt(Number(lp.value ?? 0))}
                            </text>
                          ) : null
                        }
                      />
                    </Line>
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </Card>
            <Card title="QA pass rate per day" subtitle={singleDay ? 'Passed ÷ evaluated chats · the 7 days up to the selected day' : 'Passed ÷ evaluated chats'} className="xl:col-span-2">
              <ResponsiveContainer width="100%" height={268}>
                <LineChart data={chartTrend} margin={{ top: 4, right: 24, bottom: 0, left: -12 }}>
                  <CartesianGrid vertical={false} stroke={GRID} />
                  <XAxis dataKey="date" tickFormatter={fmtDay} interval={ticks} tick={{ fontSize: 11, fill: INK_2 }} axisLine={false} tickLine={false} />
                  <YAxis domain={[0, 1]} tickFormatter={(v: number) => `${Math.round(v * 100)}%`} tick={{ fontSize: 11, fill: INK_2 }} axisLine={false} tickLine={false} />
                  <Tooltip content={RateTooltip} cursor={{ stroke: INK_2, strokeDasharray: '3 3' }} />
                  <Line type="monotone" dataKey="passRate" stroke={ACCENT} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: CHART_SURFACE, strokeWidth: 2 }} connectNulls isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </Card>
          </div>

          <div className="grid gap-4 xl:grid-cols-5">
            <Card title="Mistakes by category" subtitle="Ranked" className="xl:col-span-2">
              {data.categories.length === 0 ? (
                <p className="text-sm text-slate-500">No mistakes in this period.</p>
              ) : (
                <ul className="space-y-2.5">
                  {data.categories.map((c) => (
                    <li key={c.category} className="grid grid-cols-[minmax(0,10rem)_1fr_3rem] items-center gap-3 text-sm" title={`${CATEGORY_LABELS[c.category] ?? c.category}: ${c.count}`}>
                      <span className="truncate text-slate-700">{CATEGORY_LABELS[c.category] ?? c.category}</span>
                      <span className="h-2.5 rounded-sm" style={{ background: ACCENT_TRACK }}>
                        <span className="block h-full rounded-sm" style={{ width: `${(c.count / maxCategory) * 100}%`, background: ACCENT }} />
                      </span>
                      <span className="text-right tabular-nums text-slate-700">{fmtInt(c.count)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card title="Agent performance" subtitle="Each agent's chats, pass rate, score and mistakes" className="xl:col-span-3">
              <p className="text-sm leading-relaxed text-slate-600">
                Agent performance is in QA Reports, with the same period and filters, sorting, and Excel / PDF export.
              </p>
              <Link
                to={`/reports?type=agent&from=${range.from}&to=${range.to}`}
                className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-lg border border-brand-300 bg-brand-50 px-3.5 text-sm font-medium text-brand-700 hover:bg-brand-100"
              >
                Open agent performance
              </Link>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

type ReadingRow = { date: string; currency: string; inIcx: number | null; read: number; waiting: number; failed: number; missing: number; result: string };

/**
 * Reading check on the Dashboard: chats ICX Genie counted yesterday and today against chats the QA
 * system read, so missing chats are seen at once. Details in QA Reports → Reading check.
 */
function ReadingCard({ workspace }: { workspace: string }) {
  const [rows, setRows] = useState<ReadingRow[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    const today = businessDay();
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const qs = new URLSearchParams({ from: yesterday, to: today, ...(workspace ? { workspace } : {}) });
    setRows(null);
    api<{ rows: ReadingRow[]; note: string | null }>(`/reports/reading?${qs}`).then(
      (r) => {
        setRows(r.rows);
        setNote(r.note);
      },
      () => setRows([]),
    );
  }, [workspace]);
  if (rows && rows.length === 0) return null;
  const today = businessDay();
  const day = (d: string) => {
    const list = (rows ?? []).filter((r) => (d === today ? r.date === today : r.date !== today));
    return {
      inIcx: list.some((r) => r.inIcx != null) ? list.reduce((n, r) => n + (r.inIcx ?? 0), 0) : null,
      read: list.reduce((n, r) => n + r.read, 0),
      waiting: list.reduce((n, r) => n + r.waiting + r.failed, 0),
      missing: list.reduce((n, r) => n + r.missing, 0),
    };
  };
  const y = day('yesterday');
  const t = day(today);
  const slow = note && /more than the reader can read/.test(note);
  const Part = ({ title, v, live }: { title: string; v: ReturnType<typeof day>; live?: boolean }) => (
    <div className="min-w-0">
      <div className="text-xs text-slate-500">{title}</div>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
        <span>
          In ICX <b className="text-lg font-semibold tabular-nums text-slate-900">{v.inIcx == null ? '—' : fmtInt(v.inIcx)}</b>
        </span>
        <span>
          Read <b className="text-lg font-semibold tabular-nums text-slate-900">{fmtInt(v.read)}</b>
        </span>
        {live ? (
          <span className="text-slate-500">{fmtInt(v.waiting)} waiting</span>
        ) : v.missing ? (
          <span className="rounded-md bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">{fmtInt(v.missing)} missing</span>
        ) : v.inIcx != null ? (
          <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">Complete</span>
        ) : null}
      </div>
    </div>
  );
  return (
    <Link to="/reports?type=reading" className="block rounded-xl border border-slate-200 bg-white p-4 hover:border-brand-300">
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="text-sm font-semibold text-slate-800">Reading check</span>
        <span className="text-xs text-brand-700">Details ›</span>
      </div>
      {rows === null ? (
        <p className="text-sm text-slate-500">Asking ICX Genie for its chat counts…</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          <Part title="Yesterday" v={y} />
          <Part title="Today so far" v={t} live />
        </div>
      )}
      {slow && <p className="mt-2 text-xs text-red-700">ICX has more chats a day than the reader can read at its current speed.</p>}
    </Link>
  );
}

