import { confirmDialog } from '../../components/Feedback';
import { AlertTriangle, CheckSquare, MoreHorizontal, Search, Trash2, UserCheck, CheckCircle2, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { DateRangeButton } from '../../components/DateRangePicker';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/cn';
import { deleteChats, StatusBadge, type ChatListItem } from './shared';

export interface Filters {
  q: string;
  status: string;
  workspace: string;
  /** Only chats with a finding of this severity. */
  severity?: string;
  agentId: string;
  from: string;
  to: string;
}

interface Facets {
  workspaces: string[];
  agents: { id: string; name: string; agentCode: string }[];
  needsReview: number;
}

const STATUS_OPTIONS: [string, string][] = [
  ['', 'All chats'],
  ['needs_review', 'Needs human review'],
  ['critical', 'Has a critical finding'],
  ['ai_not_mistake', 'AI review: not a mistake'],
  ['ai_mistake', 'AI review: mistake'],
  ['fail', 'Rule check: Fail'],
  ['review', 'Rule check: Review'],
  ['pass', 'Rule check: Pass'],
  ['pending', 'Not checked yet'],
  ['reviewed', 'Reviewed by a person'],
  ['overridden', 'Result overridden'],
  ['confirmed', 'Has confirmed findings'],
  ['rejected', 'Has rejected findings'],
];

const selectCls = 'h-9 min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-700 focus:border-brand-500 focus:outline-none';

export function ChatList({
  filters,
  onFilters,
  selectedId,
  onSelect,
  reloadKey,
  patch,
  onDeleted,
}: {
  filters: Filters;
  onFilters: (f: Filters) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  reloadKey: number;
  /** A reviewed chat's new review state: merged into its card at once. */
  patch?: (Partial<ChatListItem> & { id: string }) | null;
  /** Called with the ids that were deleted. */
  onDeleted: (ids: string[]) => void;
}) {
  const { can } = useAuth();
  const canDelete = can('integrations.manage');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  /** Checkboxes only show after "⋯ → Select chats". */
  const [selecting, setSelecting] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  async function deletePicked() {
    const ids = [...picked];
    if (!(await confirmDialog({ title: `Delete ${ids.length} chat${ids.length === 1 ? '' : 's'}?`, message: 'This cannot be undone. Chats a person already reviewed are kept. They can be read from ICX again.', danger: true }))) return;
    setDeleting(true);
    try {
      const r = await deleteChats(ids);
      setNotice(`${r.deleted} chat(s) deleted${r.skippedReviewed ? `, ${r.skippedReviewed} kept (already reviewed)` : ''}.`);
      setPicked(new Set());
      setSelecting(false);
      onDeleted(ids);
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      setDeleting(false);
    }
  }
  const [chats, setChats] = useState<ChatListItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [facets, setFacets] = useState<Facets | null>(null);
  const [q, setQ] = useState(filters.q);
  const reqId = useRef(0);

  useEffect(() => {
    void api<Facets>('/chats/facets').then(setFacets, () => undefined);
  }, [reloadKey]);

  // Debounced search box.
  useEffect(() => {
    const t = setTimeout(() => q !== filters.q && onFilters({ ...filters, q }), 300);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  const qs = (extra: Record<string, string> = {}) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...filters, ...extra })) if (v) p.set(k, v);
    return p.toString();
  };

  async function load(append: boolean) {
    const id = ++reqId.current;
    setLoading(true);
    try {
      const r = await api<{ chats: ChatListItem[]; nextCursor: string | null }>(`/chats?${qs(append && cursor ? { cursor } : {})}`);
      if (id !== reqId.current) return;
      setChats((prev) => (append ? [...prev, ...r.chats] : r.chats));
      setCursor(r.nextCursor);
      setError(null);
    } catch (e) {
      if (id === reqId.current) setError(errorMessage(e));
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }
  useEffect(() => {
    void load(false);
  }, [filters, reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (patch) setChats((cs) => cs.map((c) => (c.id === patch.id ? { ...c, ...patch } : c)));
  }, [patch]);

  const set = (k: keyof Filters) => (e: React.ChangeEvent<HTMLSelectElement | HTMLInputElement>) => onFilters({ ...filters, [k]: e.target.value });

  return (
    <aside className="flex w-72 shrink-0 flex-col border-r border-slate-200 bg-white xl:w-80" aria-label="Chats">
      <div className="space-y-2 border-b border-slate-200 p-3">
        <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" aria-hidden />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Username, chat ID or agent name"
            aria-label="Search chats"
            className="h-9 w-full rounded-md border border-slate-300 pl-8 pr-2 text-sm focus:border-brand-500 focus:outline-none"
          />
        </div>
        {canDelete && (
          <div className="relative">
            <button
              type="button"
              aria-label="More"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((o) => !o)}
              className="grid h-9 w-9 place-items-center rounded-md border border-slate-300 text-slate-600 hover:bg-slate-50"
            >
              <MoreHorizontal className="size-4" />
            </button>
            {moreOpen && (
              <>
                <button type="button" aria-label="Close" className="fixed inset-0 z-10 cursor-default" onClick={() => setMoreOpen(false)} />
                <div role="menu" className="absolute right-0 z-20 mt-1 w-44 rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setSelecting((v) => !v);
                      setPicked(new Set());
                      setMoreOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-slate-100"
                  >
                    <CheckSquare className="size-4 text-slate-500" /> {selecting ? 'Stop selecting' : 'Select chats'}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
        </div>
        <div className="grid grid-cols-2 gap-x-2 gap-y-2.5">
          <FilterLabel label="Period" className="col-span-2">
            <DateRangeButton className="w-full" allowEmpty value={{ from: filters.from, to: filters.to }} onChange={(r) => onFilters({ ...filters, from: r.from, to: r.to })} />
          </FilterLabel>
          <FilterLabel label="Result" className="col-span-2">
            <select className={cn(selectCls, 'w-full')} value={filters.status} onChange={set('status')}>
              {STATUS_OPTIONS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                  {v === 'needs_review' && facets ? ` (${facets.needsReview})` : ''}
                </option>
              ))}
            </select>
          </FilterLabel>
          <FilterLabel label="Currency">
            <select className={cn(selectCls, 'w-full')} value={filters.workspace} onChange={set('workspace')}>
              <option value="">All currencies</option>
              {facets?.workspaces.map((w) => (
                <option key={w} value={w}>
                  {w}
                </option>
              ))}
            </select>
          </FilterLabel>
          <FilterLabel label="Severity">
            <select className={cn(selectCls, 'w-full')} value={filters.severity ?? ''} onChange={set('severity')}>
              <option value="">All severities</option>
              <option value="critical">Critical</option>
              <option value="major">Major</option>
              <option value="minor">Minor</option>
              <option value="opportunity_for_improvement">Opportunity</option>
            </select>
          </FilterLabel>
        </div>
      </div>

      {canDelete && selecting && !notice && (
        <div className="flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2 text-xs">
          <span className="font-medium text-slate-700">{picked.size} selected</span>
          <button type="button" onClick={() => setPicked(new Set(chats.map((c) => c.id)))} className="text-brand-700 hover:underline">
            Select all
          </button>
          <button
            type="button"
            disabled={deleting || picked.size === 0}
            onClick={() => void deletePicked()}
            className="ml-auto inline-flex items-center gap-1 rounded-md bg-red-600 px-2.5 py-1 font-medium text-white hover:bg-red-700 disabled:opacity-40"
          >
            <Trash2 className="size-3.5" /> {deleting ? 'Deleting…' : 'Delete'}
          </button>
          <button
            type="button"
            onClick={() => {
              setSelecting(false);
              setPicked(new Set());
            }}
            className="text-slate-500 hover:underline"
          >
            Cancel
          </button>
        </div>
      )}
      {canDelete && !selecting && notice && (
        <div className="flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2 text-xs">
          {picked.size > 0 ? (
            <>
              <span className="font-medium text-slate-700">{picked.size} selected</span>
              <button type="button" onClick={() => setPicked(new Set())} className="text-slate-500 hover:underline">
                Clear
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void deletePicked()}
                className="ml-auto inline-flex items-center gap-1 rounded-md bg-red-600 px-2.5 py-1 font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                <Trash2 className="size-3.5" /> {deleting ? 'Deleting…' : 'Delete'}
              </button>
            </>
          ) : (
            <>
              <span className="text-slate-600">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} className="ml-auto text-slate-500 hover:underline">
                Close
              </button>
            </>
          )}
        </div>
      )}
      <ul className="relative flex-1 divide-y divide-slate-100 overflow-y-auto">
        {error && <li className="p-4 text-sm text-red-700">{error}</li>}
        {!error && !loading && chats.length === 0 && <li className="p-6 text-center text-sm text-slate-500">No chats match these filters.{filters.from && <span className="mt-1 block">To see older chats, choose another date range.</span>}</li>}
        {chats.map((c) => (
          <li key={c.id} className={cn('flex items-start', c.id === selectedId && 'bg-brand-50')}>
            {canDelete && selecting && (
              <input
                type="checkbox"
                aria-label={`Select chat ${c.externalChatId}`}
                className="ml-3 mt-3 size-4 shrink-0 accent-brand-600"
                checked={picked.has(c.id)}
                onChange={(e) =>
                  setPicked((p) => {
                    const n = new Set(p);
                    if (e.target.checked) n.add(c.id);
                    else n.delete(c.id);
                    return n;
                  })
                }
              />
            )}
            <button
              onClick={() => onSelect(c.id)}
              aria-current={c.id === selectedId ? 'true' : undefined}
              className={cn('block min-w-0 flex-1 px-3 py-2.5 text-left hover:bg-slate-50', c.id === selectedId && 'bg-brand-50 hover:bg-brand-50')}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className={cn('truncate text-sm font-semibold', c.customerUsername ? 'text-slate-900' : 'text-slate-400 italic font-medium')} title="Player ID (DI User ID)">
                  {c.customerUsername ?? 'Anonymous'}
                </span>
                <span className="shrink-0 text-[11px] text-slate-500 tabular-nums" title="Ended (GMT+8); newest first">
                  {listTime(c.endedAt)}
                </span>
              </div>
              {/* Same layout for every chat: agent left, currency and brand right, on one line. */}
              <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-slate-500">
                <span className="truncate">Agent: {c.agentName}</span>
                {c.agentKind === 'bot' && <BotTag />}
                <span className="ml-auto flex shrink-0 items-center gap-1">
                  {c.workspace && <span className="whitespace-nowrap rounded-full bg-brand-50 px-1.5 py-0.5 font-medium text-brand-700">{c.workspace}</span>}
                  {c.brand && <span className="max-w-28 truncate rounded-full bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600">{c.brand}</span>}
                </span>
              </div>
              <p className="mt-0.5 truncate text-xs text-slate-500">{c.preview || '—'}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <StatusBadge status={c.humanStatus ?? c.qaStatus} human={!!c.humanStatus} size="sm" />
                <SeverityCounts c={c} />
                {(c.reviewedAt || c.humanStatus) && (
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-slate-500" title="Reviewed by a person">
                    <UserCheck className="size-3" aria-hidden /> reviewed
                  </span>
                )}
                {(c.confirmedCount ?? 0) > 0 && (
                  <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700" title="Findings a reviewer confirmed">
                    <CheckCircle2 className="size-3" aria-hidden /> {c.confirmedCount} confirmed
                  </span>
                )}
                {(c.rejectedCount ?? 0) > 0 && (
                  <span
                    className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full bg-red-50 px-1.5 py-0.5 text-[11px] font-medium text-red-700"
                    title={c.rejectReasons ? `Rejected because: ${c.rejectReasons}` : 'Findings a reviewer rejected'}
                  >
                    <XCircle className="size-3" aria-hidden /> {c.rejectedCount} rejected
                  </span>
                )}
              </div>
            </button>
          </li>
        ))}
        {cursor && (
          <li className="p-3">
            <button onClick={() => void load(true)} disabled={loading} className="w-full rounded-md border border-slate-300 py-1.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              {loading ? 'Loading…' : 'Load more'}
            </button>
          </li>
        )}
        {loading && chats.length === 0 && <li className="p-6 text-center text-sm text-slate-500">Loading…</li>}
      </ul>
    </aside>
  );
}

/** "1 Critical", "2 Major", "1 Minor" in red / orange / yellow. */
const SEV_PILLS = [
  { key: 'criticalCount', label: 'Critical', cls: 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-200 dark:ring-red-800' },
  { key: 'majorCount', label: 'Major', cls: 'bg-orange-50 text-orange-700 dark:bg-orange-950 dark:text-orange-200 dark:ring-orange-800' },
  { key: 'minorCount', label: 'Minor', cls: 'bg-yellow-50 text-yellow-800 dark:bg-yellow-950 dark:text-yellow-200 dark:ring-yellow-800' },
  { key: 'ofiCount', label: 'Opportunity', cls: 'bg-slate-50 text-slate-600' },
] as const;
function SeverityCounts({ c }: { c: ChatListItem }) {
  return (
    <>
      {SEV_PILLS.filter((p) => (c[p.key] ?? 0) > 0).map((p) => (
        <span key={p.key} className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium', p.cls)}>
          <AlertTriangle className="size-3" aria-hidden />
          {c[p.key]} {p.label}
        </span>
      ))}
    </>
  );
}

export function BotTag() {
  return <span className="shrink-0 rounded-md bg-violet-50 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700 ring-1 ring-violet-200">Bot</span>;
}

/** A labelled filter in the chat list (same look as the filter panels on other pages, sized for the narrow column). */
function FilterLabel({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <label className={cn('block min-w-0', className)}>
      <span className="mb-1 block text-xs font-semibold text-slate-700">{label}</span>
      {children}
    </label>
  );
}

/** "16:22" today, "6 Dec 16:22" before (GMT+8), so the newest-first order is visible. */
function listTime(iso: string): string {
  const tz = 'Asia/Taipei';
  const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
  const d = new Date(iso);
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }).format(d);
  if (day(d) === day(new Date())) return time;
  return `${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: tz }).format(d)} ${time}`;
}
