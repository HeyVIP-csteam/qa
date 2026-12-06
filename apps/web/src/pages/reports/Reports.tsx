import { FileSpreadsheet, Printer } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Alert, Button, Modal, PageHeader } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtInt } from '../../lib/charts';
import { cn } from '../../lib/cn';
import { exportExcel, printReport } from './export';

export type Kind = 'text' | 'int' | 'pct' | 'score' | 'date' | 'chat';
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
}

const DESCRIPTIONS: Record<string, string> = {
  daily: 'Results per day',
  weekly: 'Results per week (Monday to Sunday)',
  monthly: 'Results per month',
  agent: 'Each agent’s QA results',
  team: 'Each team’s QA results',
  category: 'Which kinds of mistakes happen most',
  sop: 'Which SOP rules are broken most',
  critical: 'Every critical finding, with the message',
  repeat: 'Agents breaking the same rule again and again',
};

const iso = (d: Date) => d.toISOString().slice(0, 10);
function preset(p: string): { from: string; to: string } {
  const now = new Date();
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
  if (kind === 'int') return fmtInt(Number(v));
  if (kind === 'chat') return (v as ChatRef).label;
  return String(v);
}

export function Reports() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const type = params.get('type') ?? 'daily';
  const initial = preset('30');
  const from = params.get('from') ?? initial.from;
  const to = params.get('to') ?? initial.to;
  const teamId = params.get('teamId') ?? '';
  const agentId = params.get('agentId') ?? '';
  const [types, setTypes] = useState<{ type: string; title: string }[]>([]);
  const [teams, setTeams] = useState<{ id: string; name: string }[]>([]);
  const [agents, setAgents] = useState<{ id: string; name: string; teamId: string | null }[]>([]);
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drill, setDrill] = useState<{ title: string; filters: Record<string, string> } | null>(null);

  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
    setParams(next, { replace: true });
  };

  useEffect(() => {
    void api<{ types: { type: string; title: string }[] }>('/reports').then((r) => setTypes(r.types), (e) => setError(errorMessage(e)));
    void api<{ teams: { id: string; name: string }[] }>('/teams').then((r) => setTeams(r.teams), () => undefined);
    void api<{ agents: { id: string; name: string; teamId: string | null }[] }>('/agents').then((r) => setAgents(r.agents), () => undefined);
  }, []);

  const qs = useMemo(() => {
    const p = new URLSearchParams({ from, to });
    if (teamId) p.set('teamId', teamId);
    if (agentId) p.set('agentId', agentId);
    return p.toString();
  }, [from, to, teamId, agentId]);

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
      await api('/reports/exports', { json: { type: data.type, format, from, to, filters: { ...(teamId ? { teamId } : {}), ...(agentId ? { agentId } : {}) } } });
      const filterText = [teamId && `Team: ${teams.find((t) => t.id === teamId)?.name}`, agentId && `Agent: ${agents.find((a) => a.id === agentId)?.name}`].filter(Boolean).join(' · ');
      if (format === 'xlsx') await exportExcel(data, filterText);
      else printReport(data, filterText);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const canDrill = can('chats.view');
  const filteredAgents = teamId ? agents.filter((a) => a.teamId === teamId) : agents;
  const selectCls = 'h-9 rounded-md border border-slate-300 bg-white px-2 text-sm';

  return (
    <div className="flex h-full min-h-0">
      <nav className="w-60 shrink-0 space-y-1.5 overflow-y-auto border-r border-slate-200 bg-white p-3" aria-label="Report types">
        <div className="px-2 pb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Reports</div>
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

      <div className="min-w-0 flex-1 space-y-5 overflow-y-auto p-8">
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

        <div className="flex flex-wrap items-end gap-2">
          <select aria-label="Period" className={selectCls} value="" onChange={(e) => e.target.value && set(preset(e.target.value))}>
            <option value="">Quick period…</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
            <option value="month">This month</option>
            <option value="lastmonth">Last month</option>
          </select>
          <label className="text-xs text-slate-500">
            From
            <input type="date" className={cn(selectCls, 'ml-1')} value={from} max={to} onChange={(e) => e.target.value && set({ from: e.target.value })} />
          </label>
          <label className="text-xs text-slate-500">
            To
            <input type="date" className={cn(selectCls, 'ml-1')} value={to} min={from} onChange={(e) => e.target.value && set({ to: e.target.value })} />
          </label>
          {teams.length > 1 && (
            <select aria-label="Team" className={selectCls} value={teamId} onChange={(e) => set({ teamId: e.target.value, agentId: '' })}>
              <option value="">All teams</option>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
          {filteredAgents.length > 0 && type !== 'team' && (
            <select aria-label="Agent" className={selectCls} value={agentId} onChange={(e) => set({ agentId: e.target.value })}>
              <option value="">All agents</option>
              {filteredAgents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          )}
          <span className="pb-2 text-xs text-slate-500">Dates are in UTC (the day starts 08:00 Taipei).</span>
        </div>

        {error && <Alert>{error}</Alert>}
        {data?.note && <p className="text-sm text-slate-600">{data.note}</p>}
        {data && canDrill && data.rows.some((r) => r.drill) && <p className="text-xs text-slate-500">Click a row to see the findings behind it and open each chat at the message.</p>}
        {data && (
          <ReportTable
            data={data}
            loading={loading}
            onDrill={
              canDrill
                ? (row) => {
                    const label = String(row.name ?? row.label ?? row.ruleCode ?? row.period ?? row.agent ?? '');
                    setDrill({ title: `${data.title}: ${label}`, filters: { from, to, ...(teamId ? { teamId } : {}), ...(agentId ? { agentId } : {}), ...row.drill } });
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

function ReportTable({ data, loading, onDrill }: { data: ReportData; loading: boolean; onDrill?: (r: Row) => void }) {
  const numeric = (k: Kind) => k === 'int' || k === 'pct' || k === 'score';
  return (
    <div className={cn('overflow-x-auto rounded-lg border border-slate-200 bg-white', loading && 'opacity-60')}>
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
          <tr>
            {data.columns.map((c) => (
              <th key={c.key} className={cn('whitespace-nowrap px-3 py-2.5 font-medium', numeric(c.kind) && 'text-right')}>
                {c.label}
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
                  className={cn('px-3 py-2', numeric(c.kind) ? 'whitespace-nowrap text-right tabular-nums' : ['reason', 'matchedText', 'title'].includes(c.key) ? 'min-w-56 max-w-md' : 'whitespace-nowrap')}
                >
                  {c.kind === 'chat' ? (
                    <Link to={`/monitoring/${(r[c.key] as ChatRef).chatId}?seq=${(r[c.key] as ChatRef).seq}`} className="whitespace-nowrap font-mono text-xs text-brand-700 hover:underline" onClick={(e) => e.stopPropagation()}>
                      {formatCell(r[c.key], c.kind)}
                    </Link>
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
                <td key={c.key} className={cn('px-3 py-2', numeric(c.kind) && 'text-right tabular-nums')}>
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

function DrillModal({ title, filters, onClose }: { title: string; filters: Record<string, string>; onClose: () => void }) {
  const [data, setData] = useState<{ columns: Column[]; rows: Row[]; truncated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ columns: Column[]; rows: Row[]; truncated: boolean }>(`/reports/findings?${new URLSearchParams(filters).toString()}`).then(setData, (e) => setError(errorMessage(e)));
  }, [filters]);
  return (
    <Modal title={title} onClose={onClose} wide>
      {error && <Alert>{error}</Alert>}
      {!data && !error && <p className="text-sm text-slate-500">Loading…</p>}
      {data && (
        <div className="max-h-[60vh] space-y-2 overflow-y-auto">
          <p className="text-xs text-slate-500">
            {data.rows.length} finding(s){data.truncated ? ' (first 500)' : ''}. Click a chat to open it at the message.
          </p>
          <ul className="divide-y divide-slate-100">
            {data.rows.map((r) => {
              const chat = r.chat as ChatRef;
              return (
                <li key={String(r.id)} className="py-2 text-sm">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <Link to={`/monitoring/${chat.chatId}?seq=${chat.seq}`} className="font-mono text-xs text-brand-700 hover:underline">
                      {chat.label}
                    </Link>
                    <span className="text-xs text-slate-500">
                      {String(r.date)} · {String(r.agent)} · {String(r.ruleCode)} · {String(r.severityLabel)}
                      {r.human !== '—' ? ` · ${String(r.human)}` : ''}
                    </span>
                  </div>
                  <p className="text-slate-700">{String(r.reason)}</p>
                  {r.matchedText ? <p className="text-xs italic text-slate-500">“{String(r.matchedText)}”</p> : null}
                </li>
              );
            })}
          </ul>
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
