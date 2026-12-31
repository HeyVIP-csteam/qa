import { BUSINESS_UTC_OFFSET_HOURS } from '@icx/shared';
import { ArrowDown, ArrowLeft, ArrowUp, FileSpreadsheet, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { DateRangeButton } from '../../components/DateRangePicker';
import { Alert, Button, Input, Modal, PageHeader, linkButton } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { fmtDay, fmtInt } from '../../lib/charts';
import { cn } from '../../lib/cn';

/** One set of review numbers, the same in every card, chart and table. */
export interface Counts {
  chats?: number;
  found: number;
  pending: number;
  confirmed: number;
  rejected: number;
  critical: number;
  major: number;
  minor: number;
}
export type GroupKey = 'day' | 'agent' | 'team' | 'rule' | 'category' | 'brand' | 'severity';
export interface GroupRow extends Counts {
  key: string;
  name: string;
  sub?: string;
}
export interface OverviewData {
  range: { from: string; to: string };
  prev: { from: string; to: string };
  totals: Counts & { chats: number };
  prevTotals: Counts & { chats: number };
  days: (Counts & { date: string })[];
  groups: Record<Exclude<GroupKey, 'day'>, GroupRow[]>;
}
export interface DrillRow {
  id: string;
  date: string;
  agent: string;
  brand: string | null;
  ruleCode: string;
  title: string;
  severity: string;
  status: 'pending' | 'confirmed' | 'rejected';
  reason: string;
  reviewer: string | null;
  chatId: string;
}
type Status = 'found' | 'pending' | 'confirmed' | 'rejected' | 'critical' | 'major' | 'minor';

const C = { confirmed: '#dc3c3d', rejected: '#94a3b8', pending: '#f5b041', found: '#2563eb' };
const SEV = { critical: '#dc3c3d', major: '#f18a59', minor: '#eab308' };
const TABS: { key: GroupKey; label: string; first: string }[] = [
  { key: 'day', label: 'By day', first: 'Date' },
  { key: 'agent', label: 'By agent', first: 'Agent' },
  { key: 'team', label: 'By team', first: 'Team' },
  { key: 'rule', label: 'By rule', first: 'Rule' },
  { key: 'category', label: 'By category', first: 'Category' },
  { key: 'brand', label: 'By brand', first: 'Brand' },
  { key: 'severity', label: 'By severity', first: 'Severity' },
];

const iso = (d: Date) => d.toISOString().slice(0, 10);
function monthToDate() {
  const now = new Date(Date.now() + BUSINESS_UTC_OFFSET_HOURS * 3_600_000);
  return { from: `${iso(now).slice(0, 7)}-01`, to: iso(now) };
}
const reviewed = (c: Counts) => c.confirmed + c.rejected;
const ratio = (a: number, b: number) => (b ? a / b : null);
const pct = (r: number | null) => (r == null ? '—' : `${(r * 100).toFixed(1)}%`);
const per100 = (c: Counts) => (c.chats ? ((c.confirmed / c.chats) * 100).toFixed(2) : '—');

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: { v: T; t: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
      {options.map((o) => (
        <button
          key={o.v}
          role="radio"
          aria-checked={value === o.v}
          onClick={() => onChange(o.v)}
          className={cn('h-8 rounded-md px-3 text-sm font-medium transition-colors', value === o.v ? 'bg-brand-600 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900')}
        >
          {o.t}
        </button>
      ))}
    </div>
  );
}

/** Change against the previous period; `goodWhenDown` colours a fall green (fewer mistakes, fewer pending). */
function Delta({ now, before, goodWhenDown, isRate }: { now: number | null; before: number | null; goodWhenDown?: boolean; isRate?: boolean }) {
  if (now == null || before == null || (!isRate && before === 0)) return <span className="text-xs text-slate-400">No earlier data</span>;
  const diff = isRate ? (now - before) * 100 : ((now - before) / before) * 100;
  if (Math.abs(diff) < 0.05) return <span className="text-xs text-slate-500">Same as before</span>;
  const up = diff > 0;
  const good = goodWhenDown ? !up : up;
  return (
    <span className={cn('inline-flex items-center gap-0.5 text-xs font-medium', good ? 'text-emerald-600' : 'text-red-600')}>
      {up ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
      {Math.abs(diff).toFixed(1)}
      {isRate ? ' pts' : '%'} <span className="font-normal text-slate-500">vs before</span>
    </span>
  );
}

function Card({ label, value, help, children, onClick, accent }: { label: string; value: string; help: string; children?: React.ReactNode; onClick?: () => void; accent?: string }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      onClick={onClick}
      title={help}
      className={cn(
        'flex min-w-0 flex-col gap-1.5 rounded-xl border border-slate-200 bg-white p-4 text-left shadow-sm',
        onClick && 'transition-colors hover:border-brand-400 hover:bg-brand-50/40 focus-visible:outline-2 focus-visible:outline-brand-500',
      )}
    >
      <div className="flex items-center gap-2 text-sm font-medium text-slate-600">
        {accent && <span className="h-2.5 w-2.5 rounded-full" style={{ background: accent }} aria-hidden />}
        {label}
      </div>
      <div className="text-3xl font-semibold tracking-tight text-slate-900 tabular-nums">{value}</div>
      {children}
    </Tag>
  );
}

export function QaOverview() {
  const [range, setRange] = useState(monthToDate);
  const [workspace, setWorkspace] = useState<'' | 'INR' | 'PKR'>('');
  const [team, setTeam] = useState<'' | 'internal' | 'outsource'>('');
  const [tab, setTab] = useState<GroupKey>('agent');
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<{ key: string; desc: boolean }>({ key: 'confirmed', desc: true });
  const [drill, setDrill] = useState<{ title: string; group?: GroupKey; key?: string; status: Status } | null>(null);

  const qs = useMemo(() => new URLSearchParams({ from: range.from, to: range.to, ...(workspace && { workspace }), ...(team && { team }) }).toString(), [range, workspace, team]);
  useEffect(() => {
    let live = true;
    setLoading(true);
    api<OverviewData>(`/reports/overview?${qs}`).then(
      (r) => live && (setData(r), setError(null)),
      (e) => live && setError(errorMessage(e)),
    ).finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [qs]);

  const t = data?.totals;
  const p = data?.prevTotals;
  const rows = useMemo(() => {
    const src: (GroupRow & { sortKey?: string })[] = tab === 'day' ? (data?.days ?? []).map((d) => ({ ...d, key: d.date, name: fmtDay(d.date), sortKey: d.date })) : (data?.groups[tab] ?? []);
    const list = src.filter((r) => !q || `${r.name} ${r.sub ?? ''}`.toLowerCase().includes(q.toLowerCase()));
    const val = (r: GroupRow) => {
      if (sort.key === 'name') return (r as GroupRow & { sortKey?: string }).sortKey ?? r.name.toLowerCase();
      if (sort.key === 'reviewed') return reviewed(r);
      if (sort.key === 'accuracy') return ratio(r.confirmed, reviewed(r)) ?? -1;
      if (sort.key === 'per100') return r.chats ? r.confirmed / r.chats : -1;
      return (r as unknown as Record<string, number>)[sort.key] ?? 0;
    };
    return [...list].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      const c = typeof x === 'string' ? x.localeCompare(String(y)) : (x as number) - (y as number);
      return sort.desc ? -c : c;
    });
  }, [data, tab, q, sort]);
  const tabInfo = TABS.find((x) => x.key === tab)!;
  const hasChats = tab === 'day' || tab === 'agent' || tab === 'team';
  const sum = useMemo(() => rows.reduce<Counts>((s, r) => ({ chats: (s.chats ?? 0) + (r.chats ?? 0), found: s.found + r.found, pending: s.pending + r.pending, confirmed: s.confirmed + r.confirmed, rejected: s.rejected + r.rejected, critical: s.critical + r.critical, major: s.major + r.major, minor: s.minor + r.minor }), { chats: 0, found: 0, pending: 0, confirmed: 0, rejected: 0, critical: 0, major: 0, minor: 0 }), [rows]);

  const scope = [workspace || 'All currencies', team ? (team === 'internal' ? 'Internal' : 'Outsource') : 'All teams'].join(' · ');
  const open = (title: string, status: Status, group?: GroupKey, key?: string) => setDrill({ title, status, group, key });

  async function excel() {
    if (!data) return;
    const { default: writeXlsxFile } = await import('write-excel-file/browser');
    const head = [tabInfo.first, ...(hasChats ? ['Chats'] : []), 'Found', 'Pending', 'Reviewed', 'Confirmed', 'Rejected', 'Accuracy', 'Critical', 'Major', 'Minor', ...(hasChats ? ['Mistakes / 100 chats'] : [])];
    const body = rows.map((r) => [
      r.sub ? `${r.name} (${r.sub})` : r.name,
      ...(hasChats ? [r.chats ?? 0] : []),
      r.found, r.pending, reviewed(r), r.confirmed, r.rejected, pct(ratio(r.confirmed, reviewed(r))), r.critical, r.major, r.minor,
      ...(hasChats ? [per100(r)] : []),
    ]);
    await writeXlsxFile([head, ...body].map((row, i) => row.map((v) => ({ value: v as string | number, fontWeight: i === 0 ? ('bold' as const) : undefined }))), {}).toFile(
      `QA overview ${tabInfo.label.toLowerCase()} ${range.from} to ${range.to}.xlsx`,
    );
  }

  const th = (key: string, label: string, right = true) => (
    <th className={cn('px-3 py-2.5 font-medium', right && 'text-right')}>
      <button onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== 'name' }))} className="inline-flex items-center gap-1 hover:text-slate-900">
        {label}
        {sort.key === key && (sort.desc ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />)}
      </button>
    </th>
  );
  const num = (r: GroupRow, s: Status, label: string) => {
    const n = r[s];
    return (
      <td className="px-3 py-2.5 text-right tabular-nums">
        {n ? (
          <button onClick={() => open(`${r.name} · ${label}`, s, tab, r.key)} className="font-medium text-brand-700 hover:underline">
            {fmtInt(n)}
          </button>
        ) : (
          <span className="text-slate-400">0</span>
        )}
      </td>
    );
  };

  return (
    <div className="relative h-full min-h-0 space-y-5 overflow-y-auto p-4 sm:p-6 xl:p-8">
      <Link to="/reports" className={linkButton}>
        <ArrowLeft className="h-4 w-4" /> QA Reports
      </Link>
      <PageHeader
        title="QA overview"
        description="Everything found in the period and where its review stands: found, pending, reviewed, confirmed and rejected. Click any number to see those findings."
        actions={
          <Button variant="secondary" onClick={() => void excel()} disabled={!data}>
            <FileSpreadsheet className="h-4 w-4" /> Excel
          </Button>
        }
      />

      <div className="flex flex-wrap items-end gap-x-6 gap-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div>
          <div className="mb-1.5 text-sm font-semibold text-slate-800">Period</div>
          <DateRangeButton value={range} onChange={(r) => r.from && r.to && setRange({ from: r.from, to: r.to })} />
        </div>
        <div>
          <div className="mb-1.5 text-sm font-semibold text-slate-800">Currency</div>
          <Seg label="Currency" value={workspace} onChange={setWorkspace} options={[{ v: '', t: 'All' }, { v: 'INR', t: 'INR' }, { v: 'PKR', t: 'PKR' }]} />
        </div>
        <div>
          <div className="mb-1.5 text-sm font-semibold text-slate-800">Team</div>
          <Seg label="Team" value={team} onChange={setTeam} options={[{ v: '', t: 'All' }, { v: 'internal', t: 'Internal' }, { v: 'outsource', t: 'Outsource' }]} />
        </div>
        <div className="ml-auto text-xs text-slate-500">
          {data ? `${fmtDay(data.range.from)} – ${fmtDay(data.range.to)} · compared with ${fmtDay(data.prev.from)} – ${fmtDay(data.prev.to)} · GMT+8` : ''}
          {loading && <span className="ml-2">Working out…</span>}
        </div>
      </div>

      {error && <Alert>{error}</Alert>}

      {t && p && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Card label="Total found" value={fmtInt(t.found)} accent={C.found} help="Everything the system found, plus mistakes added by hand." onClick={() => open('All findings', 'found')}>
              <Delta now={t.found} before={p.found} goodWhenDown />
              <div className="text-xs text-slate-500">in {fmtInt(t.chats)} chats checked</div>
            </Card>
            <Card label="Pending review" value={fmtInt(t.pending)} accent={C.pending} help="Found, not reviewed yet." onClick={() => open('Pending review', 'pending')}>
              <Delta now={t.pending} before={p.pending} goodWhenDown />
              <div className="text-xs text-slate-500">{pct(ratio(t.pending, t.found))} of found</div>
            </Card>
            <Card label="Reviewed" value={fmtInt(reviewed(t))} help="Confirmed + rejected.">
              <div className="h-1.5 overflow-hidden rounded-full bg-slate-100" title="Review progress">
                <div className="h-full rounded-full bg-emerald-500" style={{ width: `${(ratio(reviewed(t), t.found) ?? 0) * 100}%` }} />
              </div>
              <div className="text-xs text-slate-500">Review progress {pct(ratio(reviewed(t), t.found))}</div>
            </Card>
            <Card label="Confirmed mistakes" value={fmtInt(t.confirmed)} accent={C.confirmed} help="Findings a reviewer confirmed: the agents' mistakes." onClick={() => open('Confirmed mistakes', 'confirmed')}>
              <Delta now={t.confirmed} before={p.confirmed} goodWhenDown />
              <div className="flex flex-wrap gap-1.5 text-xs">
                {(['critical', 'major', 'minor'] as const).map((s) => (
                  <span
                    key={s}
                    role="button"
                    tabIndex={0}
                    onClick={(e) => (e.stopPropagation(), open(`Confirmed · ${s[0]!.toUpperCase()}${s.slice(1)}`, s))}
                    className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-200"
                  >
                    <span className="h-2 w-2 rounded-full" style={{ background: SEV[s] }} />
                    {s[0]!.toUpperCase() + s.slice(1)} {fmtInt(t[s])}
                  </span>
                ))}
              </div>
            </Card>
            <Card label="Rejected" value={fmtInt(t.rejected)} accent={C.rejected} help="Findings a reviewer said were not mistakes." onClick={() => open('Rejected', 'rejected')}>
              <Delta now={t.rejected} before={p.rejected} goodWhenDown />
              <div className="text-xs text-slate-500">Accuracy {pct(ratio(t.confirmed, reviewed(t)))} (confirmed ÷ reviewed)</div>
            </Card>
            <Card label="Mistakes / 100 chats" value={per100(t)} help="Confirmed mistakes per 100 chats checked: compares busy and quiet periods fairly.">
              <Delta now={t.chats ? t.confirmed / t.chats : null} before={p.chats ? p.confirmed / p.chats : null} goodWhenDown />
              <div className="text-xs text-slate-500">{fmtInt(t.confirmed)} in {fmtInt(t.chats)} chats</div>
            </Card>
          </div>

          <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 p-3">
              <div role="tablist" className="flex flex-wrap gap-1">
                {TABS.map((x) => (
                  <button
                    key={x.key}
                    role="tab"
                    aria-selected={tab === x.key}
                    onClick={() => (setTab(x.key), setQ(''), x.key === 'day' && setSort({ key: 'name', desc: false }))}
                    className={cn('h-8 rounded-md px-3 text-sm font-medium', tab === x.key ? 'bg-brand-600 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900')}
                  >
                    {x.label}
                  </button>
                ))}
              </div>
              <div className="relative ml-auto w-full max-w-xs">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${tabInfo.first.toLowerCase()}`} className="pl-8" aria-label="Search the table" />
              </div>
            </div>
            <div className="relative overflow-x-auto">
              <table className="w-full min-w-[960px] text-sm">
                <thead className="bg-slate-50 text-xs text-slate-600">
                  <tr>
                    {th('name', tabInfo.first, false)}
                    {hasChats && th('chats', 'Chats')}
                    {th('found', 'Found')}
                    {th('pending', 'Pending')}
                    {th('reviewed', 'Reviewed')}
                    {th('confirmed', 'Confirmed')}
                    {th('rejected', 'Rejected')}
                    {th('accuracy', 'Accuracy')}
                    {th('critical', 'Critical')}
                    {th('major', 'Major')}
                    {th('minor', 'Minor')}
                    {hasChats && th('per100', '/ 100 chats')}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((r) => (
                    <tr key={r.key} className="hover:bg-slate-50">
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-900">{r.name}</div>
                        {r.sub && <div className="text-xs text-slate-500">{r.sub}</div>}
                      </td>
                      {hasChats && <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{fmtInt(r.chats ?? 0)}</td>}
                      {num(r, 'found', 'Found')}
                      {num(r, 'pending', 'Pending review')}
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{fmtInt(reviewed(r))}</td>
                      {num(r, 'confirmed', 'Confirmed')}
                      {num(r, 'rejected', 'Rejected')}
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{pct(ratio(r.confirmed, reviewed(r)))}</td>
                      {num(r, 'critical', 'Critical')}
                      {num(r, 'major', 'Major')}
                      {num(r, 'minor', 'Minor')}
                      {hasChats && <td className="px-3 py-2.5 text-right font-medium tabular-nums text-slate-900">{per100(r)}</td>}
                    </tr>
                  ))}
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={12} className="px-3 py-8 text-center text-slate-500">
                        Nothing found for this period and filter.
                      </td>
                    </tr>
                  )}
                </tbody>
                {rows.length > 1 && (
                  <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-semibold text-slate-900">
                    <tr>
                      <td className="px-3 py-2.5">Total ({rows.length})</td>
                      {hasChats && <td className="px-3 py-2.5 text-right tabular-nums">{fmtInt(sum.chats ?? 0)}</td>}
                      {(['found', 'pending'] as const).map((k) => <td key={k} className="px-3 py-2.5 text-right tabular-nums">{fmtInt(sum[k])}</td>)}
                      <td className="px-3 py-2.5 text-right tabular-nums">{fmtInt(reviewed(sum))}</td>
                      {(['confirmed', 'rejected'] as const).map((k) => <td key={k} className="px-3 py-2.5 text-right tabular-nums">{fmtInt(sum[k])}</td>)}
                      <td className="px-3 py-2.5 text-right tabular-nums">{pct(ratio(sum.confirmed, reviewed(sum)))}</td>
                      {(['critical', 'major', 'minor'] as const).map((k) => <td key={k} className="px-3 py-2.5 text-right tabular-nums">{fmtInt(sum[k])}</td>)}
                      {hasChats && <td className="px-3 py-2.5 text-right tabular-nums">{per100(sum)}</td>}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
            <p className="border-t border-slate-100 px-3 py-2 text-xs text-slate-500">
              {scope}. Critical / Major / Minor count confirmed mistakes. Accuracy = confirmed ÷ reviewed: how often what the system found was a real mistake.
            </p>
          </section>
        </>
      )}

      {drill && <DrillModal drill={drill} qs={qs} onClose={() => setDrill(null)} />}
    </div>
  );
}

const STATUS_PILL: Record<DrillRow['status'], string> = {
  pending: 'bg-amber-100 text-amber-800',
  confirmed: 'bg-red-100 text-red-700',
  rejected: 'bg-slate-200 text-slate-700',
};

function DrillModal({ drill, qs, onClose }: { drill: { title: string; group?: GroupKey; key?: string; status: Status }; qs: string; onClose: () => void }) {
  const [rows, setRows] = useState<DrillRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const p = new URLSearchParams(qs);
    p.set('status', drill.status);
    if (drill.group && drill.key) (p.set('group', drill.group), p.set('key', drill.key));
    api<{ rows: DrillRow[] }>(`/reports/overview/findings?${p}`).then((r) => setRows(r.rows), (e) => setError(errorMessage(e)));
  }, [drill, qs]);
  return (
    <Modal title={`${drill.title}${rows ? ` · ${rows.length}` : ''}`} onClose={onClose} xwide>
      {error && <Alert>{error}</Alert>}
      {!rows && !error && <div className="p-6 text-sm text-slate-500">Loading…</div>}
      {rows && (
        <div className="max-h-[70vh] overflow-auto">
          <table className="w-full min-w-[900px] text-sm">
            <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-600">
              <tr>
                {['Date', 'Agent', 'Brand', 'Rule', 'Severity', 'Status', 'Reason', 'Reviewed by', ''].map((h) => (
                  <th key={h} className="px-3 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => (
                <tr key={r.id} className="align-top hover:bg-slate-50">
                  <td className="whitespace-nowrap px-3 py-2">{fmtDay(r.date)}</td>
                  <td className="px-3 py-2 font-medium text-slate-900">{r.agent}</td>
                  <td className="px-3 py-2">{r.brand ?? '—'}</td>
                  <td className="px-3 py-2">
                    {r.title}
                    <div className="text-xs text-slate-500">{r.ruleCode}</div>
                  </td>
                  <td className="px-3 py-2">
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full" style={{ background: SEV[r.severity as keyof typeof SEV] ?? '#94a3b8' }} />
                      {r.severity[0]!.toUpperCase() + r.severity.slice(1)}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', STATUS_PILL[r.status])}>{r.status[0]!.toUpperCase() + r.status.slice(1)}</span>
                  </td>
                  <td className="max-w-md px-3 py-2 text-slate-700">{r.reason}</td>
                  <td className="px-3 py-2 text-slate-600">{r.reviewer ?? '—'}</td>
                  <td className="px-3 py-2">
                    <Link to={`/monitoring/${r.chatId}`} target="_blank" className="text-brand-700 hover:underline">
                      Open
                    </Link>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-3 py-8 text-center text-slate-500">
                    None.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
