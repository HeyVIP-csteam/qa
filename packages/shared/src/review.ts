/**
 * AI second opinion on the rule engine's findings. The rule engine only matches words, so it can be
 * wrong when the agent said the right thing in another language, or when the situation makes the
 * rule not apply. The AI reads the whole chat and each finding's SOP rule (with its written
 * exceptions) and says "mistake" or "not a mistake" with a reason. A person still makes the final
 * decision (Confirm / Reject); the AI never changes the QA result by itself.
 *
 * This file only builds the prompt and reads the answer (no calls): the call itself lives in
 * apps/api/src/usage/, behind the usage guard.
 */
import type { ChatMessage } from './enums';

/** Llama 3.3 70B (fast): reads Roman Urdu / Hindi, Urdu, Telugu … well enough to judge meaning. */
export const REVIEW_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
/** Cloudflare price list: $0.29 / M input tokens, $2.25 / M output tokens = 26,668 / 204,805 Neurons per M. */
export const REVIEW_IN_NEURONS_PER_TOKEN = 26_668 / 1_000_000;
export const REVIEW_OUT_NEURONS_PER_TOKEN = 204_805 / 1_000_000;
export const REVIEW_MAX_OUTPUT_TOKENS = 700;
/** Characters of chat given to the AI at most (the model reads ~24k tokens). */
const TRANSCRIPT_BUDGET = 22_000;
const MESSAGE_MAX = 800;

/** Conservative estimate for one review (non-Latin scripts use more tokens per character). */
export function estimateReviewNeurons(promptChars: number): number {
  const tokensIn = Math.ceil(promptChars / 2.5);
  return Math.ceil((tokensIn * REVIEW_IN_NEURONS_PER_TOKEN + REVIEW_MAX_OUTPUT_TOKENS * REVIEW_OUT_NEURONS_PER_TOKEN) * 1.15);
}

export interface ReviewRule {
  ruleCode: string;
  title: string;
  /** The SOP sentence the rule was made from. */
  sopText?: string | null;
  recommendedReply?: string | null;
  notMistakeWhen?: string | null;
}

export interface ReviewFinding {
  id: string;
  messageSeq: number;
  ruleCode: string;
  severity: string;
  reason: string;
}

export interface ReviewVerdict {
  findingId: string;
  verdict: 'mistake' | 'not_mistake';
  reason: string;
}

const SENDER: Record<string, string> = { agent: 'Agent', customer: 'Player', workflow: 'Workflow (automatic)', bot: 'Bot (automatic)', system: 'System' };

/** One chat message as the AI reads it: pictures / voice messages carry their read text when there is one. */
function line(m: ChatMessage, mediaTexts: Record<string, string>): string {
  const content = m.content.replace(/\[(image|voice|video|file|attachment)\](?:\s+(https?:\/\/\S+))?/gi, (_all, kind: string, url?: string) => {
    const read = url ? mediaTexts[url] : undefined;
    const label = kind.toLowerCase() === 'image' ? 'picture' : kind.toLowerCase() === 'voice' ? 'voice message' : kind.toLowerCase();
    return read ? `[${label}; its content: ${read.replace(/\s+/g, ' ').slice(0, 600)}]` : `[${label}]`;
  });
  const text = content.length > MESSAGE_MAX ? `${content.slice(0, MESSAGE_MAX)}…` : content;
  const t = Date.parse(m.sentAt);
  const time = Number.isFinite(t) ? new Date(t + 8 * 3_600_000).toISOString().slice(11, 16) : ''; // GMT+8
  const who = SENDER[m.sender] ?? m.sender;
  return `#${m.seq} ${who}${m.sender === 'agent' && m.senderName ? ` (${m.senderName})` : ''} ${time}: ${text}`;
}

/** The whole chat; when very long, the middle is shortened but messages near each finding are always kept. */
export function transcriptFor(messages: readonly ChatMessage[], keepSeqs: readonly number[], mediaTexts: Record<string, string> = {}): string {
  const lines = messages.map((m) => line(m, mediaTexts));
  const total = lines.reduce((n, l) => n + l.length + 1, 0);
  if (total <= TRANSCRIPT_BUDGET) return lines.join('\n');
  const keep = new Set<number>();
  messages.forEach((m, i) => {
    if (i < 8 || i >= messages.length - 12) keep.add(i);
    if (keepSeqs.some((s) => Math.abs(s - m.seq) <= 5)) keep.add(i);
  });
  const out: string[] = [];
  let skipped = 0;
  let used = 0;
  lines.forEach((l, i) => {
    if (keep.has(i) && used + l.length < TRANSCRIPT_BUDGET) {
      if (skipped) out.push(`(… ${skipped} message${skipped > 1 ? 's' : ''} left out …)`);
      skipped = 0;
      out.push(l);
      used += l.length + 1;
    } else skipped++;
  });
  if (skipped) out.push(`(… ${skipped} message${skipped > 1 ? 's' : ''} left out …)`);
  return out.join('\n');
}

const GUIDE = `You are a senior QA reviewer for an online gaming customer-service team (players chat with agents about deposits, withdrawals, bonuses and accounts).
An automatic word-matching checker flagged possible agent mistakes. It is often wrong, because it only looks for exact words.
Read EVERY message of the chat carefully before you decide. Messages can be in English, Hindi, Urdu, Roman Urdu / Hindi (Urdu or Hindi written in English letters), Telugu, Bengali and others: understand the meaning.

How to judge:
- Judge only the AGENT. Workflow, Bot and System messages are automatic, not the agent's.
- The same meaning in any language counts as said (e.g. "Kya ap abi bi connected hen?" = "Are you still connected?").
- If the player already gave the information (form, username, UTR / TID, screenshot, picture), the agent does not need to ask for it again.
- Asking for any of the player's details (username, ID, deposit slip / screenshot, UTR / TID / transaction ID) counts as asking for details.
- If the player stopped replying, the agent may ask whether the player is still there and then close the chat: that is correct, not a mistake.
- A rule only applies when its situation really happened in this chat.
- Follow the rule's "Not a mistake when" notes exactly.
- If you are not sure, say "mistake" and explain what a person should check.

Answer ONLY with JSON in this form, one entry per finding, in the same order:
{"reviews":[{"n":1,"verdict":"mistake","reason":"…"},{"n":2,"verdict":"not_mistake","reason":"…"}]}
"verdict" is "mistake" or "not_mistake". "reason" is one or two short sentences in simple English that name the message numbers (e.g. "#10 asks if the player is still connected; the player never replied, so closing at #11 is correct.").`;

export function buildReviewPrompt(input: {
  messages: readonly ChatMessage[];
  findings: readonly ReviewFinding[];
  rules: readonly ReviewRule[];
  mediaTexts?: Record<string, string>;
}): { system: string; user: string } {
  const rules = new Map(input.rules.map((r) => [r.ruleCode, r]));
  const findings = input.findings
    .map((f, i) => {
      const r = rules.get(f.ruleCode);
      return [
        `Finding ${i + 1} (message #${f.messageSeq}, ${f.severity})`,
        `Rule ${f.ruleCode}: ${r?.title ?? f.ruleCode}`,
        r?.sopText ? `SOP says: ${r.sopText}` : null,
        r?.recommendedReply ? `Recommended reply: ${r.recommendedReply}` : null,
        r?.notMistakeWhen ? `Not a mistake when: ${r.notMistakeWhen}` : null,
        `Checker's reason: ${f.reason}`,
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');
  const chat = transcriptFor(input.messages, input.findings.map((f) => f.messageSeq), input.mediaTexts ?? {});
  return { system: GUIDE, user: `FINDINGS\n${findings}\n\nCHAT\n${chat}\n\nNow answer with the JSON for all ${input.findings.length} finding(s).` };
}

/** Read the AI's answer. Findings it did not answer clearly get no verdict (a person decides). */
export function parseReviewOutput(text: string, findings: readonly Pick<ReviewFinding, 'id'>[]): ReviewVerdict[] {
  const out: ReviewVerdict[] = [];
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  let list: { n?: unknown; verdict?: unknown; reason?: unknown }[] = [];
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as { reviews?: unknown };
      if (Array.isArray(parsed.reviews)) list = parsed.reviews as typeof list;
    } catch {
      // Fall back to reading entries one by one below.
    }
  }
  if (list.length === 0) {
    for (const m of text.matchAll(/\{[^{}]*"verdict"[^{}]*\}/g)) {
      try {
        list.push(JSON.parse(m[0]) as (typeof list)[number]);
      } catch {
        /* skip */
      }
    }
  }
  list.forEach((e, i) => {
    const n = typeof e.n === 'number' ? e.n : Number(e.n) || i + 1;
    const f = findings[n - 1];
    const v = String(e.verdict ?? '').toLowerCase().replace(/[\s-]/g, '_');
    if (!f || (v !== 'mistake' && v !== 'not_mistake')) return;
    if (out.some((o) => o.findingId === f.id)) return;
    out.push({ findingId: f.id, verdict: v, reason: String(e.reason ?? '').trim().slice(0, 600) || (v === 'mistake' ? 'Looks like a real mistake.' : 'Not a mistake.') });
  });
  return out;
}
