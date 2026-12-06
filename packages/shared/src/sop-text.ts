/**
 * SOP text model. The browser extracts the text of an uploaded SOP (PDF / Word / Excel / TXT) into
 * blocks; this module splits the blocks into sentences ("clauses") and marks the ones that look like
 * a rule ("candidates"). Nothing here writes rules: a person turns a candidate into a rule, and the
 * rule keeps the exact sentence as its source.
 */
import { normalizeText } from './rules';

export interface SopBlock {
  id: string;
  /** 1-based page (PDF) or sheet number (Excel); null for Word / TXT. */
  page: number | null;
  /** Nearest heading, or the sheet name. */
  section: string | null;
  kind: 'heading' | 'paragraph' | 'row';
  text: string;
}

export interface SopClause {
  id: string;
  blockId: string;
  page: number | null;
  section: string | null;
  text: string;
  /** Why this sentence looks like a rule (empty = not a candidate). */
  signals: string[];
}

export interface SopText {
  format: 'pdf' | 'docx' | 'xlsx' | 'txt';
  pageCount: number | null;
  blocks: SopBlock[];
}

export const SOP_TEXT_LIMITS = { maxBlocks: 20_000, maxChars: 2_000_000 } as const;

const SIGNAL_WORDS: [RegExp, string][] = [
  [/\bmust(?:\s+not)?\b/i, 'must'],
  [/\bshall(?:\s+not)?\b/i, 'shall'],
  [/\bshould(?:\s+not)?\b/i, 'should'],
  [/\b(?:never|always)\b/i, 'never / always'],
  [/\b(?:do not|don't|does not|cannot|can't|not allowed|not permitted)\b/i, 'not allowed'],
  [/\b(?:prohibited|forbidden|strictly|mandatory|required|compulsory)\b/i, 'required / prohibited'],
  [/\b(?:only|at least|at most|no more than|no later than|within)\b/i, 'limit'],
  [/\b(?:ensure|make sure|remember to)\b/i, 'ensure'],
  [/必须|务必|须|应当|应该|需要|一律/, '必须'],
  [/不得|禁止|严禁|不可|不能|不要|切勿|请勿/, '禁止'],
  [/只能|至少|最多|以内|之内|不超过/, '限制'],
  [/ज़रूरी|जरूरी|अनिवार्य|मना|नहीं करना|ضروری|لازمی|منع|মানা|অবশ্যই/, 'must (hi/ur/bn)'],
];
const DURATION = /\b\d+(?:\.\d+)?\s*(?:s|sec|secs|seconds?|mins?|minutes?|h|hrs?|hours?|days?|working days?|business days?)\b|\d+\s*(?:秒|分钟|分鐘|小时|小時|天|个工作日|工作日)/i;
const AMOUNT = /(?:₹|rs\.?|inr|pkr|usd|\$|元|rmb)\s*\d|\d[\d,]*(?:\.\d+)?\s*(?:₹|rs\.?|inr|pkr|usd|元)/i;

export function detectSignals(text: string): string[] {
  const out: string[] = [];
  for (const [re, label] of SIGNAL_WORDS) if (re.test(text) && !out.includes(label)) out.push(label);
  if (DURATION.test(text)) out.push('time limit');
  if (AMOUNT.test(text)) out.push('amount');
  return out;
}

/** Split blocks into sentences. Excel rows are kept whole (a row is usually one rule or one template). */
export function toClauses(text: SopText): SopClause[] {
  const out: SopClause[] = [];
  for (const b of text.blocks) {
    const parts =
      b.kind === 'row' || b.kind === 'heading'
        ? [b.text]
        : b.text
            .split(/(?<=[。！？!?；;])\s*|(?<=[.])\s+(?=[^a-z\s])|\n+/u)
            .map((s) => s.trim())
            .filter(Boolean);
    parts.forEach((p, i) => {
      if (p.replace(/\s/g, '').length < 6) return;
      out.push({ id: `${b.id}.${i + 1}`, blockId: b.id, page: b.page, section: b.section, text: p, signals: b.kind === 'heading' ? [] : detectSignals(p) });
    });
  }
  return out;
}

/** True when the excerpt is really in the document (spacing and case ignored). Used to refuse invented sources. */
export function excerptInText(excerpt: string, text: SopText): boolean {
  const e = normalizeText(excerpt);
  if (e.length < 6) return false;
  if (text.blocks.some((b) => normalizeText(b.text).includes(e))) return true;
  // A sentence may run across two blocks (e.g. a PDF line break).
  const all = normalizeText(text.blocks.map((b) => b.text).join(' '));
  return all.includes(e);
}

/** Sentence-level comparison of two versions, for carrying rules over to a new SOP version. */
export function excerptStillPresent(excerpt: string, newText: SopText): boolean {
  return excerptInText(excerpt, newText);
}
