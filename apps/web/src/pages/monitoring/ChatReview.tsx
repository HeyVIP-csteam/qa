import { ArrowLeft, ExternalLink, Loader2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api, errorMessage } from '../../lib/api';
import { ChatRoom } from './ChatRoom';
import { QaPanel } from './QaPanel';
import type { ChatDetail } from './shared';

/**
 * One chat with its QA result in a pop-up (from a report), so it can be reviewed without leaving the page:
 * the conversation on the left, findings and review buttons on the right.
 */
export function ChatReviewModal({
  chatId,
  seq,
  onClose,
  onBack,
  position,
  onPrev,
  onNext,
}: {
  chatId: string;
  seq?: number | null;
  onClose: () => void;
  /** Back to the list the chat was picked from. */
  onBack?: () => void;
  /** "2 of 5" when the chat is one of several. */
  position?: { index: number; total: number };
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const [detail, setDetail] = useState<ChatDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(seq ?? null);
  const [jump, setJump] = useState<{ seq: number; n: number } | null>(seq ? { seq, n: 1 } : null);
  const req = useRef(0);

  const load = useCallback(async () => {
    const no = ++req.current;
    try {
      const d = await api<ChatDetail>(`/chats/${encodeURIComponent(chatId)}`);
      if (no !== req.current) return;
      setDetail(d);
      setError(null);
    } catch (e) {
      if (no === req.current) setError(errorMessage(e));
    }
  }, [chatId]);

  useEffect(() => {
    setDetail(null);
    setSelectedSeq(seq ?? null);
    setJump(seq ? { seq, n: 1 } : null);
    void load();
  }, [chatId, seq, load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[60] flex items-stretch justify-center bg-slate-900/50 p-3 sm:p-6" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Chat review"
        className="flex w-full max-w-[1500px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-2.5">
          {onBack && (
            <button type="button" onClick={onBack} className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-sm text-slate-700 hover:bg-slate-50">
              <ArrowLeft className="size-4" aria-hidden /> Back to list
            </button>
          )}
          {position && position.total > 1 && (
            <div className="flex items-center gap-1 text-sm text-slate-600">
              <button type="button" disabled={!onPrev} onClick={onPrev} className="rounded-md border border-slate-300 px-2 py-1 hover:bg-slate-50 disabled:opacity-40">
                Previous
              </button>
              <span className="px-1 tabular-nums">
                {position.index + 1} of {position.total}
              </span>
              <button type="button" disabled={!onNext} onClick={onNext} className="rounded-md border border-slate-300 px-2 py-1 hover:bg-slate-50 disabled:opacity-40">
                Next
              </button>
            </div>
          )}
          <h2 className="flex-1 truncate text-base font-semibold text-slate-900">
            {detail ? `Chat ${detail.chat.externalChatId}` : 'Chat review'}
          </h2>
          <Link
            to={`/monitoring/${chatId}${selectedSeq ? `?seq=${selectedSeq}` : ''}`}
            target="_blank"
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm text-brand-700 hover:bg-slate-50"
          >
            Open in Chat Monitoring <ExternalLink className="size-3.5" aria-hidden />
          </Link>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600" aria-label="Close">
            <X className="size-5" />
          </button>
        </div>
        <div className="flex min-h-0 flex-1">
          {detail ? (
            <>
              <ChatRoom
                detail={detail}
                selectedSeq={selectedSeq}
                jump={jump}
                onSelectSeq={setSelectedSeq}
                onDeleted={onClose}
              />
              <div className="flex min-h-0 border-l border-slate-200">
                <QaPanel
                  detail={detail}
                  selectedSeq={selectedSeq}
                  onSelectSeq={setSelectedSeq}
                  onJump={(s) => setJump((j) => ({ seq: s, n: (j?.n ?? 0) + 1 }))}
                  onChanged={load}
                />
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-slate-500">
              {error ? (
                <>
                  {error}
                  <button type="button" onClick={() => void load()} className="rounded-md border border-slate-300 px-3 py-1 text-xs hover:bg-slate-50">
                    Retry
                  </button>
                </>
              ) : (
                <>
                  <Loader2 className="size-7 animate-spin text-red-500" aria-hidden /> Loading chat…
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
