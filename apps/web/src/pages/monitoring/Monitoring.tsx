import { MessagesSquare, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState, useRef } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { DATE_PRESETS } from '../../components/DateRangePicker';
import { api, errorMessage } from '../../lib/api';
import { ChatList, type Filters } from './ChatList';
import type { ChatListItem } from './shared';
import { ChatRoom } from './ChatRoom';
import { QaPanel } from './QaPanel';
import type { ChatDetail } from './shared';

/**
 * Chat Monitoring: chat list | chat room | QA detection panel.
 * The Review Queue is the same view, opened on "Needs human review".
 * Links: /monitoring/<chat id>?seq=<message number> opens a chat at a message (used by reports).
 */
export function Monitoring({ mode }: { mode: 'all' | 'review' }) {
  const base = mode === 'review' ? '/review' : '/monitoring';
  const { chatId } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  // Opens on today's chats (as the Dashboard does); pick another range to see older chats.
  const [filters, setFilters] = useState<Filters>(() => ({ q: '', status: mode === 'review' ? 'needs_review' : '', workspace: '', severity: '', agentId: '', ...DATE_PRESETS[0]!.range() }));
  const [detail, setDetail] = useState<ChatDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  /** The reviewed chat's card, updated in the list at once (no reload, the list keeps its place). */
  const [patch, setPatch] = useState<Partial<ChatListItem> & { id: string } | null>(null);
  const seqParam = params.get('seq');
  const selectedSeq = seqParam ? Number(seqParam) : null;

  // Only the newest request counts (clicking quickly through chats never shows an older one),
  // and a slow answer shows "Retry" instead of loading for ever.
  const requestNo = useRef(0);
  const [slow, setSlow] = useState(false);
  const load = useCallback(async () => {
    const no = ++requestNo.current;
    setSlow(false);
    if (!chatId) return setDetail(null);
    setDetail((d) => (d && d.chat.id === chatId ? d : null));
    const timer = window.setTimeout(() => no === requestNo.current && setSlow(true), 12_000);
    try {
      const d = await api<ChatDetail>(`/chats/${encodeURIComponent(chatId)}`);
      if (no !== requestNo.current) return;
      setDetail(d);
      setError(null);
      return d;
    } catch (e) {
      if (no !== requestNo.current) return;
      setDetail(null);
      setError(errorMessage(e));
    } finally {
      window.clearTimeout(timer);
      if (no === requestNo.current) setSlow(false);
    }
  }, [chatId]);
  useEffect(() => {
    void load();
  }, [load]);

  const setSeq = (seq: number | null) => setParams(seq == null ? {} : { seq: String(seq) }, { replace: true });
  const [qaOpen, setQaOpen] = useState(false);
  useEffect(() => setQaOpen(false), [chatId]);
  // "Go to message" from a finding: the chat scrolls there and the message flashes (n repeats a jump).
  const [jump, setJump] = useState<{ seq: number; n: number } | null>(null);
  const jumpTo = (seq: number) => {
    setJump((j) => ({ seq, n: (j?.n ?? 0) + 1 }));
    setQaOpen(false); // narrow screens: close the QA drawer so the chat is visible
  };
  const panel = detail && (
    <QaPanel
      detail={detail}
      selectedSeq={selectedSeq}
      onSelectSeq={setSeq}
      onJump={jumpTo}
      onChanged={async () => {
        const d = await load();
        if (d) {
          setPatch({
            id: d.chat.id,
            reviewedAt: d.human.reviewedAt,
            humanStatus: d.human.status,
            // After "Re-check with current rules" the card shows the new result too.
            qaStatus: d.ai.status,
            qaScore: d.ai.score,
            findingCount: d.findings.length,
            criticalCount: d.findings.filter((f) => f.severity === 'critical').length,
            majorCount: d.findings.filter((f) => f.severity === 'major').length,
            minorCount: d.findings.filter((f) => f.severity === 'minor').length,
            ofiCount: d.findings.filter((f) => f.severity === 'opportunity_for_improvement').length,
            confirmedCount: d.findings.filter((f) => f.human.decision === 'confirmed').length,
            rejectedCount: d.findings.filter((f) => f.human.decision === 'rejected').length,
            rejectReasons:
              d.findings
                .filter((f) => f.human.decision === 'rejected')
                .map((f) => [...f.reviews].reverse().find((r) => r.decision === 'rejected')?.comment)
                .filter(Boolean)
                .join(' | ') || null,
          });
        } else setReloadKey((k) => k + 1);
      }}
    />
  );

  return (
    <div className="flex h-full min-h-0">
      <ChatList
        filters={filters}
        onFilters={setFilters}
        selectedId={chatId ?? null}
        onSelect={(id) => navigate(`${base}/${id}`)}
        reloadKey={reloadKey}
        patch={patch}
        onDeleted={(ids) => {
          if (chatId && ids.includes(chatId)) navigate(base);
          setReloadKey((k) => k + 1);
        }}
      />
      {detail && detail.chat.id === chatId ? (
        <>
          <ChatRoom
            detail={detail}
            selectedSeq={selectedSeq}
            jump={jump}
            onSelectSeq={(seq) => {
              setSeq(seq);
              if (seq != null) setQaOpen(true); // a finding marker was clicked: show the QA panel on narrow screens
            }}
            onOpenQa={() => setQaOpen(true)}
            onDeleted={() => {
              navigate(base);
              setReloadKey((k) => k + 1);
            }}
          />
          {/* Wide screens (1536 px and more): the QA panel sits next to the chat. */}
          <div className="hidden min-h-0 2xl:flex">{panel}</div>
          {/* Narrower screens: it opens over the chat from the "QA result" button. */}
          {qaOpen && (
            <div className="fixed inset-0 z-40 2xl:hidden" role="dialog" aria-label="QA result">
              <button type="button" aria-label="Close the QA result" className="absolute inset-0 bg-slate-900/30" onClick={() => setQaOpen(false)} />
              <div className="absolute inset-y-0 right-0 flex max-w-full shadow-2xl">
                <button
                  type="button"
                  onClick={() => setQaOpen(false)}
                  className="absolute right-3 top-3 z-10 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-xs text-slate-600 hover:bg-slate-50"
                >
                  Close
                </button>
                {panel}
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 bg-slate-50 text-sm text-slate-500">
          {chatId && !error ? (
            <Loader2 className="size-7 animate-spin text-red-500" aria-hidden />
          ) : (
            <MessagesSquare className="size-8 text-slate-300" aria-hidden />
          )}
          {chatId ? (error ?? (slow ? 'This chat is taking longer than usual…' : 'Loading chat…')) : mode === 'review' ? 'Pick a chat that needs review.' : 'Pick a chat to see the conversation and its QA result.'}
          {chatId && (error || slow) && (
            <button
              type="button"
              onClick={() => void load()}
              className="mt-1 rounded-md border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Retry
            </button>
          )}
        </div>
      )}
    </div>
  );
}
