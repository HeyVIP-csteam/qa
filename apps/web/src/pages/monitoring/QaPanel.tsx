import { Bot, CheckCircle2, Sparkles, BookOpen, ChevronDown, MessageSquarePlus, PencilLine, Plus, RefreshCw, ShieldAlert, User, UserPen, XCircle } from 'lucide-react';
import { useState, type FormEvent, type ReactNode, useRef } from 'react';
import { SEVERITY_LABELS, type Severity } from '@icx/shared';
import { Alert, Button, Field, Input, Modal, Select } from '../../components/ui';
import { api, errorMessage, ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { categoryLabel, counts, effectiveSeverity, SEVERITY_ORDER, SeverityTag, StatusBadge, type ChatDetail, type Finding, type QaStatus, type ReviewEntry } from './shared';

type Action =
  | { kind: 'reject' | 'severity' | 'comment' | 'confirm' | 'screenshot'; finding: Finding }
  | { kind: 'override' | 'chat_comment' }
  | { kind: 'add' };

export function QaPanel({
  detail,
  selectedSeq,
  onSelectSeq,
  onJump,
  onChanged,
}: {
  detail: ChatDetail;
  selectedSeq: number | null;
  onSelectSeq: (seq: number | null) => void;
  /** Scroll the chat to a message and flash it (does not filter the findings). */
  onJump: (seq: number) => void;
  onChanged: () => Promise<void>;
}) {
  const [action, setAction] = useState<Action | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { ai, human, findings, can } = detail;
  const active = findings.filter(counts);

  /** true when it worked (the button then shows "done"). */
  async function post(path: string, json: unknown, key: string): Promise<boolean> {
    setBusy(key);
    setError(null);
    try {
      await api(`/chats/${detail.chat.id}${path}`, { method: 'POST', json });
      setAction(null);
      await onChanged();
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'FINDING_NOT_FOUND') {
        // The chat was checked again meanwhile and this finding is gone: show the current findings.
        setAction(null);
        await onChanged();
        setError('This chat was just checked again and its findings were updated. Please look at them again.');
      } else setError(errorMessage(e));
      return false;
    } finally {
      setBusy(null);
    }
  }

  const shown = selectedSeq == null ? findings : findings.filter((f) => f.messageSeq === selectedSeq);
  const [jumpedId, setJumpedId] = useState<string | null>(null);

  return (
    <aside className="relative flex w-96 shrink-0 flex-col overflow-y-auto border-l border-slate-200 bg-white" aria-label="QA detection">
      {/* AI result */}
      <section className="space-y-3 border-b border-slate-200 p-4">
        <SourceLabel icon={<Bot className="size-3.5" />} text="QA result (rule check)" />
        {detail.chat.agent.code === 'WORKFLOW_BOT' ? (
          <p className="rounded-md bg-slate-50 p-3 text-sm text-slate-600">
            <b>Workflow / bot only.</b> This chat never reached an agent, so no agent rules are checked and it is not counted in agent reports. Read it to check the
            workflow itself.
          </p>
        ) : ai.status === 'pending' ? (
          <p className="text-sm text-slate-600">Waiting for the QA check. Chats are checked automatically every minute against the approved SOP rules.</p>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <StatusBadge status={ai.status} />
              <div className="text-right">
                <span className="text-2xl font-semibold tabular-nums">{ai.score == null ? '—' : ai.score.toFixed(0)}</span>
                <span className="text-xs text-slate-500"> / 100</span>
              </div>
            </div>
            <div className="grid grid-cols-4 gap-1 text-center">
              {SEVERITY_ORDER.map((s) => (
                <div key={s} className="rounded-md bg-slate-50 px-1 py-1.5">
                  <div className="text-base font-semibold tabular-nums">{findings.filter((f) => f.severity === s).length}</div>
                  <SeverityTag severity={s} />
                </div>
              ))}
            </div>
            <p className="text-[11px] text-slate-500">
              Rule set v{ai.ruleSetVersion ?? '—'} · checked {ai.evaluatedAt ? new Date(ai.evaluatedAt).toLocaleString() : '—'}
              {ai.sampled ? ' · sampled for human review' : ''}
            </p>
          </>
        )}
        {can.recheck && (
          <div className="flex items-center gap-2">
            <Button
              disabled={detail.reviewedFindings}
              doneLabel="Checked"
              title={detail.reviewedFindings ? 'A person already reviewed findings of this chat; the result is kept as reviewed.' : undefined}
              onClick={() => post('/recheck', {}, 'recheck')}
            >
              <RefreshCw className="size-4" /> {ai.status === 'pending' ? 'Check now' : 'Re-check with current rules'}
            </Button>
          </div>
        )}
      </section>

      {/* AI second opinion */}
      {findings.length > 0 && (
        <section className="space-y-2 border-b border-slate-200 p-4">
          <SourceLabel icon={<Sparkles className="size-3.5" />} text="AI review (second opinion)" />
          {ai.aiReviewedAt ? (
            <p className="text-xs text-slate-600">
              {findings.filter((f) => f.aiReview?.verdict === 'not_mistake').length} of {findings.length} finding{findings.length > 1 ? 's' : ''} look like no mistake to the AI ·{' '}
              {new Date(ai.aiReviewedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}. You decide with Confirm / Reject.
            </p>
          ) : (
            <p className="text-xs text-slate-600">Not reviewed by the AI yet. Press "AI review now" when you want a second opinion (uses the daily AI allowance).</p>
          )}
          {can.aiReview && (
            <Button doneLabel="Reviewed" onClick={() => post('/ai-review', {}, 'ai-review')} title="Reads the whole chat and the SOP rules. Uses the daily AI allowance (about 100–400 Neurons).">
              <Sparkles className="size-4" /> {ai.aiReviewedAt ? 'AI review again' : 'AI review now'}
            </Button>
          )}
        </section>
      )}

      {/* Human verdict */}
      <section className="space-y-3 border-b border-slate-200 p-4">
        <SourceLabel icon={<User className="size-3.5" />} text="Human review" />
        <div className="flex items-center justify-between gap-2">
          {human.status ? <StatusBadge status={human.status} human /> : <span className="text-sm text-slate-600">{human.reviewedAt ? 'Reviewed; AI result kept' : 'Not reviewed yet'}</span>}
          {human.reviewedAt && (
            <span className="text-right text-[11px] text-slate-500">
              {human.reviewedBy} · {new Date(human.reviewedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
        </div>
        {findings.length > 0 && (
          <p className="text-xs text-slate-500">
            After review: {active.length} of {findings.length} finding{findings.length > 1 ? 's' : ''} stand
            {active.some((f) => effectiveSeverity(f) === 'critical') ? ', including a critical one' : ''}.
          </p>
        )}
        {error && <Alert>{error}</Alert>}
        <div className="flex flex-wrap gap-2">
          {can.review && !human.reviewedAt && (
            <Button loading={busy === 'reviewed'} onClick={() => void post('/reviews', { decision: 'reviewed' }, 'reviewed')}>
              <CheckCircle2 className="size-4" /> Mark reviewed
            </Button>
          )}
          {can.override && (
            <Button onClick={() => setAction({ kind: 'override' })}>
              <ShieldAlert className="size-4" /> Override result
            </Button>
          )}
          {can.review && (
            <Button variant="ghost" onClick={() => setAction({ kind: 'chat_comment' })}>
              <MessageSquarePlus className="size-4" /> Comment
            </Button>
          )}
        </div>
        {detail.chatReviews.length > 0 && <History entries={detail.chatReviews} />}
      </section>

      {/* Findings */}
      <section className="flex-1 space-y-3 p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">
            Findings{selectedSeq != null ? ` on message #${selectedSeq}` : ''} ({shown.length})
          </h3>
          <div className="flex items-center gap-2">
            {selectedSeq != null && (
              <button className="text-xs text-brand-700 hover:underline" onClick={() => onSelectSeq(null)}>
                Show all
              </button>
            )}
            {can.review && ai.status !== 'pending' && (
              <Button className="h-8 px-3 text-xs" variant="primary" onClick={() => setAction({ kind: 'add' })}>
                <Plus className="size-3.5" /> Add mistake
              </Button>
            )}
          </div>
        </div>
        {shown.length === 0 && <p className="text-sm text-slate-500">{ai.status === 'pending' ? 'No findings until the chat is checked.' : 'No findings: the chat follows every rule in effect.'}</p>}
        {shown.map((f) => (
          <FindingCard
            key={f.id}
            f={f}
            canReview={can.review}
            busy={busy}
            selected={jumpedId === f.id}
            onGoto={() => {
              setJumpedId(f.id);
              onJump(f.messageSeq);
            }}
            onConfirm={() => setAction({ kind: 'confirm', finding: f })}
            onAction={(kind) => setAction({ kind, finding: f })}
          />
        ))}
      </section>

      {action?.kind === 'add' && (
        <AddMistakeModal
          detail={detail}
          seq={selectedSeq}
          busy={!!busy}
          error={error}
          onClose={() => {
            setAction(null);
            setError(null);
          }}
          onSubmit={(json) => post('/manual-findings', json, 'modal')}
        />
      )}
      {action && action.kind !== 'add' && (
        <ActionModal
          action={action}
          aiStatus={ai.status}
          busy={!!busy}
          error={error}
          onClose={() => {
            setAction(null);
            setError(null);
          }}
          onSubmit={(path, json) => void post(path, json, 'modal')}
        />
      )}
    </aside>
  );
}

function SourceLabel({ icon, text }: { icon: ReactNode; text: string }) {
  return (
    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
      {icon}
      {text}
    </div>
  );
}

const TYPE_LABEL: Record<Finding['findingType'], string> = { confirmed: 'Confirmed', potential: 'Potential', needs_review: 'Needs review' };

function FindingCard({
  f,
  canReview,
  busy,
  selected,
  onGoto,
  onConfirm,
  onAction,
}: {
  f: Finding;
  canReview: boolean;
  busy: string | null;
  selected: boolean;
  onGoto: () => void;
  onConfirm: () => void;
  onAction: (k: 'reject' | 'severity' | 'comment' | 'screenshot') => void;
}) {
  const rejected = f.human.decision === 'rejected';
  const confirmed = f.human.decision === 'confirmed';
  return (
    <article
      // The whole card goes to the message; its own buttons (Confirm, Reject …) keep their action.
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button, a, textarea, input, select, label')) return;
        onGoto();
      }}
      title="Go to the message"
      className={cn(
        'cursor-pointer space-y-2 rounded-lg border p-3 text-sm transition-colors hover:border-brand-300',
        selected ? 'border-brand-500 ring-2 ring-brand-100' : 'border-slate-200',
        rejected && 'bg-slate-50',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <SeverityTag severity={f.severity} struck={!!f.human.severity || rejected} />
            {f.human.severity && !rejected && (
              <>
                <span className="text-xs text-slate-400" aria-hidden>
                  →
                </span>
                <SeverityTag severity={f.human.severity} />
              </>
            )}
          </div>
          {f.manual ? (
            <div className="font-medium text-slate-900">{f.manual.subject}</div>
          ) : (
            <>
              <div className="font-medium text-slate-900">{f.evidence?.ruleTitle && f.evidence.ruleTitle !== f.ruleCode ? f.evidence.ruleTitle : categoryLabel(f.category)}</div>
              {f.evidence?.ruleTitle && f.evidence.ruleTitle !== f.ruleCode && <div className="text-xs text-slate-500">{categoryLabel(f.category)}</div>}
            </>
          )}
        </div>
        {f.messageSeq > 0 ? (
          <button onClick={onGoto} className="shrink-0 text-xs text-brand-700 hover:underline">
            Message #{f.messageSeq}
          </button>
        ) : (
          <span className="shrink-0 text-xs text-slate-500">Whole chat</span>
        )}
      </div>

      {f.manual ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
          <span className="inline-flex items-center gap-1 rounded-full border border-brand-300 bg-brand-50 px-2 py-0.5 font-medium text-brand-700">
            <UserPen className="size-3" aria-hidden /> Added by hand
          </span>
          {f.manual.by && <span>by {f.manual.by}</span>}
          <span>Not in SOP</span>
        </div>
      ) : (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
          {f.sopDefined ? <span className="font-mono">{f.ruleCode}</span> : <span className="font-medium text-amber-800">Not Defined in SOP</span>}
          <span>{TYPE_LABEL[f.findingType]}</span>
          <span>Confidence {Math.round(f.confidence * 100)}%</span>
        </div>
      )}

      {f.matchedText && <blockquote className="border-l-2 border-slate-300 pl-2 text-xs italic text-slate-600">“{f.matchedText}”</blockquote>}
      <p className="text-slate-700">{f.reason}</p>
      {f.recommendedReply && (
        <div className="rounded-md bg-slate-50 p-2 text-xs">
          <div className="mb-0.5 font-medium text-slate-600">Recommended reply</div>
          <p className="text-slate-700">{f.recommendedReply}</p>
        </div>
      )}
      {f.notMistakeWhen && (
        <details className="rounded-md bg-slate-50 p-2 text-xs">
          <summary className="flex cursor-pointer items-center gap-1 font-medium text-slate-600">
            <BookOpen className="size-3.5" aria-hidden /> SOP: not a mistake when…
          </summary>
          <p className="mt-1 whitespace-pre-wrap text-slate-700">{f.notMistakeWhen}</p>
        </details>
      )}
      {f.aiReview && (
        <div
          className={cn(
            'rounded-md border p-2 text-xs',
            f.aiReview.verdict === 'not_mistake'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100'
              : 'border-red-200 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100',
          )}
        >
          <div className="mb-0.5 flex items-center gap-1 font-semibold">
            <Sparkles className="size-3.5" aria-hidden /> AI review: {f.aiReview.verdict === 'not_mistake' ? 'not a mistake' : 'mistake'}
          </div>
          <p>{f.aiReview.reason}</p>
        </div>
      )}

      {f.human.decision && (
        <p className={cn('flex items-center gap-1 text-xs font-medium', rejected ? 'text-slate-600' : 'text-emerald-700')}>
          {rejected ? <XCircle className="size-3.5" aria-hidden /> : <CheckCircle2 className="size-3.5" aria-hidden />}
          {rejected ? (f.reviews.some((r) => r.decision === 'confirmed') ? 'Withdrawn by reviewer: does not count' : 'Rejected by reviewer: does not count') : 'Confirmed by reviewer'}
        </p>
      )}
      {rejected && (() => {
        const last = [...f.reviews].reverse().find((r) => r.decision === 'rejected');
        return last?.comment ? (
          <p className="rounded-md border border-red-200 bg-red-50 px-2 py-1 text-xs text-red-800">
            <span className="font-semibold">Why {f.reviews.some((r) => r.decision === 'confirmed') ? 'withdrawn' : 'rejected'}{last.reviewer ? ` (${last.reviewer})` : ''}:</span> {last.comment}
          </p>
        ) : null;
      })()}

      {confirmed && (f.screenshotUrl || canReview) && (
        <div className="flex items-center gap-1.5 text-xs">
          <span className="font-medium text-slate-600">Screenshot:</span>
          {f.screenshotUrl ? (
            <a href={f.screenshotUrl} target="_blank" rel="noopener noreferrer" className="truncate text-brand-700 hover:underline">
              {f.screenshotUrl.replace(/^https?:\/\//, '')}
            </a>
          ) : (
            <span className="text-slate-400">none</span>
          )}
          {canReview && (
            <button type="button" className="shrink-0 text-brand-700 hover:underline" onClick={() => onAction('screenshot')}>
              {f.screenshotUrl ? 'Change' : 'Add link'}
            </button>
          )}
        </div>
      )}
      {f.notify && <NotifyLine n={f.notify} />}

      {canReview && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          <SmallBtn
            tone="green"
            onClick={onConfirm}
            disabled={busy === `confirm-${f.id}` || f.human.decision === 'confirmed'}
            tip={{ title: 'Confirm', text: 'You agree this is the agent’s mistake. The finding stands and the chat is marked as reviewed.' }}
          >
            <CheckCircle2 className="size-3.5" /> Confirm
          </SmallBtn>
          <SmallBtn
            tone="red"
            onClick={() => onAction('reject')}
            disabled={rejected}
            tip={
              confirmed
                ? {
                    title: 'Withdraw',
                    text: 'It was confirmed, but it is not a mistake after all. You write why; it no longer counts, the Telegram message is marked WITHDRAWN and the Google Sheet row is removed.',
                  }
                : { title: 'Reject', text: 'Not a mistake. You write why; the finding is crossed out and no longer counts against the agent. The chat is marked as reviewed.' }
            }
          >
            <XCircle className="size-3.5" /> {confirmed ? 'Withdraw' : 'Reject'}
          </SmallBtn>
          <SmallBtn
            tone="orange"
            onClick={() => onAction('severity')}
            tip={{ title: 'Severity', text: 'It is a mistake, but the level is wrong: change it to Critical, Major, Minor or Opportunity. The chat is marked as reviewed.' }}
          >
            <PencilLine className="size-3.5" /> Severity
          </SmallBtn>
          <SmallBtn
            tone="blue"
            onClick={() => onAction('comment')}
            tip={{ title: 'Comment', text: 'Add a note only (e.g. “check with the team leader”). It is not a decision: the chat stays in Needs human review.' }}
          >
            <MessageSquarePlus className="size-3.5" /> Comment
          </SmallBtn>
        </div>
      )}
      <History entries={f.reviews} aiCreatedAt={f.createdAt} aiSeverity={f.severity} />
    </article>
  );
}

const SMALL_TONES = {
  green: 'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  red: 'border-red-300 bg-red-50 text-red-700 hover:bg-red-100 dark:border-red-800 dark:bg-red-950 dark:text-red-200',
  orange: 'border-orange-300 bg-orange-50 text-orange-700 hover:bg-orange-100 dark:border-orange-800 dark:bg-orange-950 dark:text-orange-200',
  blue: 'border-brand-300 bg-brand-50 text-brand-700 hover:bg-brand-100',
  plain: 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
};
function SmallBtn({ children, tone = 'plain', tip, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: keyof typeof SMALL_TONES; tip?: { title: string; text: string } }) {
  const button = (
    <button {...p} className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium disabled:pointer-events-none disabled:opacity-40 ${SMALL_TONES[tone]}`}>
      {children}
    </button>
  );
  return tip ? <Tip {...tip}>{button}</Tip> : button;
}

/**
 * Explanation shown while the pointer is over a button (or it has keyboard focus). Placed on the
 * screen itself (fixed), above the button, or below when there is no room, and always fully visible.
 */
function Tip({ title, text, children }: { title: string; text: string; children: React.ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; below: boolean } | null>(null);
  const show = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const width = 256;
    const left = Math.min(Math.max(8, r.left + r.width / 2 - width / 2), window.innerWidth - width - 8);
    const below = r.top < 120;
    setPos({ left, top: below ? r.bottom + 8 : r.top - 8, below });
  };
  return (
    <span ref={ref} className="inline-flex" onMouseEnter={show} onMouseLeave={() => setPos(null)} onFocus={show} onBlur={() => setPos(null)}>
      {children}
      {pos && (
        <span
          role="tooltip"
          style={{ left: pos.left, top: pos.top, width: 256, transform: pos.below ? undefined : 'translateY(-100%)' }}
          className="pointer-events-none fixed z-50 rounded-lg bg-slate-900 px-3 py-2 text-left text-xs leading-relaxed text-white shadow-lg"
        >
          <span className="mb-0.5 block font-semibold">{title}</span>
          {text}
        </span>
      )}
    </span>
  );
}

const DECISION_TEXT: Record<ReviewEntry['decision'], string> = {
  confirmed: 'confirmed the finding',
  rejected: 'rejected the finding',
  severity_changed: 'changed severity',
  commented: 'commented',
  overridden: 'overrode the result',
  reviewed: 'marked the chat reviewed',
};

/** Audit trail: the AI entry first, then every human action in order. */
function History({ entries, aiCreatedAt, aiSeverity }: { entries: ReviewEntry[]; aiCreatedAt?: string; aiSeverity?: Severity }) {
  const [open, setOpen] = useState(false);
  if (!entries.length) return null;
  const at = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="text-xs">
      <button onClick={() => setOpen(!open)} className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800" aria-expanded={open}>
        <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} aria-hidden /> History ({entries.length + (aiCreatedAt ? 1 : 0)})
      </button>
      {open && (
        <ol className="mt-1.5 space-y-1.5 border-l border-slate-200 pl-3">
          {aiCreatedAt && aiSeverity && (
            <li className="text-slate-500">
              <Bot className="mr-1 inline size-3" aria-hidden />
              <b className="font-medium text-slate-700">AI</b> found it as {SEVERITY_LABELS[aiSeverity]} · {at(aiCreatedAt)}
            </li>
          )}
          {entries.map((e) => (
            <li key={e.id} className="text-slate-600">
              <User className="mr-1 inline size-3" aria-hidden />
              <b className="font-medium text-slate-800">{e.reviewer}</b> {DECISION_TEXT[e.decision]}
              {e.newSeverity ? ` to ${SEVERITY_LABELS[e.newSeverity]}` : ''}
              {e.newStatus ? ` to ${e.newStatus.toUpperCase()}` : ''} · {at(e.at)}
              {e.overrideReason && <p className="mt-0.5 text-slate-700">Reason: {e.overrideReason}</p>}
              {e.comment && <p className="mt-0.5 text-slate-700">“{e.comment}”</p>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

const OTHER = '__other__';

/** A mistake no SOP rule finds: confirmed at once, sent to Telegram and the Google Sheet. */
function AddMistakeModal({
  detail,
  seq,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  detail: ChatDetail;
  seq: number | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (json: unknown) => Promise<boolean>;
}) {
  const subjects = detail.mistakeSubjects?.length ? detail.mistakeSubjects : ['Wrong Information'];
  const [subject, setSubject] = useState(subjects[0]!);
  const [other, setOther] = useState('');
  const [severity, setSeverity] = useState<Severity>('major');
  const [messageSeq, setMessageSeq] = useState(String(seq ?? 0));
  const [remark, setRemark] = useState('');
  const [shot, setShot] = useState('');
  const chosen = subject === OTHER ? other.trim() : subject;
  const agentMsgs = detail.messages.filter((m) => m.sender === 'agent');
  const short = (t: string) => (t.length > 70 ? `${t.slice(0, 70)}…` : t);
  const ok = chosen.length > 0 && remark.trim().length >= 3;

  return (
    <Modal title="Add mistake" onClose={onClose} wide>
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (!ok) return;
          void onSubmit({ subject: chosen, severity, messageSeq: Number(messageSeq), remark: remark.trim(), ...(shot.trim() ? { screenshotUrl: shot.trim() } : {}) });
        }}
      >
        <p className="text-sm leading-relaxed text-slate-600">
          For a mistake no SOP rule finds. It is confirmed by you at once: it is sent to the Telegram group and written to the Google Sheet like any confirmed mistake, and it counts in the
          reports. It can be withdrawn later.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Mistake">
            <Select value={subject} onChange={(e) => setSubject(e.target.value)}>
              {subjects.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
              <option value={OTHER}>Other (type it)</option>
            </Select>
          </Field>
          <Field label="Severity">
            <Select value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}>
              {SEVERITY_ORDER.map((s) => (
                <option key={s} value={s}>
                  {SEVERITY_LABELS[s]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {subject === OTHER && (
          <Field label="Mistake name" hint="As it should appear in Telegram and the Sheet's Subject column.">
            <Input value={other} onChange={(e) => setOther(e.target.value)} maxLength={60} placeholder="e.g. Rude tone" autoFocus />
          </Field>
        )}
        <Field label="Message" hint="The agent message it is about, or the whole chat.">
          <Select value={messageSeq} onChange={(e) => setMessageSeq(e.target.value)}>
            <option value="0">Whole chat</option>
            {agentMsgs.map((m) => (
              <option key={m.seq} value={String(m.seq)}>
                #{m.seq} · {m.senderName}: {short(m.content.replace(/\s+/g, ' '))}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Remark" hint="What was wrong. Shown in Telegram and in the Sheet's Detailed Remark.">
          <textarea
            value={remark}
            onChange={(e) => setRemark(e.target.value)}
            rows={4}
            maxLength={2000}
            required
            className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 hover:border-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100"
            placeholder="e.g. Told the player the minimum deposit is 500; it is 1,000."
          />
        </Field>
        <Field label="Screenshot link (optional)">
          <Input value={shot} onChange={(e) => setShot(e.target.value)} placeholder="https://prnt.sc/…" inputMode="url" />
        </Field>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!ok}>
            <Plus className="size-4" /> Add and send
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ActionModal({
  action,
  aiStatus,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  action: Exclude<Action, { kind: 'add' }>;
  aiStatus: QaStatus;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (path: string, json: unknown) => void;
}) {
  const [text, setText] = useState('');
  const [shot, setShot] = useState('finding' in action ? (action.finding.screenshotUrl ?? '') : '');
  const [severity, setSeverity] = useState<Severity>('finding' in action ? effectiveSeverity(action.finding) : 'major');
  const [status, setStatus] = useState<Exclude<QaStatus, 'pending'>>(aiStatus === 'fail' ? 'pass' : 'fail');

  const withdraw = action.kind === 'reject' && action.finding.human.decision === 'confirmed';
  const title = {
    reject: withdraw ? 'Withdraw mistake' : 'Reject finding',
    confirm: 'Confirm mistake',
    screenshot: 'Screenshot link',
    severity: 'Change severity',
    comment: 'Comment on finding',
    override: 'Override the QA result',
    chat_comment: 'Comment on this chat',
  }[action.kind];

  function submit(e: FormEvent) {
    e.preventDefault();
    const f = 'finding' in action ? `/findings/${action.finding.id}/reviews` : '/reviews';
    const ref = 'finding' in action ? { ruleCode: action.finding.ruleCode, messageSeq: action.finding.messageSeq } : {};
    if (action.kind === 'reject') onSubmit(f, { decision: 'rejected', comment: text, ...ref });
    if (action.kind === 'confirm') onSubmit(f, { decision: 'confirmed', comment: text || undefined, screenshotUrl: shot.trim() || undefined, ...ref });
    if (action.kind === 'screenshot') onSubmit(`/findings/${action.finding.id}/screenshot`, { url: shot.trim() });
    if (action.kind === 'severity') onSubmit(f, { decision: 'severity_changed', newSeverity: severity, comment: text || undefined, ...ref });
    if (action.kind === 'comment') onSubmit(f, { decision: 'commented', comment: text, ...ref });
    if (action.kind === 'override') onSubmit(f, { decision: 'overridden', newStatus: status, overrideReason: text });
    if (action.kind === 'chat_comment') onSubmit(f, { decision: 'commented', comment: text });
  }

  const textLabel = withdraw ? 'Why is it withdrawn? (shown in the Telegram message)' : action.kind === 'reject' ? 'Why is this finding wrong?' : action.kind === 'confirm' ? 'Note (optional, sent with it)' : action.kind === 'override' ? 'Reason (kept in the audit trail)' : action.kind === 'severity' ? 'Note (optional)' : 'Comment';

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {action.kind === 'severity' && (
          <Field label="New severity" hint={`AI severity: ${SEVERITY_LABELS[action.finding.severity]}. The AI value is kept; this is recorded as the human value.`}>
            <Select value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}>
              {SEVERITY_ORDER.map((s) => (
                <option key={s} value={s}>
                  {SEVERITY_LABELS[s]}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {action.kind === 'override' && (
          <Field label="Final result" hint={`AI result: ${aiStatus === 'pending' ? 'not checked' : aiStatus.toUpperCase()}. The AI result is kept and shown next to yours.`}>
            <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="pass">Pass</option>
              <option value="fail">Fail</option>
              <option value="review">Review</option>
            </Select>
          </Field>
        )}
        {(action.kind === 'confirm' || action.kind === 'screenshot') && (
          <Field
            label={action.kind === 'confirm' ? 'Screenshot link (optional)' : 'Screenshot link'}
            hint={
              action.kind === 'confirm'
                ? 'e.g. https://prnt.sc/…. It is sent to the Telegram group and the Google Sheet with the mistake; you can add or change it later.'
                : 'The Telegram message and the Sheet row are updated. Empty removes it.'
            }
          >
            <input
              type="url"
              value={shot}
              onChange={(e) => setShot(e.target.value)}
              placeholder="https://prnt.sc/…"
              autoFocus
              className="block h-9 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-brand-500 focus:outline-none"
            />
          </Field>
        )}
        {action.kind !== 'screenshot' && (
        <Field label={textLabel}>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            required={action.kind !== 'severity' && action.kind !== 'confirm'}
            maxLength={2000}
            rows={4}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
          />
        </Field>
        )}
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            {action.kind === 'confirm' ? 'Confirm' : withdraw ? 'Withdraw' : 'Save'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

const NOTIFY_TEXT: Record<string, string> = {
  posted: 'Sent',
  sending: 'Sending…',
  pending: 'Sending…',
  withdrawn: 'Withdrawn',
  skipped: 'Not sent',
  failed: 'Sending failed',
};
/** Where the confirmed mistake was sent (Telegram / Google Sheet). */
function NotifyLine({ n }: { n: NonNullable<Finding['notify']> }) {
  const where = [n.telegram && 'Telegram', n.sheet && 'Google Sheet'].filter(Boolean).join(' + ');
  return (
    <p className={cn('text-[11px]', n.state === 'failed' ? 'text-red-700' : n.state === 'skipped' ? 'text-amber-700' : 'text-slate-500')} title={n.note ?? undefined}>
      {NOTIFY_TEXT[n.state] ?? n.state}
      {where && n.state !== 'skipped' ? ` · ${where}` : ''}
      {n.note && (n.state === 'failed' || n.state === 'skipped') ? `: ${n.note}` : ''}
      {n.tg && (
        <span className={cn('block', n.tg.state === 'confirmed' ? 'text-emerald-700' : n.tg.state === 'waiting' ? 'text-amber-700' : 'text-slate-600')}>
          {n.tg.state === 'waiting'
            ? 'TG: waiting for Confirm / Withdraw in the group'
            : `TG: ${n.tg.state === 'confirmed' ? 'Confirmed' : 'Withdrawn'} by ${[n.tg.by, n.tg.username ? `@${n.tg.username}` : ''].filter(Boolean).join(' ')}${
                n.tg.at ? ` · ${new Date(n.tg.at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''
              }${n.tg.state === 'withdrawn' && n.tg.reason ? ` · “${n.tg.reason}”` : ''}`}
        </span>
      )}
    </p>
  );
}
