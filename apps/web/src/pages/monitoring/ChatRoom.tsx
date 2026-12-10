import { confirmDialog } from '../../components/Feedback';
import { BotTag } from './ChatList';
import { AlertTriangle, ArrowUpRight, Bot, Check, ChevronDown, Copy, Headset, Info, Languages, Trash2, User, Workflow, X, AudioLines, ScanText, Paperclip, PlayCircle, FileText } from 'lucide-react';
import { Fragment, createContext, useContext, useEffect, useRef, useState } from 'react';
import { LANGUAGE_NAMES } from '@icx/shared';
import { api, errorMessage } from '../../lib/api';
import { Button } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/cn';
import { channelLabel, counts, deleteChats, dayLabel, duration, effectiveSeverity, SEVERITY_ORDER, severityColor, timeOnly, type ChatDetail, type Finding, type Message } from './shared';

export function ChatRoom({
  detail,
  selectedSeq,
  jump,
  onSelectSeq,
  onDeleted,
  onOpenQa,
}: {
  detail: ChatDetail;
  selectedSeq: number | null;
  /** From a finding: scroll to this message and flash it. */
  jump?: { seq: number; n: number } | null;
  onSelectSeq: (seq: number | null) => void;
  onDeleted: () => void;
  /** Narrow screens: open the QA panel. */
  /** Narrow screens: opens the QA panel (left out where the panel is always shown). */
  onOpenQa?: () => void;
}) {
  const { chat, messages, findings } = detail;
  const listRef = useRef<HTMLDivElement>(null);
  const { can } = useAuth();
  // Text read from pictures / voice messages ("Read text", "Transcribe"), kept per link.
  const [mediaTexts, setMediaTexts] = useState<Record<string, string>>(detail.mediaTexts ?? {});
  useEffect(() => setMediaTexts(detail.mediaTexts ?? {}), [detail.mediaTexts]);
  const media: MediaCtx = {
    texts: mediaTexts,
    canRead: can('chats.translate'),
    read: async (url, kind) => {
      const r = await api<{ text: string }>(`/chats/${chat.id}/media-text`, { json: { url, kind } });
      setMediaTexts((t) => ({ ...t, [url]: r.text }));
    },
  };
  const [tr, setTr] = useState<TranslationState>(emptyTranslation);
  // Chat details are folded away; the choice is remembered in this browser.
  const [showInfo, setShowInfoRaw] = useState(() => {
    try {
      return localStorage.getItem('chat-details') === 'open';
    } catch {
      return false;
    }
  });
  const setShowInfo = (f: (v: boolean) => boolean) =>
    setShowInfoRaw((v) => {
      const n = f(v);
      try {
        localStorage.setItem('chat-details', n ? 'open' : 'closed');
      } catch {
        /* storage not available */
      }
      return n;
    });
  useEffect(() => setTr(emptyTranslation), [chat.id]);
  /** Translate one message the automatic check skipped (e.g. a language it did not recognise). */
  async function translateOne(seq: number) {
    setTr((s) => ({ ...s, busy: true, warning: null }));
    try {
      const r = await api<{ translations: Record<string, string>; skipped: Record<string, string>; remaining: number; reason?: string; resetsAt?: string | null; detail?: string | null }>(
        `/chats/${chat.id}/translate`,
        { json: { target: tr.target, seq } },
      );
      setTr((s) => ({ ...s, translations: r.translations, skipped: r.skipped, remaining: r.remaining, warning: r.reason ? pauseText(r.reason, r.resetsAt, r.detail) : null }));
    } catch (e) {
      setTr((s) => ({ ...s, warning: errorMessage(e) }));
    } finally {
      setTr((s) => ({ ...s, busy: false }));
    }
  }
  const bySeq = new Map<number, Finding[]>();
  for (const f of findings) (bySeq.get(f.messageSeq) ?? bySeq.set(f.messageSeq, []).get(f.messageSeq)!).push(f);

  // Scroll to a message (centred) and flash it like Telegram does.
  function goTo(seq: number, flash: boolean) {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-seq="${seq}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    if (!flash) return;
    el.classList.remove('flash-msg');
    void el.offsetWidth; // restart the animation when the same message is chosen again
    window.setTimeout(() => el.classList.add('flash-msg'), 250);
  }
  // A ?seq= link (e.g. from a report) or a marker click: scroll there; a link that opens a chat also flashes.
  const shownChat = useRef<string | null>(null);
  useEffect(() => {
    const opened = shownChat.current !== chat.id;
    shownChat.current = chat.id;
    if (selectedSeq == null) return;
    goTo(selectedSeq, opened);
  }, [selectedSeq, chat.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // From a finding card.
  useEffect(() => {
    if (jump) goTo(jump.seq, true);
  }, [jump]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (selectedSeq == null && listRef.current) listRef.current.scrollTop = 0;
  }, [chat.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <MediaContext.Provider value={media}>
    <section className="flex min-w-0 flex-1 flex-col bg-slate-50" aria-label="Chat">
      <header className="border-b border-slate-200 bg-white px-5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {/* Title: the player. Who handled the chat is under Details (Agent). */}
          <h2 className={cn('text-base font-semibold', !chat.customerUsername && 'italic text-slate-500')} title="Player username">
            {chat.customerUsername ?? 'Anonymous'}
          </h2>
          <span className="flex items-center gap-2">
            {onOpenQa && <button
              type="button"
              onClick={onOpenQa}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 2xl:hidden"
            >
              QA result{findings.length ? ` (${findings.length})` : ''}
            </button>}
            {chat.icxLink && (
              <a
                href={chat.icxLink}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-brand-300 bg-brand-50 px-2 py-1 text-xs font-medium text-brand-700 hover:bg-brand-100"
                title="Open this chat in ICX Genie"
              >
                View chat <ArrowUpRight className="size-3.5" aria-hidden />
              </a>
            )}
            {can('integrations.manage') && (
              <button
                type="button"
                title="Delete this chat (testing phase)"
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:border-red-300 hover:bg-red-50 hover:text-red-700"
                onClick={async () => {
                  if (!(await confirmDialog({ title: 'Delete this chat?', message: 'This cannot be undone. A chat a person already reviewed is kept. It can be read from ICX again.', danger: true }))) return;
                  try {
                    const r = await deleteChats([chat.id]);
                    if (r.skippedReviewed) alert('Not deleted: a person already reviewed this chat, and review history is always kept.');
                    else onDeleted();
                  } catch (e) {
                    alert(errorMessage(e));
                  }
                }}
              >
                <Trash2 className="size-3.5" /> Delete
              </button>
            )}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setShowInfo((v) => !v)}
          aria-expanded={showInfo}
          className="mt-1 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"
        >
          {[chat.workspace, chat.brand].filter(Boolean).join(' · ')}
          {chat.workspace || chat.brand ? ' · ' : ''}
          {new Date(chat.startedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
          <span className="ml-1 inline-flex items-center gap-0.5 font-medium text-brand-700">
            {showInfo ? 'Hide details' : 'Details'} <ChevronDown className={cn('size-3.5 transition-transform', showInfo && 'rotate-180')} aria-hidden />
          </span>
        </button>
        {showInfo && (
        <dl className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-x-5 gap-y-1.5 text-xs">
          <InfoItem label="Agent">
            {chat.agent.name}
            {chat.agent.team ? ` · ${chat.agent.team}` : ''}
            {chat.agent.kind === 'bot' && <span className="ml-1.5 inline-block align-middle"><BotTag /></span>}
          </InfoItem>
          <InfoItem label="Workspace">{chat.workspace || '—'}</InfoItem>
          <InfoItem label="Brand">{chat.brand || '—'}</InfoItem>
          <InfoItem label="Channel">{channelLabel(chat.channel) || '—'}</InfoItem>
          <InfoItem label="Time">
            {new Date(chat.startedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} – {timeOnly(chat.endedAt)}
          </InfoItem>
          <InfoItem label="Duration">{duration(chat.startedAt, chat.endedAt)}</InfoItem>
          <InfoItem label="Messages">{chat.messageCount}</InfoItem>
          <InfoItem label="Language">{chat.language ? LANGUAGE_NAMES[chat.language] ?? chat.language : '—'}</InfoItem>
          <InfoItem label="Player username">{chat.customerUsername ?? '—'}</InfoItem>
          <InfoItem label="Customer">{chat.customerRef ? `#${chat.customerRef}` : '—'}</InfoItem>
          <InfoItem label="ICX chat ID">
            <CopyId id={chat.externalChatId} />
          </InfoItem>
        </dl>
        )}
        {can('chats.translate') && <TranslateBar chatId={chat.id} state={tr} setState={setTr} />}
      </header>

      <div ref={listRef} className="flex-1 space-y-2 overflow-y-auto px-5 py-4">
        {chat.archived && (
          <p className="flex items-center gap-2 rounded-md bg-white p-3 text-sm text-slate-600">
            <Info className="size-4" aria-hidden /> This chat was archived; its messages are no longer kept in the database.
          </p>
        )}
        {chat.rereading && (
          <p className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            <Info className="size-4" aria-hidden /> Some agent messages were not named by ICX and show as grey notes. This chat is being read again from ICX; open it again in about a minute.
          </p>
        )}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const newDay = !prev || new Date(prev.sentAt).toDateString() !== new Date(m.sentAt).toDateString();
          return (
            <Fragment key={m.seq}>
              {newDay && (
                <div className="sticky top-0 z-10 flex justify-center py-1">
                  <span className="rounded-full bg-slate-200/90 px-3 py-0.5 text-[11px] font-medium text-slate-600">{dayLabel(m.sentAt)}</span>
                </div>
              )}
              <Bubble
                m={m}
                translation={tr.show ? tr.translations[m.seq] : undefined}
                onTranslate={
                  can('chats.translate') && tr.loaded && tr.show && tr.translations[m.seq] === undefined && (tr.skipped[m.seq] === 'same_language' || tr.skipped[m.seq] === 'not_supported')
                    ? () => void translateOne(m.seq)
                    : undefined
                }
                findings={bySeq.get(m.seq) ?? []}
                selected={selectedSeq === m.seq}
                onSelect={() => onSelectSeq(selectedSeq === m.seq ? null : m.seq)}
              />
            </Fragment>
          );
        })}
      </div>
    </section>
    </MediaContext.Provider>
  );
}

/** Message text; "[image] https://…" is shown as a picture, "[voice] …" as a player, "[video] …" as a video, "[file] …" as a link. */
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|heic|bmp|svg)(\?|#|$)/i;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v|ogv|3gp)(\?|#|$)/i;
const AUDIO_EXT = /\.(mp3|ogg|oga|opus|wav|m4a|aac|amr)(\?|#|$)/i;
const PDF_EXT = /\.pdf(\?|#|$)/i;
type ViewKind = 'image' | 'video' | 'pdf' | 'file';

/** File name from a link ("statement.pdf"), for the file card and the viewer title. */
function fileName(url: string): string {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
    return last.length > 60 ? `${last.slice(0, 28)}…${last.slice(-28)}` : last || 'File';
  } catch {
    return 'File';
  }
}

function Content({ text }: { text: string }) {
  const parts = text.split(/(\[(?:image|file|voice|video|attachment)\](?: https:\/\/\S+)?)/g);
  return (
    <>
      {parts.map((p, i) => {
        const m = /^\[(image|file|voice|video|attachment)\](?: (https:\/\/\S+))?$/.exec(p);
        if (!m) return <Fragment key={i}>{p}</Fragment>;
        const [, kind, url] = m as unknown as [string, string, string | undefined];
        // ICX sent the message type but no link: say so instead of showing "[attachment]".
        if (!url)
          return (
            <span key={i} className="my-0.5 inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-500">
              <Paperclip className="size-3.5" aria-hidden /> {kind === 'image' ? 'Picture' : kind === 'video' ? 'Video' : kind === 'voice' ? 'Voice message' : 'File'} (ICX gave no link)
            </span>
          );
        if (kind === 'voice' || (kind !== 'video' && AUDIO_EXT.test(url)))
          return (
            <span key={i} className="my-1 block">
              <span className="mb-0.5 block text-[11px] text-slate-500">Voice message</span>
              <audio controls preload="none" src={url} className="h-9 max-w-full" />
              <MediaText url={url} kind="voice" />
            </span>
          );
        if (kind === 'image' || IMAGE_EXT.test(url)) return <MediaViewer key={i} src={url} kind="image" />;
        if (kind === 'video' || VIDEO_EXT.test(url)) return <MediaViewer key={i} src={url} kind="video" />;
        return <MediaViewer key={i} src={url} kind={PDF_EXT.test(url) ? 'pdf' : 'file'} />;
      })}
    </>
  );
}

interface MediaCtx {
  texts: Record<string, string>;
  canRead: boolean;
  read: (url: string, kind: 'image' | 'voice') => Promise<void>;
}
const MediaContext = createContext<MediaCtx>({ texts: {}, canRead: false, read: async () => undefined });

/** Under a picture / voice message: its text once read, or the "Read text" / "Transcribe" button (uses the AI allowance). */
function MediaText({ url, kind }: { url: string; kind: 'image' | 'voice' | null }) {
  const { texts, canRead, read } = useContext(MediaContext);
  const [error, setError] = useState<string | null>(null);
  const text = texts[url];
  if (text)
    return (
      <span className="mt-1.5 block rounded-lg border border-slate-200 bg-white/70 px-2.5 py-2 text-xs whitespace-pre-wrap text-slate-700">
        <span className="mb-0.5 block text-[10px] font-semibold text-slate-500">{kind === 'voice' ? 'Transcript' : 'Text in the picture'}</span>
        {text}
      </span>
    );
  if (!canRead || !kind) return null;
  return (
    <span className="mt-1 block">
      <Button
        className="h-7 px-2.5 text-xs"
        doneLabel="Read"
        title="Uses the daily AI allowance (counted in Free-tier Usage)"
        onClick={async () => {
          setError(null);
          try {
            await read(url, kind);
            return true;
          } catch (e) {
            setError(errorMessage(e));
            return false;
          }
        }}
      >
        {kind === 'voice' ? <AudioLines className="size-3.5" /> : <ScanText className="size-3.5" />} {kind === 'voice' ? 'Transcribe' : 'Read text'}
      </Button>
      {error && <span className="mt-1 block text-[11px] text-red-600">{error}</span>}
    </span>
  );
}

/**
 * A picture, video, PDF or other file in the chat. Clicking it opens a pop-up on this page (Esc, ✕ or a
 * click outside closes it); "Open original" is there in case the file cannot be shown inside the page.
 */
function MediaViewer({ src, kind }: { src: string; kind: ViewKind }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open]);
  const name = fileName(src);
  const label = kind === 'image' ? 'Picture' : kind === 'video' ? 'Video' : kind === 'pdf' ? 'PDF' : 'File';
  return (
    <>
      {kind === 'image' ? (
        <button type="button" onClick={() => setOpen(true)} className="my-1 block w-fit cursor-zoom-in" title="View the picture">
          <img src={src} alt="Uploaded picture" loading="lazy" referrerPolicy="no-referrer" className="max-h-48 max-w-full rounded-md border border-slate-200 bg-white object-contain" />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          title={`View the ${label.toLowerCase()}`}
          className="my-1 flex w-fit max-w-full items-center gap-2.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-left hover:border-brand-300 hover:bg-brand-50"
        >
          <span className={cn('grid size-9 shrink-0 place-items-center rounded-md', kind === 'video' ? 'bg-violet-50 text-violet-600' : kind === 'pdf' ? 'bg-red-50 text-red-600' : 'bg-slate-100 text-slate-600')}>
            {kind === 'video' ? <PlayCircle className="size-5" /> : <FileText className="size-5" />}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-slate-800">{name}</span>
            <span className="block text-[11px] text-slate-500">{label} · click to view</span>
          </span>
        </button>
      )}
      {open && (
        <div role="dialog" aria-modal="true" aria-label={label} className="fixed inset-0 z-[70] flex flex-col bg-slate-950/85 p-4" onMouseDown={() => setOpen(false)}>
          <div className="flex items-center justify-end gap-2" onMouseDown={(e) => e.stopPropagation()}>
            <span className="mr-auto truncate text-sm font-medium text-white/90">{name}</span>
            <a href={src} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white/10 px-3 text-sm font-medium text-white hover:bg-white/20">
              <ArrowUpRight className="size-4" /> Open original
            </a>
            <button type="button" onClick={() => setOpen(false)} className="grid size-9 place-items-center rounded-lg bg-white/10 text-white hover:bg-white/20" aria-label="Close">
              <X className="size-5" />
            </button>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center p-2">
            {kind === 'image' && (
              <img src={src} alt="Uploaded picture, large" referrerPolicy="no-referrer" className="max-h-full max-w-full rounded-lg bg-white object-contain shadow-2xl" onMouseDown={(e) => e.stopPropagation()} />
            )}
            {kind === 'video' && <video src={src} controls autoPlay className="max-h-full max-w-full rounded-lg bg-black shadow-2xl" onMouseDown={(e) => e.stopPropagation()} />}
            {(kind === 'pdf' || kind === 'file') && (
              <div className="flex h-full w-full max-w-5xl flex-col overflow-hidden rounded-lg bg-white shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
                <iframe src={src} title={name} className="min-h-0 w-full flex-1 border-0" referrerPolicy="no-referrer" />
                <p className="border-t border-slate-200 px-3 py-2 text-xs text-slate-500">If the file does not show here, use “Open original” (some files can only be downloaded).</p>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function InfoItem({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="truncate text-slate-700">{children}</dd>
    </div>
  );
}

function CopyId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-500 hover:text-slate-800"
      onClick={async () => {
        await navigator.clipboard.writeText(id);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
      title="Copy ICX chat ID"
    >
      {id.length > 24 ? `${id.slice(0, 8)}…${id.slice(-6)}` : id}
      {copied ? <Check className="size-3" aria-hidden /> : <Copy className="size-3" aria-hidden />}
      <span className="sr-only">{copied ? 'Copied' : 'Copy chat ID'}</span>
    </button>
  );
}

function Translated({ text }: { text: string }) {
  return (
    <div className="mt-1.5 border-t border-dashed border-slate-300 pt-1 text-[13px] italic text-slate-600">
      <span className="mr-1 not-italic text-[11px] font-medium text-slate-500">Auto translate:</span>
      {text}
    </div>
  );
}

function Bubble({
  m,
  translation,
  onTranslate,
  findings,
  selected,
  onSelect,
}: {
  m: Message;
  translation?: string;
  onTranslate?: () => void;
  findings: Finding[];
  selected: boolean;
  onSelect: () => void;
}) {
  const active = findings.filter(counts);
  const worst = active.map(effectiveSeverity).sort((a, b) => SEVERITY_ORDER.indexOf(a) - SEVERITY_ORDER.indexOf(b))[0];
  const marker = findings.length > 0 && (
    <button onClick={onSelect} className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 hover:underline">
      {worst && <span className="size-2 rounded-sm" style={{ background: severityColor(worst) }} aria-hidden />}
      {findings.length} finding{findings.length > 1 ? 's' : ''}
      {active.length < findings.length ? ` (${findings.length - active.length} rejected)` : ''}
    </button>
  );
  const ring = selected ? 'ring-2 ring-brand-500 ring-offset-2 ring-offset-slate-50' : '';
  const outline = worst ? { boxShadow: `inset 3px 0 0 ${severityColor(worst)}` } : undefined;

  // A system note that holds a real message (e.g. "Our customer support team is currently busy…") was sent
  // automatically by ICX: shown as a bot message, not as a notification.
  const autoText = m.sender === 'system' && m.content.trim().length > 15 && !m.content.trim().startsWith('[');
  if (m.sender === 'system' && !autoText) {
    return (
      <div data-seq={m.seq} className="flex flex-col items-center py-1">
        <span className={cn('max-w-[80%] rounded-md bg-slate-200/70 px-3 py-1 text-center text-xs text-slate-600', ring)}>
          {m.content}
          {translation && <Translated text={translation} />}
        </span>
        {marker}
      </div>
    );
  }
  // Customer on the left; everything sent by our side (agent, bot, workflow automation) on the right.
  const ours = m.sender !== 'customer';
  const style = {
    agent: { cls: 'bg-brand-50 text-slate-900', icon: Headset, tag: 'Agent' },
    bot: { cls: 'border border-dashed border-slate-300 bg-white text-slate-700', icon: Bot, tag: 'Bot' },
    workflow: { cls: 'border border-slate-300 bg-slate-100 text-slate-700', icon: Workflow, tag: 'Workflow' },
    customer: { cls: 'bg-white text-slate-900', icon: User, tag: 'Customer' },
  }[autoText ? 'bot' : (m.sender as 'agent' | 'bot' | 'workflow' | 'customer')];
  const Icon = style.icon;
  return (
    <div data-seq={m.seq} className={cn('flex flex-col', ours ? 'items-end' : 'items-start')}>
      <div
        onClick={findings.length ? onSelect : undefined}
        style={outline}
        className={cn(
          'max-w-[75%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm shadow-sm',
          ours ? 'rounded-br-md' : 'rounded-bl-md',
          style.cls,
          findings.length > 0 && 'cursor-pointer',
          ring,
        )}
      >
        <div className="mb-0.5 flex items-center gap-1 text-[11px] font-medium text-slate-500">
          <Icon className="size-3" aria-hidden />
          {autoText
            ? 'Bot message'
            : m.sender === 'agent' || m.sender === 'customer'
              ? m.senderName
              : `${style.tag}${m.senderName && m.senderName !== style.tag ? ` · ${m.senderName}` : ''}`}
          <span className="font-normal text-slate-400">#{m.seq}</span>
        </div>
        <Content text={m.content} />
        {translation && <Translated text={translation} />}
        <div className="mt-0.5 flex items-center justify-end gap-2 text-[10px] text-slate-400">
          {onTranslate && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onTranslate();
              }}
              className="inline-flex items-center gap-0.5 text-brand-700 hover:underline"
              title="Not translated automatically. Translate this message anyway."
            >
              <Languages className="size-3" aria-hidden /> Translate
            </button>
          )}
          {timeOnly(m.sentAt)}
        </div>
      </div>
      {marker}
    </div>
  );
}

// ------------------------------------------------------------------ translation

interface TranslationState {
  loaded: boolean;
  target: string;
  targets: string[];
  translations: Record<string, string>;
  skipped: Record<string, string>;
  remaining: number;
  busy: boolean;
  show: boolean;
  warning: string | null;
}
const emptyTranslation: TranslationState = { loaded: false, target: '', targets: [], translations: {}, skipped: {}, remaining: 0, busy: false, show: true, warning: null };

const fmtReset = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'the daily reset (08:00 Taipei)');
function pauseText(reason: string, resetsAt?: string | null, detail?: string | null) {
  if (reason === 'USER_LIMIT_REACHED') return `You have used your personal translation limit for today. It resets at ${fmtReset(resetsAt)}.`;
  if (reason === 'AI_BINDING_MISSING') return 'Translation is not available: Workers AI is not connected to this site.';
  if (reason === 'PROVIDER_ERROR') return `The translation service did not answer. Try again in a moment.${detail ? ` (Cloudflare: ${detail})` : ''}`;
  return `Today's free translation allowance is used up, so translation is paused until ${fmtReset(resetsAt)}. No paid service is used.`;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function TranslateBar({ chatId, state, setState }: { chatId: string; state: TranslationState; setState: (f: (s: TranslationState) => TranslationState) => void }) {
  // Cached translations are free: load them when the chat opens.
  useEffect(() => {
    let alive = true;
    api<{ target: string; targets: string[]; translations: Record<string, string>; skipped: Record<string, string>; remaining: number }>(`/chats/${chatId}/translation`).then(
      (r) => alive && setState((s) => ({ ...s, loaded: true, target: r.target, targets: r.targets, translations: r.translations, skipped: r.skipped, remaining: r.remaining })),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [chatId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function changeTarget(target: string) {
    setState((s) => ({ ...s, target, translations: {}, warning: null }));
    const r = await api<{ translations: Record<string, string>; skipped: Record<string, string>; remaining: number }>(`/chats/${chatId}/translation?target=${target}`);
    setState((s) => ({ ...s, translations: r.translations, skipped: r.skipped, remaining: r.remaining }));
  }

  async function run() {
    setState((s) => ({ ...s, busy: true, show: true, warning: null }));
    try {
      for (let i = 0; i < 25; i++) {
        const r = await api<{ status: string; translations: Record<string, string>; skipped: Record<string, string>; remaining: number; reason?: string; resetsAt?: string | null; detail?: string | null }>(
          `/chats/${chatId}/translate`,
          { json: { target: state.target } },
        );
        setState((s) => ({ ...s, translations: r.translations, skipped: r.skipped, remaining: r.remaining, warning: r.reason ? pauseText(r.reason, r.resetsAt, r.detail) : null }));
        if (r.status !== 'partial') break;
      }
    } catch (e) {
      setState((s) => ({ ...s, warning: errorMessage(e) }));
    } finally {
      setState((s) => ({ ...s, busy: false }));
    }
  }

  if (!state.loaded) return null;
  const count = Object.keys(state.translations).length;
  const unsupported = Object.values(state.skipped).filter((v) => v === 'not_supported').length;
  return (
    <div className="mt-2 space-y-1.5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Languages className="size-4 text-slate-500" aria-hidden />
        <select aria-label="Translate to" value={state.target} disabled={state.busy} onChange={(e) => void changeTarget(e.target.value)} className="h-7 rounded-md border border-slate-300 bg-white px-1.5 text-xs">
          {state.targets.map((t) => (
            <option key={t} value={t}>
              {cap(t)}
            </option>
          ))}
        </select>
        {state.remaining > 0 && (
          <button onClick={() => void run()} disabled={state.busy} className="rounded-md bg-brand-600 px-2.5 py-1 font-medium text-white hover:bg-brand-700 disabled:opacity-60">
            {state.busy ? `Translating… ${count} done` : count ? `Translate the rest (${state.remaining})` : `Translate (${state.remaining} message${state.remaining === 1 ? '' : 's'})`}
          </button>
        )}
        {count > 0 && (
          <label className="flex items-center gap-1 text-slate-600">
            <input type="checkbox" className="size-3.5 accent-brand-600" checked={state.show} onChange={(e) => setState((s) => ({ ...s, show: e.target.checked }))} />
            Show translations ({count})
          </label>
        )}
        {state.remaining === 0 && count === 0 && <span className="text-slate-500">Nothing to translate: the messages are already in {cap(state.target)}.</span>}
        {unsupported > 0 && <span className="text-slate-500">{unsupported} message(s) are in a language the translator does not support.</span>}
      </div>
      {state.warning && (
        <p role="alert" className="flex items-start gap-1.5 rounded-md bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {state.warning}
        </p>
      )}
    </div>
  );
}
