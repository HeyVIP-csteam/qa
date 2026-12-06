import { CATEGORY_LABELS } from '@icx/shared';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from 'recharts';
import type { NameType, ValueType } from 'recharts/types/component/DefaultTooltipContent';
import { Alert, Input, PageHeader, Select } from '../components/ui';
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

const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const PRESETS = [
  { id: '7', label: 'Last 7 days' },
  { id: '30', label: 'Last 30 days' },
  { id: '90', label: 'Last 90 days' },
  { id: 'custom', label: 'Custom range' },
];

// ---------------------------------------------------------------- stat tile
function Delta({ now, before, goodWhenUp, kind }: { now: number | null; before: number | null; goodWhenUp: boolean; kind: 'count' | 'rate' }) {
  if (now === null || before === null || (kind === 'count' && before === 0)) return <span className="text-xs text-slate-400">—</span>;
  const diff = kind === 'rate' ? (now - before) * 100 : ((now - before) / before) * 100;
  if (Math.abs(diff) < 0.05) {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-slate-500">
        <Minus className="size-3" /> no change
      </span>
    );
  }
  const up = diff > 0;
  const good = up === goodWhenUp;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn('inline-flex items-center gap-0.5 text-xs font-medium', good ? 'text-emerald-700' : 'text-red-700')}>
      <Icon className="size-3.5" />
      {Math.abs(diff).toFixed(1)}
      {kind === 'rate' ? ' pts' : '%'}
    </span>
  );
}

function StatTile({ label, value, sub, delta, swatch }: { label: string; value: string; sub?: ReactNode; delta?: ReactNode; swatch?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
        {swatch && <span className="size-2.5 rounded-sm" style={{ background: swatch }} aria-hidden />}
        {label}
      </div>
      <div className="mt-1 text-2xl font-semibold tabular-nums tracking-tight">{value}</div>
      {sub && <div className="text-xs text-slate-500">{sub}</div>}
      {delta && <div className="mt-1">{delta}</div>}
    </div>
  );
}

function Card({ title, subtitle, children, className }: { title: string; subtitle?: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-lg border border-slate-200 bg-white p-5', className)}>
      <h2 className="text-sm font-semibold">{title}</h2>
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
  const [preset, setPreset] = useState('30');
  const [range, setRange] = useState({ from: daysAgo(29), to: today() });
  const [teamId, setTeamId] = useState('');
  const [agentId, setAgentId] = useState('');
  const [teams, setTeams] = useState<{ id: string; name: string }[]>([]);
  const [agentList, setAgentList] = useState<{ id: string; name: string; teamId: string | null }[]>([]);
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: 'chats', asc: false });

  useEffect(() => {
    api<{ teams: { id: string; name: string }[] }>('/teams').then((r) => setTeams(r.teams), () => undefined);
    if (can('dashboard.view')) api<{ agents: { id: string; name: string; teamId: string | null }[] }>('/agents').then((r) => setAgentList(r.agents), () => undefined);
  }, [can]);

  useEffect(() => {
    const qs = new URLSearchParams({ from: range.from, to: range.to, ...(teamId ? { teamId } : {}), ...(agentId ? { agentId } : {}) });
    setError(null);
    api<DashboardData>(`/dashboard?${qs}`).then(setData, (e) => setError(errorMessage(e)));
  }, [range, teamId, agentId]);

  const choosePreset = (id: string) => {
    setPreset(id);
    if (id !== 'custom') setRange({ from: daysAgo(Number(id) - 1), to: today() });
  };

  const agents = useMemo(() => {
    if (!data?.agents) return null;
    const v = (a: NonNullable<DashboardData['agents']>[number]) => a[sort.key] ?? (sort.asc ? Infinity : -Infinity);
    return [...data.agents].sort((a, b) => (sort.asc ? v(a) - v(b) : v(b) - v(a)));
  }, [data, sort]);

  const t = data?.totals;
  const p = data?.previous;
  const maxCategory = Math.max(1, ...(data?.categories.map((c) => c.count) ?? [1]));
  const ticks = data && data.trend.length > 14 ? Math.ceil(data.trend.length / 8) - 1 : 0;

  return (
    <div className="space-y-6 p-8">
      <PageHeader title="Dashboard" description={user?.role === 'team_leader' ? 'Your team only.' : 'QA results across all teams.'} />

      {/* Filters: one row above the charts */}
      <div className="flex flex-wrap items-end gap-2">
        <Select className="w-40" value={preset} onChange={(e) => choosePreset(e.target.value)} aria-label="Date range">
          {PRESETS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label}
            </option>
          ))}
        </Select>
        {preset === 'custom' && (
          <>
            <Input type="date" className="w-40" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} aria-label="From" />
            <span className="pb-2 text-sm text-slate-500">to</span>
            <Input type="date" className="w-40" value={range.to} min={range.from} onChange={(e) => setRange({ ...range, to: e.target.value })} aria-label="To" />
          </>
        )}
        {teams.length > 1 && (
          <Select
            className="w-44"
            value={teamId}
            onChange={(e) => {
              setTeamId(e.target.value);
              setAgentId('');
            }}
            aria-label="Team"
          >
            <option value="">All teams</option>
            {teams.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </Select>
        )}
        {agentList.length > 0 && (
          <Select className="w-48" value={agentId} onChange={(e) => setAgentId(e.target.value)} aria-label="Agent">
            <option value="">All agents</option>
            {agentList
              .filter((a) => !teamId || a.teamId === teamId)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
          </Select>
        )}
      </div>

      {error && <Alert>{error}</Alert>}
      {data && t && p && t.chats === 0 && (
        <Alert tone="info">
          No evaluated chats in this period yet. Figures appear once chats are imported and checked by the QA engine.
        </Alert>
      )}

      {t && p && (
        <>
          {/* KPI row */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
            <StatTile label="Chats monitored" value={fmtInt(t.chats)} delta={<Delta now={t.chats} before={p.chats} goodWhenUp kind="count" />} />
            <StatTile label="Agents" value={fmtInt(t.agents)} sub="with chats in this period" />
            <StatTile label="QA pass rate" value={fmtPct(t.passRate)} sub={`${fmtInt(t.pass)} passed`} delta={<Delta now={t.passRate} before={p.passRate} goodWhenUp kind="rate" />} />
            <StatTile label="QA fail rate" value={fmtPct(t.failRate)} sub={`${fmtInt(t.fail)} failed`} delta={<Delta now={t.failRate} before={p.failRate} goodWhenUp={false} kind="rate" />} />
            <StatTile label="Needs review" value={fmtInt(t.review)} sub="waiting for a reviewer" />
            <StatTile label="SOP compliance" value={fmtPct(t.sopCompliance)} sub="chats with no SOP violation" delta={<Delta now={t.sopCompliance} before={p.sopCompliance} goodWhenUp kind="rate" />} />
            <StatTile label="Average QA score" value={fmtScore(t.avgScore)} sub="out of 100" />
          </div>

          <p className="-mt-3 text-xs text-slate-500">
            Arrows compare with the previous period of the same length ({fmtDay(data.range.previousFrom)} – {fmtDay(data.range.previousTo)}). Green = better, red = worse.
          </p>

          {/* Severity row */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <StatTile label="Total mistakes" value={fmtInt(t.findings)} delta={<Delta now={t.findings} before={p.findings} goodWhenUp={false} kind="count" />} />
            <StatTile label="Critical" value={fmtInt(t.critical)} swatch={SEVERITY_COLORS.critical} delta={<Delta now={t.critical} before={p.critical} goodWhenUp={false} kind="count" />} />
            <StatTile label="Major" value={fmtInt(t.major)} swatch={SEVERITY_COLORS.major} />
            <StatTile label="Minor" value={fmtInt(t.minor)} swatch={SEVERITY_COLORS.minor} />
            <StatTile label="Opportunity for improvement" value={fmtInt(t.ofi)} swatch={SEVERITY_COLORS.ofi} />
          </div>

          {/* Trends */}
          <div className="grid gap-4 xl:grid-cols-5">
            <Card title="Mistakes per day" subtitle="By severity" className="xl:col-span-3">
              <div className="mb-2 flex flex-wrap gap-4 text-xs text-slate-600" aria-label="Legend">
                {[...SEVERITY_SERIES].reverse().map((s) => (
                  <span key={s.key} className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-sm" style={{ background: s.color }} />
                    {s.name}
                  </span>
                ))}
              </div>
              <ResponsiveContainer width="100%" height={240}>
                <BarChart data={data.trend} margin={{ top: 4, right: 4, bottom: 0, left: -16 }} barCategoryGap="20%">
                  <CartesianGrid vertical={false} stroke={GRID} />
                  <XAxis dataKey="date" tickFormatter={fmtDay} interval={ticks} tick={{ fontSize: 11, fill: INK_2 }} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: INK_2 }} axisLine={false} tickLine={false} />
                  <Tooltip content={SeverityTooltip} cursor={{ fill: 'var(--color-slate-100)' }} />
                  {SEVERITY_SERIES.map((s, i) => (
                    <Bar
                      key={s.key}
                      dataKey={s.key}
                      name={s.name}
                      stackId="sev"
                      fill={s.color}
                      stroke={CHART_SURFACE}
                      strokeWidth={1}
                      radius={i === SEVERITY_SERIES.length - 1 ? [3, 3, 0, 0] : 0}
                      isAnimationActive={false}
                    />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </Card>
            <Card title="QA pass rate per day" subtitle="Passed ÷ evaluated chats" className="xl:col-span-2">
              <ResponsiveContainer width="100%" height={268}>
                <LineChart data={data.trend} margin={{ top: 4, right: 8, bottom: 0, left: -12 }}>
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

            {agents && (
              <Card title="Agent performance" subtitle="Click a column to sort" className="xl:col-span-3">
                <div className="max-h-96 overflow-y-auto">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-white text-left text-xs uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Agent</th>
                        {(
                          [
                            ['chats', 'Chats'],
                            ['avgScore', 'QA score'],
                            ['failRate', 'Fail rate'],
                            ['findings', 'Mistakes'],
                            ['critical', 'Critical'],
                          ] as [SortKey, string][]
                        ).map(([k, l]) => (
                          <th key={k} className="py-2 pr-3 font-medium">
                            <button
                              className={cn('uppercase hover:text-slate-800', sort.key === k && 'text-slate-900')}
                              onClick={() => setSort({ key: k, asc: sort.key === k ? !sort.asc : k === 'avgScore' })}
                            >
                              {l} {sort.key === k ? (sort.asc ? '↑' : '↓') : ''}
                            </button>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {agents.map((a) => (
                        <tr key={a.agentId}>
                          <td className="py-2 pr-3">
                            <div className="font-medium">{a.name}</div>
                            <div className="text-xs text-slate-500">
                              {a.agentCode}
                              {a.teamName ? ` · ${a.teamName}` : ''}
                            </div>
                          </td>
                          <td className="py-2 pr-3 tabular-nums">{a.chats}</td>
                          <td className="py-2 pr-3">
                            <div className="flex items-center gap-2">
                              <span className="h-2 w-16 rounded-sm" style={{ background: ACCENT_TRACK }} aria-hidden>
                                <span className="block h-full rounded-sm" style={{ width: `${a.avgScore ?? 0}%`, background: ACCENT }} />
                              </span>
                              <span className="tabular-nums">{fmtScore(a.avgScore)}</span>
                            </div>
                          </td>
                          <td className="py-2 pr-3 tabular-nums">{fmtPct(a.failRate)}</td>
                          <td className="py-2 pr-3 tabular-nums">{a.findings}</td>
                          <td className={cn('py-2 pr-3 tabular-nums', a.critical > 0 && 'font-semibold text-red-700')}>{a.critical}</td>
                        </tr>
                      ))}
                      {agents.length === 0 && (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-slate-500">
                            No agent activity in this period.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </Card>
            )}
          </div>
        </>
      )}
    </div>
  );
}
