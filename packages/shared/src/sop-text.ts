/**
 * SOP text model. The browser extracts the text of an uploaded SOP (PDF / Word / Excel / TXT) into
 * blocks; this module splits the blocks into sentences ("clauses") and marks the ones that look like
 * a rule ("candidates"). Nothing here writes rules: a person turns a candidate into a rule, and the
 * rule keeps the exact sentence as its source.
 */
import { normalizeText } from './rules';
import { MISTAKE_CATEGORIES, type MistakeCategory, type RuleType, type Severity } from './enums';
import { CATEGORY_LABELS } from './qa';

export interface SopBlock {
  id: string;
  /** 1-based page (PDF) or sheet number (Excel); null for Word / TXT. */
  page: number | null;
  /** Nearest heading, or the sheet name. */
  section: string | null;
  kind: 'heading' | 'paragraph' | 'row';
  text: string;
  /** Rule settings written next to the sentence (Excel SOP template columns). */
  hint?: RuleHint;
}

/** Optional columns of the Excel SOP template; all values are as typed in the file. */
export interface RuleHint {
  title?: string;
  check?: string;
  words1?: string;
  words2?: string;
  setting?: string;
  severity?: string;
  category?: string;
  reply?: string;
  /** "Not a mistake when" column: the rule's written exceptions. */
  except?: string;
}
export const RULE_HINT_KEYS = ['title', 'check', 'words1', 'words2', 'setting', 'severity', 'category', 'reply', 'except'] as const;

export interface SopClause {
  id: string;
  blockId: string;
  page: number | null;
  section: string | null;
  text: string;
  /** Why this sentence looks like a rule (empty = not a candidate). */
  signals: string[];
  hint?: RuleHint;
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
      const signals = b.kind === 'heading' ? [] : detectSignals(p);
      if (b.hint?.check && !signals.length) signals.push('rule settings');
      out.push({ id: `${b.id}.${i + 1}`, blockId: b.id, page: b.page, section: b.section, text: p, signals, ...(b.hint ? { hint: b.hint } : {}) });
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

// ------------------------------------------------------------------ rule settings from the template

export interface RuleFromHint {
  title?: string;
  severity?: Severity;
  category?: MistakeCategory;
  ruleType?: RuleType;
  definition?: Record<string, unknown>;
  recommendedReply?: string;
}

const list = (s?: string) => (s ?? '').split(/[;\n]/).map((x) => x.trim()).filter(Boolean);
function seconds(s?: string): number | undefined {
  const m = /(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hours?)?/i.exec(s ?? '');
  if (!m) return undefined;
  const n = Number(m[1]);
  const u = (m[2] ?? 's').toLowerCase();
  return Math.round(u.startsWith('h') ? n * 3600 : u.startsWith('m') ? n * 60 : n);
}

/** Turns the template columns into rule settings (anything unclear is left for the person to set). */
export function ruleFromHint(h: RuleHint): RuleFromHint {
  const out: RuleFromHint = {};
  if (h.title?.trim()) out.title = h.title.trim().slice(0, 200);
  if (h.reply?.trim()) out.recommendedReply = h.reply.trim().slice(0, 2000);
  const sev = (h.severity ?? '').toLowerCase();
  out.severity = sev.includes('critical') ? 'critical' : sev.includes('major') ? 'major' : sev.includes('minor') ? 'minor' : /opportun|ofi|improve/.test(sev) ? 'opportunity_for_improvement' : undefined;
  const cat = (h.category ?? '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
  if (cat) out.category = MISTAKE_CATEGORIES.find((c) => c.replace(/_/g, ' ') === cat || (CATEGORY_LABELS[c] ?? '').toLowerCase().replace(/[^a-z]+/g, ' ').trim() === cat);
  const check = (h.check ?? '').toLowerCase();
  const w1 = list(h.words1);
  const w2 = list(h.words2);
  if (/must not say|never say|forbidden/.test(check)) {
    out.ruleType = 'forbidden_phrase';
    out.definition = { phrases: w1, scope: /workflow/.test(check) ? 'after_workflow' : 'any', ignoreNegated: !/any mention|strict|even negated/.test(check) };
  } else if (/must say|required/.test(check)) {
    out.ruleType = 'required_phrase';
    out.definition = {
      phrases: w1,
      scope: /not reply|no reply|silent/.test(check) ? 'if_customer_silent' : /first/.test(check) ? 'first' : /last/.test(check) ? 'last' : 'any',
      // Setting "workflow counts": the workflow's / bot's own message (e.g. its welcome) meets the rule too.
      autoCounts: /workflow|bot counts|auto/i.test(h.setting ?? ''),
    };
  } else if (/trigger/.test(check)) {
    out.ruleType = 'trigger_response';
    // Setting: "3" (agent replies to look at), optionally "; skip if details given".
    out.definition = { triggers: w1, responses: w2, withinAgentMessages: Number.parseInt(h.setting ?? '', 10) || 3, skipIfDetailsGiven: /skip|details given/i.test(h.setting ?? '') };
  } else if (/response time|reply time/.test(check)) {
    out.ruleType = 'response_time';
    out.definition = { measure: /first/.test(check) ? 'first_response' : 'every_response', maxSeconds: seconds(h.setting) ?? 120 };
  } else if (/steps|in order|sequence/.test(check)) {
    out.ruleType = 'sequence';
    // Two steps in Words 1 / Words 2, or more steps in Words 1 separated by ">".
    const parts = (h.words1 ?? '').includes('>') ? (h.words1 ?? '').split('>').map((x) => list(x)) : [w1, w2];
    out.definition = {
      steps: parts.filter((x) => x.length).map((phrases, i) => ({ label: `Step ${i + 1}`, phrases })),
      // Setting "last alone ok": the last step on its own (e.g. the close-chat message) is not out of order.
      lastAloneOk: /last alone|close alone|lone last/i.test(h.setting ?? ''),
    };
  } else if (/correct value|fact/.test(check)) {
    out.ruleType = 'fact_value';
    out.definition = { topics: w1, correctValues: w2, wrongValues: [] };
  } else if (/template/.test(check)) {
    out.ruleType = 'template_similarity';
    out.definition = { triggers: w1, template: (h.words2 ?? '').trim(), minSimilarity: (Number(String(h.setting ?? '').replace('%', '')) || 60) / 100 };
  } else if (/early close|premature|closed too (fast|early)|close too (fast|early)/.test(check)) {
    out.ruleType = 'message_hygiene';
    const words = [...w1, ...w2];
    out.definition = { checks: ['early_close'], minCloseMinutes: Number(String(h.setting ?? '').replace(/[^\d.]/g, '')) || 2, maxLength: 1000, ...(words.length ? { closeAskPhrases: words } : {}) };
  } else if (/wrong brand|brand/.test(check)) {
    out.ruleType = 'message_hygiene';
    out.definition = { checks: ['wrong_brand'], maxLength: 1000 };
  } else if (/spam|duplicate|repeat/.test(check)) {
    out.ruleType = 'message_hygiene';
    out.definition = { checks: ['duplicate'], duplicateTimes: Number(h.setting) || 3, maxLength: 1000 };
  } else if (/language/.test(check)) {
    out.ruleType = 'message_hygiene';
    out.definition = { checks: ['same_language'], maxLength: 1000 };
  } else if (/hygiene|capital/.test(check)) {
    out.ruleType = 'message_hygiene';
    out.definition = { checks: ['all_caps', 'empty'], maxLength: 1000 };
  }
  if (out.definition && h.except?.trim()) out.definition.notMistakeWhen = h.except.trim().slice(0, 1500);
  return out;
}
