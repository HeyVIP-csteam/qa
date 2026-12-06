import { MessagesSquare } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { api, errorMessage } from '../../lib/api';
import { ChatList, type Filters } from './ChatList';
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
  const [filters, setFilters] = useState<Filters>({ q: '', status: mode === 'review' ? 'needs_review' : '', workspace: '', agentId: '', from: '', to: '' });
  const [detail, setDetail] = useState<ChatDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const seqParam = params.get('seq');
  const selectedSeq = seqParam ? Number(seqParam) : null;

  const load = useCallback(async () => {
    if (!chatId) return setDetail(null);
    try {
      setDetail(await api<ChatDetail>(`/chats/${encodeURIComponent(chatId)}`));
      setError(null);
    } catch (e) {
      setDetail(null);
      setError(errorMessage(e));
    }
  }, [chatId]);
  useEffect(() => {
    void load();
  }, [load]);

  const setSeq = (seq: number | null) => setParams(seq == null ? {} : { seq: String(seq) }, { replace: true });

  return (
    <div className="flex h-full min-h-0">
      <ChatList
        filters={filters}
        onFilters={setFilters}
        selectedId={chatId ?? null}
        onSelect={(id) => navigate(`${base}/${id}`)}
        reloadKey={reloadKey}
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
            onSelectSeq={setSeq}
            onDeleted={() => {
              navigate(base);
              setReloadKey((k) => k + 1);
            }}
          />
          <QaPanel
            detail={detail}
            selectedSeq={selectedSeq}
            onSelectSeq={setSeq}
            onChanged={async () => {
              await load();
              setReloadKey((k) => k + 1);
            }}
          />
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 bg-slate-50 text-sm text-slate-500">
          <MessagesSquare className="size-8 text-slate-300" aria-hidden />
          {chatId ? (error ?? 'Loading…') : mode === 'review' ? 'Pick a chat that needs review.' : 'Pick a chat to see the conversation and its QA result.'}
        </div>
      )}
    </div>
  );
}
