import { AlertTriangle, CheckCircle2, Clock, UserCheck, XCircle } from 'lucide-react';
import { CATEGORY_LABELS, SEVERITY_LABELS, type Severity } from '@icx/shared';
import { SEVERITY_COLORS } from '../../lib/charts';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';

const CHANNEL_LABELS: Record<string, string> = { chat: 'Live chat', livechat: 'Live chat', web: 'Website', whatsapp: 'WhatsApp', telegram: 'Telegram', messenger: 'Messenger', facebook: 'Facebook', instagram: 'Instagram', line: 'LINE', email: 'Email', viber: 'Viber' };
/** Readable channel name for an ICX source value; unknown codes are shown in capitals as ICX sends them. */
export function channelLabel(v: string | null | undefined): string {
  if (!v) return '';
  return CHANNEL_LABELS[v.toLowerCase()] ?? v.toUpperCase();
}

export type QaStatus = 'pending' | 'pass' | 'fail' | 'review';

export interface ChatListItem {
  id: string;
  externalChatId: string;
  source: string;
  workspace: string | null;
  brand: string | null;
  channel: string | null;
  startedAt: string;
  endedAt: string;
  language: string | null;
  messageCount: number;
  qaStatus: QaStatus;
  qaScore: number | null;
  findingCount: number;
  criticalCount: number;
  majorCount: number;
  minorCount: number;
  ofiCount: number;
  humanStatus: Exclude<QaStatus, 'pending'> | null;
  reviewedAt: string | null;
  /** Findings a reviewer confirmed. */
  confirmedCount?: number;
  /** Findings a reviewer rejected, and the reasons given. */
  rejectedCount?: number;
  rejectReasons?: string | null;
  sampled: boolean;
  agentId: string;
  agentName: string;
  agentCode: string;
  agentKind?: 'agent' | 'bot';
  customerUsername: string | null;
  preview: string | null;
}

export interface Message {
  seq: number;
  sender: 'customer' | 'agent' | 'bot' | 'workflow' | 'system';
  senderName: string;
  content: string;
  sentAt: string;
}

export interface ReviewEntry {
  id: string;
  decision: 'confirmed' | 'rejected' | 'severity_changed' | 'commented' | 'overridden' | 'reviewed';
  newSeverity: Severity | null;
  newStatus: QaStatus | null;
  comment: string | null;
  overrideReason: string | null;
  reviewer: string;
  at: string;
}

export interface Finding {
  id: string;
  messageSeq: number;
  ruleCode: string;
  sopDefined: boolean;
  category: string;
  severity: Severity;
  findingType: 'confirmed' | 'potential' | 'needs_review';
  confidence: number;
  matchedText: string | null;
  reason: string;
  recommendedReply: string | null;
  /** The rule's written exceptions (SOP Library). */
  notMistakeWhen?: string | null;
  /** AI second opinion; a person still decides. */
  aiReview?: { verdict: 'mistake' | 'not_mistake'; reason: string } | null;
  evidence?: { ruleTitle?: string };
  ruleSetVersion: number;
  createdAt: string;
  human: { decision: 'confirmed' | 'rejected' | null; severity: Severity | null };
  reviews: ReviewEntry[];
  /** Screenshot link added by the reviewer (sent with the notification). */
  screenshotUrl?: string | null;
  /** Added by a reviewer (a mistake no SOP rule finds). */
  manual?: { subject: string; by: string | null } | null;
  /** Telegram / Google Sheet notification of this finding. */
  notify?: {
    state: string;
    note: string | null;
    telegram: boolean;
    sheet: boolean;
    /** Second check in the Telegram group (Confirm / Withdraw buttons). */
    tg?: { state: 'waiting' | 'confirmed' | 'withdrawn'; by: string | null; username: string | null; at: string | null; reason: string | null } | null;
  } | null;
}

export interface ChatDetail {
  chat: {
    id: string;
    externalChatId: string;
    source: string;
    workspace: string | null;
    brand: string | null;
    channel: string | null;
    customerRef: string | null;
    customerUsername: string | null;
    startedAt: string;
    endedAt: string;
    language: string | null;
    messageCount: number;
    archived: boolean;
    rereading?: boolean;
    agent: { id: string; name: string; code: string; team: string | null; kind?: 'agent' | 'bot' };
    icxLink?: string | null;
  };
  messages: Message[];
  /** Text read from pictures / voice messages, by link. */
  mediaTexts?: Record<string, string>;
  ai: { status: QaStatus; score: number | null; findingCount: number; criticalCount: number; ruleSetVersion: number | null; evaluatedAt: string | null; sampled: boolean; aiReviewedAt?: string | null };
  human: { status: Exclude<QaStatus, 'pending'> | null; reviewedAt: string | null; reviewedBy: string | null };
  findings: Finding[];
  chatReviews: ReviewEntry[];
  can: { review: boolean; override: boolean; recheck: boolean; aiReview?: boolean };
  reviewedFindings: boolean;
  /** Choices for "Add mistake" (the Sheet's Subject list). */
  mistakeSubjects?: string[];
}

export const SEVERITY_ORDER: Severity[] = ['critical', 'major', 'minor', 'opportunity_for_improvement'];
export const severityColor = (s: Severity) => SEVERITY_COLORS[s === 'opportunity_for_improvement' ? 'ofi' : s];
export const categoryLabel = (c: string) => CATEGORY_LABELS[c] ?? c.replace(/_/g, ' ');

/** Severity after human review: the human value if changed; rejected findings no longer count. */
export const effectiveSeverity = (f: Finding): Severity => f.human.severity ?? f.severity;
export const counts = (f: Finding) => f.human.decision !== 'rejected';

export function SeverityTag({ severity, struck }: { severity: Severity; struck?: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-slate-800', struck && 'text-slate-400 line-through')}>
      <span className="size-2.5 rounded-sm" style={{ background: severityColor(severity) }} aria-hidden />
      {SEVERITY_LABELS[severity]}
    </span>
  );
}

const STATUS_META: Record<QaStatus, { label: string; icon: typeof CheckCircle2; cls: string }> = {
  pass: { label: 'Pass', icon: CheckCircle2, cls: 'bg-emerald-50 text-emerald-700' },
  fail: { label: 'Fail', icon: XCircle, cls: 'bg-red-50 text-red-700' },
  review: { label: 'Review', icon: AlertTriangle, cls: 'bg-amber-50 text-amber-800' },
  pending: { label: 'Not checked', icon: Clock, cls: 'bg-slate-100 text-slate-600' },
};

/** Status always shows an icon and a label, never colour alone. */
export function StatusBadge({ status, human, size = 'md' }: { status: QaStatus; human?: boolean; size?: 'sm' | 'md' }) {
  const m = STATUS_META[status];
  const Icon = human ? UserCheck : m.icon;
  return (
    <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-full font-medium', m.cls, size === 'sm' ? 'px-1.5 py-0.5 text-[11px]' : 'px-2 py-0.5 text-xs')}>
      <Icon className={size === 'sm' ? 'size-3' : 'size-3.5'} aria-hidden />
      {human ? `Human: ${m.label}` : m.label}
    </span>
  );
}

export function timeOnly(iso: string) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
export function shortDate(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return timeOnly(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
export function dayLabel(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
}
export function duration(a: string, b: string) {
  const m = Math.round((Date.parse(b) - Date.parse(a)) / 60_000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Delete chats (testing phase); chats a person already reviewed are kept by the server. */
export async function deleteChats(ids: string[]): Promise<{ deleted: number; skippedReviewed: number }> {
  return api<{ deleted: number; skippedReviewed: number }>('/chats/delete', { json: { ids } });
}
