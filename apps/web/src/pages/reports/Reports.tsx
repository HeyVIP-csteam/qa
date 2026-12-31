import { BUSINESS_UTC_OFFSET_HOURS } from '@icx/shared';
import { FileSpreadsheet, Printer, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { DateRangeButton } from '../../components/DateRangePicker';
import { Alert, Button, FilterField, FilterPanel, Input, Modal, PageHeader, Select } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { CHART_SURFACE, GRID, INK_2, fmtDay, fmtInt } from '../../lib/charts';
import { CartesianGrid, LabelList, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { cn } from '../../lib/cn';
import { exportExcel, printReport } from './export';
import { ChatReviewModal } from '../monitoring/ChatReview';

export type Kind = 'text' | 'int' | 'pct' | 'score' | 'dec2' | 'date' | 'chat';
export interface Column {
  key: string;
  label: string;
  kind: Kind;
}
export interface ChatRef {
  chatId: string;
  seq: number;
  label: string;
}
export type Row = Record<string, unknown> & { drill?: Record<string, string> };
export interface ReportData {
  type: string;
  title: string;
  range: { from: string; to: string };
  columns: Column[];
  rows: Row[];
  totals: Row | null;
  note: string | null;
  truncated: boolean;
  generatedAt: string;
  /** Reading check: the search for missing chats running now, and what the last one found. */
  search?: {
    running: { fromMs: number; toMs: number; queued: number; alreadyHad?: number; reachedMs?: number; pausedAt?: string | null; workspaces: { key: string; offset: number }[] } | null;
    last: { fromMs: number; toMs: number; queued: number; alreadyHad: number; finishedAt: string; done: { workspace: string; pages: number; why: string }[] } | null;
    earlier?: { players?: number; found?: number } | null;
  } | null;
}

const DESCRIPTIONS: Record<string, string> = {
  daily: 'Results per day, for the dates you choose',
  weekly: 'Results per week (Monday to Sunday)',
  monthly: 'Results per month',
  agent: 'Each agent’s QA results',
  team: 'Each team’s QA results',
  category: 'Which kinds of mistakes happen most',
  sop: 'Which SOP rules are broken most',
  critical: 'Every critical finding, with the message',
  repeat: 'Agents breaking the same rule again and again',
  reading: 'Chats in ICX against chats read: is anything missing?',
};

const iso = (d: Date) => d.toISOString().slice(0, 10);
function preset(p: string): { from: string; to: string } {
  const now = new Date(Date.now() + BUSINESS_UTC_OFFSET_HOURS * 3_600_000); // GMT+8 calendar
  const today = iso(now);
  if (p === '7') return { from: iso(new Date(now.getTime() - 6 * 86_400_000)), to: today };
  if (p === 'month') return { from: `${today.slice(0, 7)}-01`, to: today };
  if (p === 'lastmonth') {
    const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
    return { from: iso(first), to: iso(last) };
  }
  if (p === '90') return { from: iso(new Date(now.getTime() - 89 * 86_400_000)), to: today };
  return { from: iso(new Date(now.getTime() - 29 * 86_400_000)), to: today };
}

export function formatCell(v: unknown, kind: Kind): string {
  if (v === null || v === undefined || v === '') return '—';
  if (kind === 'pct') return `${(Number(v) * 100).toFixed(1)}%`;
  if (kind === 'score') return Number(v).toFixed(1);
  if (kind === 'dec2') return Number(v).toFixed(2);
  if (kind === 'int') return fmtInt(Number(v));
  if (kind === 'chat') return (v as ChatRef).label;
  return String(v);
}

const FILTER_KEYS = ['from', 'to', 'q', 'workspace', 'teamId', 'agentId', 'severity', 'category', 'review', 'ruleCode'] as const;
type FilterKey = (typeof FILTER_KEYS)[number];
type Filters = Record<FilterKey, string>;
/** Finding filters only exist on reports built from single findings; the others show the first five. */
const ONLY_FOR: Partial<Record<FilterKey, string[]>> = {
  severity: ['category', 'sop', 'repeat'],
  category: ['critical', 'sop', 'repeat'],
  review: ['critical'],
  ruleCode: ['critical', 'category', 'repeat'],
};
const SEVERITY_TEXT: Record<string, string> = { critical: 'Critical', major: 'Major', minor: 'Minor', opportunity_for_improvement: 'Opportunity' };
const REVIEW_TEXT: Record<string, string> = { not_reviewed: 'Pending review', reviewed: 'Reviewed', confirmed: 'Confirmed', rejected: 'Rejected' };

export function Reports() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const type = params.get('type') ?? 'daily';
  const initial = preset('30');
  const from = params.get('from') ?? initial.from;
  const to = params.get('to') ?? initial.to;
  // Every filter lives in the URL; the panel edits a draft that "Search" applies.
  const applied = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) ?? ''])) as Filters;
  applied.from = from;
  applied.to = to;
  const { teamId, agentId } = applied;
  const [types, setTypes] = useState<{ type: string; title: string }[]>([]);
  const [teams, setTeams] = useState<{ id: string; name: string; workspace: string | null }[]>([]);
  const [agents, setAgents] = useState<{ id: string; name: string; teamId: string | null }[]>([]);
  const [options, setOptions] = useState<{ rules: { code: string; title: string }[]; categories: { id: string; label: string }[]; currencies: string[] }>({
    rules: [],
    categories: [],
    currencies: [],
  });
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Filters>(applied);
  const appliedKey = FILTER_KEYS.map((k) => applied[k]).join('|');
  useEffect(() => setDraft(applied), [appliedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = (k: FilterKey) => !ONLY_FOR[k] || ONLY_FOR[k]!.includes(type);
  const [drill, setDrill] = useState<{ title: string; filters: Record<string, string> } | null>(null);

  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
    setParams(next, { replace: true });
  };

  useEffect(() => {
    void api<{ types: { type: string; title: string }[] }>('/reports').then((r) => setTypes(r.types), (e) => setError(errorMessage(e)));
    void api<{ teams: { id: string; name: string; workspace: string | null }[] }>('/teams').then((r) => setTeams(r.teams), () => undefined);
    void api<typeof options>('/reports/options').then(setOptions, () => undefined);
    void api<{ agents: { id: string; name: string; teamId: string | null }[] }>('/agents?kind=agent').then((r) => setAgents(r.agents), () => undefined);
  }, []);

  // Only the filters this report uses are sent (finding filters exist for finding-based reports).
  const activeFilters = useMemo(() => {
    const out: Record<string, string> = {};
    for (const k of FILTER_KEYS) if (applied[k] && (k === 'from' || k === 'to' || shown(k))) out[k] = applied[k];
    if (type === 'team') delete out.agentId;
    return out;
  }, [appliedKey, type]); // eslint-disable-line react-hooks/exhaustive-deps
  const qs = useMemo(() => new URLSearchParams(activeFilters).toString(), [activeFilters]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api<ReportData>(`/reports/${type}?${qs}`));
      setError(null);
    } catch (e) {
      setData(null);
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [type, qs]);
  useEffect(() => {
    if (types.length && !types.some((t) => t.type === type)) set({ type: types[0]!.type });
    else void load();
  }, [load, types]); // eslint-disable-line react-hooks/exhaustive-deps

  async function doExport(format: 'xlsx' | 'pdf') {
    if (!data) return;
    try {
      const { from: _f, to: _t, ...filters } = activeFilters;
      await api('/reports/exports', { json: { type: data.type, format, from, to, filters } });
      const filterText = [
        filters.q && `Search: ${filters.q}`,
        filters.workspace && `Currency: ${filters.workspace}`,
        teamId && filters.teamId && `Team: ${teams.find((t) => t.id === teamId)?.name}`,
        agentId && filters.agentId && `Agent: ${agents.find((a) => a.id === agentId)?.name}`,
        filters.severity && `Severity: ${SEVERITY_TEXT[filters.severity]}`,
        filters.category && `Category: ${options.categories.find((x) => x.id === filters.category)?.label ?? filters.category}`,
        filters.review && `Status: ${REVIEW_TEXT[filters.review]}`,
        filters.ruleCode && `Rule: ${filters.ruleCode}`,
      ]
        .filter(Boolean)
        .join(' · ');
      if (format === 'xlsx') await exportExcel(data, filterText);
      else printReport(data, filterText);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const canDrill = can('chats.view');
  const draftTeams = teams.filter((t) => !draft.workspace || t.workspace === draft.workspace);
  const upd = (patch: Partial<Filters>) => setDraft({ ...draft, ...patch });
  // A list or the period applies at once (the report is worked out again); typed search waits for "Search" / Enter.
  const pick = (patch: Partial<Filters>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    set(next as unknown as Record<string, string>);
  };
  const selectCls = 'h-9 rounded-md border border-slate-300 bg-white px-2 text-sm';

  return (
    <div className="flex h-full min-h-0">
      <nav className="relative w-52 shrink-0 space-y-1.5 overflow-y-auto border-r border-slate-200 bg-white p-3" aria-label="Report types">
        <div className="px-2 pb-2 text-xs font-semibold text-slate-500">Reports</div>
        {can('chats.view') && (
          <Link
            to="/reports/qa-report"
            className="block w-full rounded-lg border border-slate-200 bg-slate-900 px-3 py-2 text-left text-white transition-colors hover:bg-slate-800"
          >
            <div className="text-sm font-medium">QA mistake report</div>
            <div className="text-xs text-slate-300">Build a report to download as HTML or save as PDF</div>
          </Link>
        )}
        {types.map((t) => (
          <button
            key={t.type}
            onClick={() => set({ type: t.type })}
            aria-current={t.type === type ? 'page' : undefined}
            className={cn(
              'block w-full rounded-lg border px-3 py-2 text-left transition-colors',
              t.type === type ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50',
            )}
          >
            <div className="text-sm font-medium">{t.title}</div>
            <div className="text-xs text-slate-500">{DESCRIPTIONS[t.type]}</div>
          </button>
        ))}
      </nav>

      <div className="relative min-w-0 flex-1 space-y-5 overflow-y-auto p-4 sm:p-5 xl:p-6">
        <PageHeader
          title={data?.title ?? 'QA Reports'}
          description={DESCRIPTIONS[type]}
          actions={
            can('reports.export') && (
              <>
                <Button onClick={() => void doExport('xlsx')} disabled={!data || loading}>
                  <FileSpreadsheet className="size-4" /> Excel
                </Button>
                <Button onClick={() => void doExport('pdf')} disabled={!data || loading} title="Opens a print view: choose “Save as PDF”">
                  <Printer className="size-4" /> PDF
                </Button>
              </>
            )
          }
        />

        <FilterPanel grid onSearch={() => set(draft)}>
{type !== 'reading' && (
          <FilterField label="Agent (name, email or Agent ID)">
            <div className="relative">
              <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-slate-400" />
              <Input className="pl-8" placeholder="Name, email or Agent ID" value={draft.q} onChange={(e) => upd({ q: e.target.value })} />
            </div>
          </FilterField>
          )}
          <FilterField label="Period">
            <DateRangeButton className="w-full" value={{ from: draft.from, to: draft.to }} onChange={(r) => pick(r)} />
          </FilterField>
          <FilterField label="Currency">
            <Select value={draft.workspace} onChange={(e) => pick({ workspace: e.target.value, teamId: '', agentId: '' })}>
              <option value="">All currencies</option>
              {options.currencies.map((w) => (
                <option key={w} value={w}>
                  {w}
                </option>
              ))}
            </Select>
          </FilterField>
{type !== 'reading' && (
          <FilterField label="Team">
            <Select value={draft.teamId} onChange={(e) => pick({ teamId: e.target.value, agentId: '' })}>
              <option value="">All teams</option>
              {draftTeams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </FilterField>
          )}
          {shown('severity') && (
            <FilterField label="Severity">
              <Select value={draft.severity} onChange={(e) => pick({ severity: e.target.value })}>
                <option value="">All severities</option>
                {Object.entries(SEVERITY_TEXT).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            </FilterField>
          )}
          {shown('category') && (
            <FilterField label="Mistake category">
              <Select value={draft.category} onChange={(e) => pick({ category: e.target.value })}>
                <option value="">All categories</option>
                {options.categories.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </Select>
            </FilterField>
          )}
          {shown('review') && (
            <FilterField label="Status">
              <Select value={draft.review} onChange={(e) => pick({ review: e.target.value })}>
                <option value="">All</option>
                {Object.entries(REVIEW_TEXT).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            </FilterField>
          )}
          {shown('ruleCode') && (
            <FilterField label="SOP rule">
              <Select value={draft.ruleCode} onChange={(e) => pick({ ruleCode: e.target.value })}>
                <option value="">All rules</option>
                {options.rules.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.code}
                    {r.title ? ` · ${r.title}` : ''}
                  </option>
                ))}
              </Select>
            </FilterField>
          )}
        </FilterPanel>
        <p className="-mt-2 text-xs text-slate-500">Dates are in GMT+8 (Taipei): each chat counts on the day it ended.</p>

        {error && <Alert>{error}</Alert>}
        {data?.type === 'reading' && data.rows.length > 0 && <ReadingOverview data={data} />}
        {data?.note && <p className="text-sm text-slate-600">{data.note}</p>}
        {data?.totals && data.totals.found !== undefined && (
          <ReviewCards
            t={data.totals}
            onOpen={
              canDrill
                ? (cell) => {
                    const { extra, what } = drillOf(cell);
                    setDrill({ title: `${data.title}${what}`, filters: { ...activeFilters, ...(data.type === 'critical' ? { severity: 'critical' } : {}), ...extra } });
                  }
                : undefined
            }
          />
        )}
        {data && canDrill && data.rows.some((r) => r.drill) && <p className="text-xs text-slate-500">Click a row to see its findings, or click a number (Total found, Pending review, Reviewed, Confirmed, Rejected, Critical, Major, Minor) to see only those. One chat opens straight away for review. Critical / Major / Minor count confirmed mistakes; columns marked (auto) are the rule engine's verdict before any review.</p>}
        {data && (
          <ReportTable
            data={data}
            loading={loading}
            onDrill={
              canDrill
                ? (row, cell) => {
                    const label = String(row.name ?? row.label ?? row.ruleCode ?? row.period ?? row.agent ?? '');
                    const { extra, what } = drillOf(cell);
                    setDrill({ title: `${data.title}: ${label}${what}`, filters: { ...activeFilters, ...row.drill, ...extra } });
                  }
                : undefined
            }
          />
        )}
        {data && !data.rows.length && !loading && <p className="text-sm text-slate-500">No data for this period. Reports only count chats that the rule engine has checked.</p>}
        {data?.truncated && <Alert tone="info">Only the first 500 rows are shown. Choose a shorter period to see all of them.</Alert>}
      </div>

      {drill && <DrillModal title={drill.title} filters={drill.filters} onClose={() => setDrill(null)} />}
    </div>
  );
}

/** Numbers that open only their findings. */
const CLICK_CELLS: Record<string, string> = {
  found: 'Show everything found',
  pending: 'Show the findings nobody has reviewed yet',
  reviewed: 'Show the reviewed findings',
  confirmed: 'Show the confirmed mistakes',
  rejected: 'Show the rejected findings',
  critical: 'Show the confirmed Critical mistakes',
  major: 'Show the confirmed Major mistakes',
  minor: 'Show the confirmed Minor mistakes',
  fail: 'Show the failed chats',
};
/** The filters a clicked number opens with, and its name in the window title. */
function drillOf(cell?: string): { extra: Record<string, string>; what: string } {
  const sev = cell === 'critical' || cell === 'major' || cell === 'minor';
  const extra: Record<string, string> =
    cell === 'pending' ? { review: 'not_reviewed' } : cell === 'reviewed' ? { review: 'reviewed' } : cell === 'confirmed' || cell === 'rejected' ? { review: cell } : sev ? { review: 'confirmed', severity: cell } : cell === 'fail' ? { result: 'fail' } : {};
  const names: Record<string, string> = { found: 'Total found', pending: 'Pending review', reviewed: 'Reviewed', confirmed: 'Confirmed', rejected: 'Rejected', critical: 'Confirmed Critical', major: 'Confirmed Major', minor: 'Confirmed Minor', fail: 'Failed chats' };
  return { extra, what: cell && names[cell] ? ` · ${names[cell]}` : '' };
}

/** The review numbers of the whole report, as cards; each opens its findings. */
function ReviewCards({ t, onOpen }: { t: Record<string, unknown>; onOpen?: (cell: string) => void }) {
  const n = (k: string) => Number(t[k] ?? 0);
  const pctOf = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : '—');
  const cards: { key: string; label: string; value: string; note: React.ReactNode; dot?: string; click?: string }[] = [
    { key: 'found', label: 'Total found', value: fmtInt(n('found')), note: t.chats !== undefined ? `in ${fmtInt(n('chats'))} chats checked` : 'confirmed + rejected + pending', dot: '#2563eb', click: 'found' },
    { key: 'pending', label: 'Pending review', value: fmtInt(n('pending')), note: `${pctOf(n('pending'), n('found'))} of found`, dot: '#f5b041', click: 'pending' },
    {
      key: 'reviewed',
      label: 'Reviewed',
      value: fmtInt(n('reviewed')),
      note: (
        <>
          <span className="mb-1 block h-1.5 overflow-hidden rounded-full bg-slate-100">
            <span className="block h-full rounded-full bg-emerald-500" style={{ width: n('found') ? `${(n('reviewed') / n('found')) * 100}%` : 0 }} />
          </span>
          Review progress {pctOf(n('reviewed'), n('found'))}
        </>
      ),
      click: 'reviewed',
    },
    { key: 'confirmed', label: 'Confirmed mistakes', value: fmtInt(n('confirmed')), note: `Critical ${fmtInt(n('critical'))} · Major ${fmtInt(n('major'))} · Minor ${fmtInt(n('minor'))}`, dot: '#dc3c3d', click: 'confirmed' },
    { key: 'rejected', label: 'Rejected', value: fmtInt(n('rejected')), note: `Accuracy ${pctOf(n('confirmed'), n('reviewed'))} (confirmed ÷ reviewed)`, dot: '#94a3b8', click: 'rejected' },
    ...(t.per100 !== undefined ? [{ key: 'per100', label: 'Mistakes / 100 chats', value: t.per100 == null ? '—' : Number(t.per100).toFixed(2), note: `${fmtInt(n('confirmed'))} confirmed in ${fmtInt(n('chats'))} chats` }] : []),
  ];
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      {cards.map((c) => {
        const can = onOpen && c.click && Number(t[c.key] ?? 0) > 0;
        const Tag = can ? 'button' : 'div';
        return (
          <Tag
            key={c.key}
            type={can ? 'button' : undefined}
            onClick={can ? () => onOpen!(c.click!) : undefined}
            className={cn('flex min-w-0 flex-col gap-1 rounded-xl border border-slate-200 bg-white p-4 text-left shadow-sm', can && 'transition-colors hover:border-brand-400 hover:bg-brand-50/40')}
          >
            <span className="flex items-center gap-2 text-sm font-medium text-slate-600">
              {c.dot && <span className="h-2.5 w-2.5 rounded-full" style={{ background: c.dot }} aria-hidden />}
              {c.label}
            </span>
            <span className="text-3xl font-semibold tracking-tight text-slate-900 tabular-nums">{c.value}</span>
            <span className="text-xs text-slate-500">{c.note}</span>
          </Tag>
        );
      })}
    </div>
  );
}

/** Short headers so the table fits the page; the full name is the header's tooltip (and in Excel / PDF). */
const SHORT: Record<string, string> = { chats: 'Chats', found: 'Found', pending: 'Pending', reviewed: 'Reviewed', confirmed: 'Confirmed', rejected: 'Rejected', accuracy: 'Accuracy', per100: 'Per 100 chats', perHundred: 'Per 100 chats', share: 'Share', agents: 'Agents', lastDate: 'Last time' };

function ReportTable({ data, loading, onDrill }: { data: ReportData; loading: boolean; onDrill?: (r: Row, result?: string) => void }) {
  const numeric = (k: Kind) => k === 'int' || k === 'pct' || k === 'score' || k === 'dec2';
  // The rule engine's own verdict (auto) is shown on request, so the review numbers fit the page.
  const hasAuto = data.columns.some((c) => c.label.endsWith('(auto)'));
  const [showAuto, setShowAuto] = useState(false);
  // Second lines instead of extra columns, so the whole table fits without scrolling sideways
  // (Excel / PDF keep every column).
  const keys = new Set(data.columns.map((c) => c.key));
  const nameKey = keys.has('name') ? 'name' : keys.has('agent') ? 'agent' : null;
  const subOf: Record<string, string[]> = {};
  if (nameKey) subOf[nameKey] = ['code', 'team'].filter((k) => keys.has(k));
  if (keys.has('title')) subOf.title = ['ruleCode', 'doc'].filter((k) => keys.has(k));
  const folded = new Set(Object.values(subOf).flat());
  const shownData = { ...data, columns: data.columns.filter((c) => (showAuto || !c.label.endsWith('(auto)')) && !folded.has(c.key)) };
  return (
    <div className="space-y-2">
      {hasAuto && (
        <label className="flex w-fit cursor-pointer items-center gap-2 text-xs text-slate-600">
          <input type="checkbox" checked={showAuto} onChange={(e) => setShowAuto(e.target.checked)} className="h-3.5 w-3.5" />
          Also show the rule engine's verdict before review (Pass rate, Failed chats, Avg score, SOP compliance)
        </label>
      )}
      <ReportTableBody data={shownData} loading={loading} onDrill={onDrill} numeric={numeric} subOf={subOf} />
    </div>
  );
}

function ReportTableBody({ data, loading, onDrill, numeric, subOf }: { data: ReportData; loading: boolean; onDrill?: (r: Row, result?: string) => void; numeric: (k: Kind) => boolean; subOf: Record<string, string[]> }) {
  return (
    <div className={cn('overflow-x-auto rounded-xl border border-slate-200 bg-white', loading && 'opacity-60')}>
      <table className="w-full text-[13px]">
        <thead className="bg-slate-50 text-left text-xs text-slate-500">
          <tr>
            {data.columns.map((c) => (
              <th key={c.key} title={c.label} className={cn('px-2 py-2.5 align-bottom font-medium leading-tight', numeric(c.kind) ? 'text-right' : 'whitespace-nowrap')}>
                {SHORT[c.key] ?? c.label}
              </th>
            ))}
            {onDrill && data.rows.some((r) => r.drill) && <th className="w-6 px-2 py-2.5"><span className="sr-only">Details</span></th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {data.rows.map((r, i) => (
            <tr key={i} className={cn(onDrill && r.drill && 'cursor-pointer hover:bg-slate-50')} onClick={onDrill && r.drill ? () => onDrill(r) : undefined}>
              {data.columns.map((c) => (
                <td
                  key={c.key}
                  className={cn('px-2 py-2', numeric(c.kind) ? 'whitespace-nowrap text-right tabular-nums' : ['reason', 'title'].includes(c.key) ? 'min-w-44 max-w-md' : ['matchedText', 'categoryLabel', 'human', 'severityLabel', 'label'].includes(c.key) ? 'min-w-20' : c.kind === 'text' && subOf[c.key]?.length ? 'min-w-32' : 'whitespace-nowrap')}
                >
                  {c.kind === 'chat' ? (
                    <Link to={`/monitoring/${(r[c.key] as ChatRef).chatId}?seq=${(r[c.key] as ChatRef).seq}`} className="whitespace-nowrap font-mono text-xs text-brand-700 hover:underline" onClick={(e) => e.stopPropagation()}>
                      {formatCell(r[c.key], c.kind)}
                    </Link>
                  ) : onDrill && r.drill && CLICK_CELLS[c.key] && Number(r[c.key]) > 0 ? (
                    <button
                      type="button"
                      title={CLICK_CELLS[c.key]}
                      className="font-semibold text-brand-700 underline decoration-dotted underline-offset-2 hover:text-brand-900"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDrill(r, c.key);
                      }}
                    >
                      {formatCell(r[c.key], c.kind)}
                    </button>
                  ) : c.key === 'result' && data.type === 'reading' ? (
                    <ResultTag text={String(r[c.key] ?? '')} />
                  ) : subOf[c.key]?.length ? (
                    <>
                      <span className="font-medium text-slate-900">{formatCell(r[c.key], c.kind)}</span>
                      {subOf[c.key]!.some((k) => r[k] && r[k] !== '—') && (
                        <span className="block text-xs text-slate-500">{subOf[c.key]!.map((k) => r[k]).filter((v) => v && v !== '—').join(' · ')}</span>
                      )}
                    </>
                  ) : (
                    formatCell(r[c.key], c.kind)
                  )}
                </td>
              ))}
              {onDrill && data.rows.some((x) => x.drill) && (
                <td className="w-6 px-2 py-2 text-right text-brand-700" aria-hidden>
                  {r.drill ? '›' : ''}
                </td>
              )}
            </tr>
          ))}
        </tbody>
        {data.totals && data.rows.length > 1 && (
          <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-medium">
            <tr>
              {data.columns.map((c) => (
                <td key={c.key} className={cn('px-2 py-2', numeric(c.kind) && 'text-right tabular-nums')}>
                  {data.totals![c.key] === undefined ? '' : formatCell(data.totals![c.key], c.kind)}
                </td>
              ))}
              {onDrill && data.rows.some((r) => r.drill) && <td />}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

const SEVERITY_PILL: Record<string, string> = {
  critical: 'bg-red-50 text-red-700 ring-1 ring-red-200',
  major: 'bg-orange-50 text-orange-700 ring-1 ring-orange-200',
  minor: 'bg-yellow-50 text-yellow-800 ring-1 ring-yellow-200',
  opportunity_for_improvement: 'bg-slate-100 text-slate-600 ring-1 ring-slate-200',
};

/** Views of a drill-down: every finding, or only the findings of chats with a given result. */
const DRILL_VIEWS: { key: string; label: string; help: string }[] = [
  { key: '', label: 'All findings', help: 'Every finding, Minor included' },
  { key: 'fail', label: 'Failed chats', help: 'Chats that failed: a confirmed Critical or 2+ confirmed Major findings' },
  { key: 'review', label: 'Review chats', help: 'Chats a person should look at' },
];

function DrillModal({ title, filters, onClose }: { title: string; filters: Record<string, string>; onClose: () => void }) {
  const [data, setData] = useState<{ columns: Column[]; rows: Row[]; truncated: boolean; chatCount?: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState(filters.result ?? '');
  // The chat opened in the review pop-up (from a link, or by itself when the list holds one chat).
  const [open, setOpen] = useState<{ chatId: string; seq: number } | null>(null);
  const [autoOpened, setAutoOpened] = useState(false);
  const chats = useMemo(() => {
    const seen = new Map<string, number>();
    for (const r of data?.rows ?? []) {
      const c = r.chat as ChatRef;
      if (!seen.has(c.chatId)) seen.set(c.chatId, c.seq);
    }
    return [...seen.entries()].map(([chatId, seq]) => ({ chatId, seq }));
  }, [data]);
  useEffect(() => {
    if (data && !autoOpened && chats.length === 1 && (view || filters.severity)) {
      setOpen(chats[0]!);
      setAutoOpened(true);
    }
  }, [data, chats, view, filters.severity, autoOpened]);
  const openIndex = open ? chats.findIndex((c) => c.chatId === open.chatId) : -1;
  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    const f: Record<string, string> = { ...filters };
    delete f.result;
    if (view) f.result = view;
    api<{ columns: Column[]; rows: Row[]; truncated: boolean; chatCount?: number | null }>(`/reports/findings?${new URLSearchParams(f).toString()}`).then(
      (d) => live && setData(d),
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [filters, view]);
  if (open) {
    return (
      <ChatReviewModal
        chatId={open.chatId}
        seq={open.seq}
        onClose={onClose}
        onBack={chats.length > 1 || !autoOpened ? () => setOpen(null) : undefined}
        position={openIndex >= 0 ? { index: openIndex, total: chats.length } : undefined}
        onPrev={openIndex > 0 ? () => setOpen(chats[openIndex - 1]!) : undefined}
        onNext={openIndex >= 0 && openIndex < chats.length - 1 ? () => setOpen(chats[openIndex + 1]!) : undefined}
      />
    );
  }
  return (
    <Modal title={title} onClose={onClose} xwide>
      <div className="mb-3 flex flex-wrap gap-2" role="tablist" aria-label="Show">
        {DRILL_VIEWS.map((v) => (
          <button
            key={v.key}
            type="button"
            role="tab"
            aria-selected={view === v.key}
            title={v.help}
            onClick={() => setView(v.key)}
            className={cn(
              'rounded-md border px-3 py-1.5 text-sm font-medium',
              view === v.key ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
            )}
          >
            {v.label}
          </button>
        ))}
      </div>
      {error && <Alert>{error}</Alert>}
      {!data && !error && <p className="text-sm text-slate-500">Loading…</p>}
      {data && (
        <div className="space-y-2">
          <p className="text-sm text-slate-600">
            {data.chatCount != null ? (
              <>
                <span className="font-semibold text-slate-900">{data.chatCount}</span> chat{data.chatCount === 1 ? '' : 's'}, with{' '}
                <span className="font-semibold text-slate-900">{data.rows.length}</span> finding{data.rows.length === 1 ? '' : 's'}
                {data.truncated ? ' (first 500)' : ''} (a chat can have several findings
                {data.chatCount > chats.length ? `; ${data.chatCount - chats.length} of the chats have no findings left` : ''}). Click a chat to review it here.
              </>
            ) : (
              <>
                <span className="font-semibold text-slate-900">{data.rows.length}</span> finding{data.rows.length === 1 ? '' : 's'}
                {data.truncated ? ' (first 500)' : ''} in <span className="font-semibold text-slate-900">{chats.length}</span> chat{chats.length === 1 ? '' : 's'}. Click a chat to review it here.
              </>
            )}
          </p>
          <div className="max-h-[62vh] overflow-auto rounded-lg border border-slate-300">
            <table className="sheet w-full min-w-[820px] border-collapse text-sm">
              <thead className="sticky top-0 z-10">
                <tr>
                  {['#', 'Date', 'Agent', 'Chat / message', 'Rule', 'Severity', 'Category', 'Detail', 'Status'].map((h, i) => (
                    <th
                      key={h}
                      className={cn(
                        'border-r border-b border-slate-300 bg-slate-100 px-3 py-2 text-left text-xs font-semibold text-slate-700 last:border-r-0',
                        i === 0 && 'w-10 text-center',
                      )}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r, i) => {
                  const chat = r.chat as ChatRef;
                  const sev = String(r.humanSeverity ?? r.severity);
                  const cell = 'border-r border-b border-slate-200 px-3 py-2 align-top last:border-r-0';
                  return (
                    <tr key={String(r.id)} className="hover:bg-brand-50/50">
                      <td className={cn(cell, 'bg-slate-50 text-center text-xs text-slate-500 tabular-nums')}>{i + 1}</td>
                      <td className={cn(cell, 'whitespace-nowrap tabular-nums text-slate-700')}>{String(r.date)}</td>
                      <td className={cn(cell, 'whitespace-nowrap font-medium text-slate-900')}>{String(r.agent)}</td>
                      <td className={cn(cell, 'whitespace-nowrap')}>
                        <Link
                          to={`/monitoring/${chat.chatId}?seq=${chat.seq}`}
                          title="Open the chat here to review it"
                          className="font-mono text-xs text-brand-700 hover:underline"
                          onClick={(e) => {
                            if (e.metaKey || e.ctrlKey || e.shiftKey) return; // new tab as usual
                            e.preventDefault();
                            setOpen({ chatId: chat.chatId, seq: chat.seq });
                          }}
                        >
                          {chat.label}
                        </Link>
                      </td>
                      <td className={cn(cell, 'whitespace-nowrap font-mono text-xs text-slate-700')}>{String(r.ruleCode)}</td>
                      <td className={cn(cell, 'whitespace-nowrap')}>
                        <span className={cn('inline-block rounded-full px-2 py-0.5 text-xs font-semibold', SEVERITY_PILL[sev] ?? SEVERITY_PILL.opportunity_for_improvement)}>
                          {String(r.severityLabel)}
                        </span>
                      </td>
                      <td className={cn(cell, 'min-w-[8rem] text-slate-700')}>{String(r.categoryLabel ?? '—')}</td>
                      <td className={cn(cell, 'min-w-[14rem] text-slate-800')}>
                        {String(r.reason)}
                        {r.matchedText ? <div className="mt-1 text-xs text-slate-500 italic">“{String(r.matchedText)}”</div> : null}
                      </td>
                      <td className={cn(cell, 'min-w-[6.5rem]')}>
                        {r.human === '—' ? (
                          <span className="text-slate-400">Not reviewed</span>
                        ) : (
                          <span className={cn('font-medium', String(r.human).startsWith('Rejected') ? 'text-red-700' : 'text-emerald-700')}>{String(r.human)}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <div className="flex justify-end">
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </Modal>
  );
}

type AgentDayRow = { agent: string; realName: string | null; code: string | null; team: string; currency: string; chats: number; first: string; last: string };

/**
 * One day by agent: the chats of each agent the QA system read. Put next to ICX Genie's agent report of the
 * same day, the agents whose numbers differ show where the missing chats are.
 */
function AgentDayCheck({ days, preferred }: { days: string[]; preferred?: string }) {
  const [day, setDay] = useState(preferred ?? days[1] ?? days[0] ?? '');
  const [data, setData] = useState<{ date: string; total: number; agents: AgentDayRow[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!days.length) return null;
  const load = async () => {
    try {
      setErr(null);
      setData(await api(`/reports/reading-agents?date=${day}`));
      return true;
    } catch (e) {
      setErr(errorMessage(e));
      return false;
    }
  };
  const download = async () => {
    if (!data) return;
    const { default: writeXlsxFile } = await import('write-excel-file/browser');
    const head = ['Currency', 'Agent', 'Real name', 'Agent ID', 'Team', 'Chats read by QA', 'First chat ended', 'Last chat ended'].map((v) => ({ value: v, fontWeight: 'bold' as const }));
    const hm = (iso: string) => new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(11, 16);
    const body = data.agents.map((a) => [
      { value: a.currency },
      { value: a.agent },
      { value: a.realName ?? '' },
      { value: a.code ?? '' },
      { value: a.team },
      { value: a.chats, type: Number },
      { value: hm(a.first) },
      { value: hm(a.last) },
    ]);
    await writeXlsxFile([head, ...body] as never, {}).toFile(`QA chats by agent ${data.date}.xlsx`);
  };
  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <div>
        <div className="text-sm font-semibold text-slate-800">Check one day by agent</div>
        <p className="text-xs text-slate-500">
          How many chats of each agent the QA system read that day (GMT+8). Put it next to ICX Genie’s agent report of the same day: the agents whose numbers differ show where chats are
          missing.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select className="w-44" value={day} onChange={(e) => setDay(e.target.value)} aria-label="Day">
          {days.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </Select>
        <Button variant="primary" onClick={load}>
          Show
        </Button>
        {data && (
          <Button onClick={download}>
            <FileSpreadsheet className="size-4" /> Excel
          </Button>
        )}
        {data && <span className="text-sm text-slate-600">{`${fmtInt(data.total)} agent chats read on ${data.date} · ${data.agents.length} agents`}</span>}
      </div>
      {err && <Alert>{err}</Alert>}
      {data && (
        <div className="max-h-96 overflow-auto rounded-lg border border-slate-200">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0">
              <tr>
                <th className="px-3 py-2">Currency</th>
                <th className="px-3 py-2">Agent</th>
                <th className="px-3 py-2">Real name</th>
                <th className="px-3 py-2">Team</th>
                <th className="px-3 py-2 text-right">Chats read</th>
              </tr>
            </thead>
            <tbody>
              {data.agents.map((a) => (
                <tr key={`${a.currency}|${a.agent}|${a.code}`}>
                  <td className="px-3 py-2">{a.currency}</td>
                  <td className="px-3 py-2 font-medium text-slate-900">{a.agent}</td>
                  <td className="px-3 py-2 text-slate-600">{a.realName ?? '—'}</td>
                  <td className="px-3 py-2 text-slate-600">{a.team || '—'}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtInt(a.chats)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Reading check result: green when complete, red when chats are missing, amber while reading. */
function ResultTag({ text }: { text: string }) {
  const tone = /missing/i.test(text)
    ? 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-200'
    : /complete|up to date/i.test(text)
      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-200'
      : /reading/i.test(text)
        ? 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200'
        : 'bg-slate-100 text-slate-600';
  return <span className={cn('rounded-md px-2 py-0.5 text-xs font-medium', tone)}>{text}</span>;
}

/**
 * Reading check overview, laid out like ICX Genie's Conversation Report: the totals as cards, then
 * the chats of each day (ICX agent-handled and bot-only next to what the QA system read).
 */
const SERIES = [
  { key: 'Agent-handled (ICX)', color: '#3fa966' },
  { key: 'Bot-only (ICX)', color: '#f5b041' },
  { key: 'Read by QA', color: '#2563eb' },
  { key: 'Missing', color: '#dc3c3d' },
];

const dayText = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(5, 10);
const timeText = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(5, 16).replace('T', ' ');

function ReadingOverview({ data }: { data: ReportData }) {
  const [hoverDay, setHoverDay] = useState<number | null>(null);
  const { can } = useAuth();
  const [started, setStarted] = useState<string | null>(null);
  // Finished days with missing chats (newest 7): "Read missing chats" lists them again in ICX and reads what was not read.
  const missingDays = data.rows
    .filter((r) => Number(r.missing ?? 0) > 0)
    .map((r) => String(r.date))
    .sort()
    .slice(-7);
  const t = (data.totals ?? {}) as Record<string, number | null>;
  const rows = [...data.rows].reverse();
  const fullDays = rows.filter((r) => r.inIcx != null).length;
  const avg = fullDays ? Math.round(Number(t.inIcx ?? 0) / fullDays) : null;
  const cards: { label: string; value: number | null; tone?: string; sub?: string }[] = [
    { label: 'Total conversations (ICX)', value: Number(t.inIcx ?? 0) },
    { label: 'Agent-handled (ICX)', value: Number(t.icxAgent ?? 0) },
    { label: 'Bot-only (ICX)', value: Number(t.icxBot ?? 0) },
    { label: 'Average per day (ICX)', value: avg },
    { label: 'Read by QA system', value: Number(t.read ?? 0), sub: `${fmtInt(Number(t.readAgent ?? 0))} agent · ${fmtInt(Number(t.readBot ?? 0))} bot only` },
    {
      label: 'Missing',
      value: Number(t.missing ?? 0),
      tone: Number(t.missing ?? 0) > 0 ? 'text-red-600' : 'text-emerald-600',
      sub: `${Number(t.icxAgent ?? 0) ? `${((Number(t.missing ?? 0) / Number(t.icxAgent)) * 100).toFixed(1)}% of agent chats` : 'agent chats'} · ${Number(t.botNotSeen ?? 0).toLocaleString()} bot-only not read (QA does not need them) · today not counted`,
    },
  ];
  const chart = rows.map((r) => ({
    day: fmtDay(String(r.date)),
    'Bot-only (ICX)': r.icxBot ?? 0,
    'Agent-handled (ICX)': r.icxAgent ?? 0,
    'Read by QA': r.read ?? 0,
    Missing: r.missing ?? 0,
  }));
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {cards.map((c) => (
          <div key={c.label} className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">{c.label}</div>
            <div className={cn('mt-1 text-2xl font-semibold tabular-nums text-slate-900', c.tone)}>{c.value == null ? '—' : fmtInt(c.value)}</div>
            {c.sub && <div className="mt-0.5 text-xs text-slate-500">{c.sub}</div>}
          </div>
        ))}
      </div>
      {missingDays.length > 0 && can('integrations.manage') && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100">
          <span className="flex-1">
            {started ??
              `Chats are missing on ${missingDays.length === 1 ? missingDays[0] : `${missingDays[0]} – ${missingDays[missingDays.length - 1]}`}. The system can go through these days in ICX again and read the chats it does not have yet: after today's chats, and only with spare daily capacity, so today's reading and limits are never affected.`}
          </span>
          {!started && (
            <Button
              variant="primary"
              doneLabel="Started"
              onClick={async () => {
                try {
                  await api('/icx/backfill', { json: { from: `${missingDays[0]}T00:00`, to: `${missingDays[missingDays.length - 1]}T23:59` } });
                  setStarted('Reading the missing chats in the background, after today\'s chats and only while there is spare daily capacity (it may take a few days). Bot-only chats are only counted. Refresh this report later to see Missing go down.');
                  return true;
                } catch (e) {
                  setStarted(`Could not start: ${errorMessage(e)}`);
                  return false;
                }
              }}
            >
              Read missing chats
            </Button>
          )}
        </div>
      )}
      {data.search && (data.search.running || data.search.last || data.search.earlier) && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
          <p className="font-semibold text-slate-800">Search for missing chats</p>
          {data.search.running ? (
            <p>
              Running now ({dayText(data.search.running.fromMs)} – {dayText(data.search.running.toMs)}): at {data.search.running.workspaces[0]?.key ?? '—'}, page{' '}
              {Math.round((data.search.running.workspaces[0]?.offset ?? 0) / 100) + 1}
              {data.search.running.reachedMs ? `, now at chats of ${timeText(data.search.running.reachedMs)}` : ''} · {data.search.running.queued} missing chats added to
              the reading queue · {data.search.running.alreadyHad ?? 0} already read
              {data.search.running.pausedAt ? ' · paused: no spare capacity right now' : ''}
            </p>
          ) : null}
          {data.search.last && (
            <p>
              Last search ({dayText(data.search.last.fromMs)} – {dayText(data.search.last.toMs)}), finished {timeText(Date.parse(data.search.last.finishedAt))}:{' '}
              {data.search.last.queued} missing chats added, {data.search.last.alreadyHad} already read.{' '}
              {data.search.last.done.map((d) => `${d.workspace}: ${d.pages} pages, stopped at ${d.why}`).join(' · ')}
            </p>
          )}
          {data.search.earlier && (
            <p>
              Players' earlier chats (ICX lists only each player's latest chat): {data.search.earlier.players ?? 0} players checked so far,{' '}
              {data.search.earlier.found ?? 0} earlier chats found and added to the reading queue.
            </p>
          )}
          <p className="text-slate-500">The search starts by itself every 3 hours when chats are missing; "Read missing chats" starts it now.</p>
        </div>
      )}
      <AgentDayCheck days={rows.filter((r) => r.inIcx != null).map((r) => String(r.date)).reverse()} preferred={missingDays[missingDays.length - 1]} />
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="mb-2 text-sm font-semibold text-slate-800">Daily conversations</div>
        <div className="h-72">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={chart}
              margin={{ top: 20, right: 16, bottom: 0, left: 0 }}
              onMouseMove={(st: { activeTooltipIndex?: number | string | null }) => setHoverDay(st?.activeTooltipIndex == null ? null : Number(st.activeTooltipIndex))}
              onMouseLeave={() => setHoverDay(null)}
            >
              <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="day" tick={{ fill: INK_2, fontSize: 11 }} tickLine={false} axisLine={false} padding={{ left: 16, right: 16 }} />
              <YAxis tick={{ fill: INK_2, fontSize: 11 }} tickLine={false} axisLine={false} width={44} />
              <Tooltip content={() => null} cursor={{ stroke: INK_2, strokeDasharray: '3 3' }} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {SERIES.map((sr) => (
                <Line key={sr.key} type="monotone" dataKey={sr.key} stroke={sr.color} strokeWidth={2} dot={{ r: 3, fill: sr.color, stroke: CHART_SURFACE, strokeWidth: 1 }} activeDot={{ r: 5, stroke: CHART_SURFACE, strokeWidth: 2 }} isAnimationActive={false}>
                  {/* The numbers of a day appear on its points while the pointer is on that day. */}
                  <LabelList
                    dataKey={sr.key}
                    content={(lp: { x?: number | string; y?: number | string; value?: unknown; index?: number }) =>
                      lp.index === hoverDay && Number(lp.value) > 0 ? (
                        <text x={Number(lp.x)} y={Number(lp.y) - 8} textAnchor="middle" fontSize={11} fontWeight={600} fill={sr.color} stroke={CHART_SURFACE} strokeWidth={3} paintOrder="stroke">
                          {fmtInt(Number(lp.value))}
                        </text>
                      ) : null
                    }
                  />
                </Line>
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

