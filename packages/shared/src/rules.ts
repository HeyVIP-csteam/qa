/**
 * SOP rules: the 8 rule types, their definitions (validated with zod) and the checker that runs one
 * rule against one chat. Pure functions, no I/O: the same code runs in the browser (rule test on
 * recent chats) and in the rule engine (milestone 8), so a test result equals the real result.
 *
 * Matching is literal and explainable: every hit says which message and which words. Phrases may be
 * in any language; text is normalised (NFKC, lower case, spacing) before matching.
 */
import { z } from 'zod';
import { detectLanguage, romanizedLanguage } from './canonical';
import { customerGaveDetails } from './qa';
import type { ChatMessage, FindingType, RuleType, Severity } from './enums';

const phrase = z.string().trim().min(1).max(200);
const phrases = z.array(phrase).min(1).max(50);
/**
 * Written exceptions: when this is NOT a mistake (e.g. "the player already gave the deposit form").
 * Shown in the SOP and to reviewers, and given to the AI review so it judges by the same words.
 */
const note = { notMistakeWhen: z.string().trim().max(1500).optional() };

export const RULE_DEFINITION_SCHEMAS = {
  required_phrase: z.object({
    ...note,
    phrases,
    /**
     * Which agent messages must contain one of the phrases. if_customer_silent: only when the customer
     * sent nothing after the agent's first reply (welcome); the agent must then say it before the chat ends
     * (e.g. "Are we still connected?").
     */
    scope: z.enum(['any', 'first', 'last', 'if_customer_silent']).default('any'),
    /** Also met when a workflow or bot message already said it (e.g. the workflow's welcome message). */
    autoCounts: z.boolean().default(false),
  }),
  forbidden_phrase: z.object({
    ...note,
    phrases,
    /**
     * any: every agent reply. after_workflow: only the agent's first 2 replies, and only when an ICX
     * workflow ran before the agent joined (e.g. "how can I help?" after the customer already chose Deposit).
     */
    scope: z.enum(['any', 'after_workflow']).default('any'),
    /**
     * Read the meaning: words said in a negative sentence ("it is not possible to process it immediately")
     * are not a promise, so they are not a finding. Turn off for words that must never appear at all
     * (other platforms, rude words).
     */
    ignoreNegated: z.boolean().default(true),
  }),
  trigger_response: z.object({
    ...note,
    /** Words in a customer message that start the rule. */
    triggers: phrases,
    /** One of these must appear in the agent's next replies. */
    responses: phrases,
    withinAgentMessages: z.number().int().min(1).max(10).default(3),
    /** Skip when the customer already gave their details (username / ID / screenshot): no need to ask. */
    skipIfDetailsGiven: z.boolean().default(false),
  }),
  sequence: z.object({
    ...note,
    steps: z.array(z.object({ label: z.string().trim().min(1).max(100), phrases })).min(2).max(8),
    /**
     * The last step alone (no earlier step in the chat) is not out of order: e.g. the standard close-chat
     * message ("as you have received the previous two warnings, I will close the chatroom …") sent to a player
     * who stopped replying, with no warnings at all.
     */
    lastAloneOk: z.boolean().default(false),
  }),
  fact_value: z.object({
    ...note,
    /** The agent is talking about this topic … */
    topics: phrases,
    /** … then the value must be one of these … */
    correctValues: phrases,
    /** … and must never be one of these. */
    wrongValues: z.array(phrase).max(50).default([]),
  }),
  response_time: z.object({
    ...note,
    /**
     * first_response: the agent's first reply, timed from the hand-over (the last workflow / bot /
     * system message before the agent joined) or from the customer's first message, whichever is later.
     * every_response: every later agent reply, timed from the customer's message it answers.
     */
    measure: z.enum(['first_response', 'every_response']),
    maxSeconds: z.number().int().min(10).max(24 * 3600),
  }),
  template_similarity: z.object({
    ...note,
    /** Agent messages containing one of these are compared with the template. */
    triggers: phrases,
    template: z.string().trim().min(5).max(2000),
    minSimilarity: z.number().min(0.2).max(1).default(0.6),
  }),
  message_hygiene: z.object({
    ...note,
    checks: z.array(z.enum(['all_caps', 'empty', 'duplicate', 'too_long', 'same_language', 'early_close', 'wrong_brand'])).min(1),
    maxLength: z.number().int().min(50).max(5000).default(1000),
    /** "duplicate": the same agent message sent this many times in one chat is spam. */
    duplicateTimes: z.number().int().min(2).max(10).default(3),
    /** "early_close": closing questions ("anything else?", "are you still connected?") that need a reply or a wait. */
    closeAskPhrases: z.array(z.string().min(1).max(200)).max(200).default([]),
    /** "early_close": the chat may close this many minutes after the question when the player does not reply. */
    minCloseMinutes: z.number().min(0.5).max(30).default(2),
    /** "wrong_brand": each brand with its names and its link code (e.g. Crickex: crickex, link code cx). */
    brands: z
      .array(z.object({ name: z.string().min(1).max(60), aliases: z.array(z.string().min(2).max(60)).max(30), code: z.string().max(10).default('') }))
      .max(40)
      .default([]),
  }),
} as const satisfies Record<RuleType, z.ZodType>;

export type RuleDefinition<T extends RuleType = RuleType> = z.infer<(typeof RULE_DEFINITION_SCHEMAS)[T]>;

export function parseRuleDefinition(type: RuleType, def: unknown): { ok: true; value: RuleDefinition } | { ok: false; error: string } {
  const r = RULE_DEFINITION_SCHEMAS[type].safeParse(def);
  if (r.success) return { ok: true, value: r.data as RuleDefinition };
  const i = r.error.issues[0]!;
  return { ok: false, error: `${i.path.join('.') || 'definition'}: ${i.message}` };
}

export const RULE_TYPE_LABELS: Record<RuleType, { label: string; help: string }> = {
  required_phrase: { label: 'Must say', help: 'An agent reply must contain one of the phrases.' },
  forbidden_phrase: { label: 'Must not say', help: 'Any agent reply containing one of the phrases is a finding.' },
  trigger_response: { label: 'Trigger → response', help: 'When the customer mentions X, the agent must answer with Y.' },
  sequence: { label: 'Steps in order', help: 'Steps must happen in the given order.' },
  fact_value: { label: 'Correct value', help: 'When the agent talks about a topic, the value (time, amount …) must match the SOP.' },
  response_time: { label: 'Response time', help: 'The agent must reply within a time limit. The first reply is timed from the hand-over after the workflow / bot.' },
  template_similarity: { label: 'Close to template', help: 'Certain replies must stay close to the standard wording.' },
  message_hygiene: { label: 'Message hygiene', help: 'All capitals, empty, spam (same message repeated), very long messages, or replying in another language than the customer.' },
};

/** The rule as the checker needs it (also the shape stored in a rule-set snapshot). */
export interface ExecutableRule {
  id: string;
  ruleCode: string;
  title: string;
  sopDefined: boolean;
  category: string;
  severity: Severity;
  ruleType: RuleType;
  definition: RuleDefinition;
  recommendedReply: string | null;
  /** Checked only in these ICX currencies (INR, PKR …); missing = every currency. */
  currencies?: string[];
}

export interface RuleHit {
  messageSeq: number;
  matchedText: string | null;
  reason: string;
  findingType: FindingType;
  confidence: number;
}

// ------------------------------------------------------------------ text matching

const normCache = new Map<string, string>();
export function normalizeText(s: string): string {
  const hit = normCache.get(s);
  if (hit !== undefined) return hit;
  const out = normalizeUncached(s);
  if (normCache.size > 5000) normCache.clear();
  normCache.set(s, out);
  return out;
}
function normalizeUncached(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[​-‍﻿]/g, '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

const LATIN_EDGE = /[a-z0-9]/;
/** Phrase found in text? Latin phrases match whole words only ("refund" does not match "refunded"); other scripts match anywhere. */
export function findPhrase(text: string, phraseRaw: string): string | null {
  const t = normalizeText(text);
  const p = normalizeText(phraseRaw);
  if (!p) return null;
  let from = 0;
  while (true) {
    const i = t.indexOf(p, from);
    if (i < 0) return null;
    const before = t[i - 1] ?? ' ';
    const after = t[i + p.length] ?? ' ';
    const okBefore = !LATIN_EDGE.test(p[0]!) || !LATIN_EDGE.test(before);
    const okAfter = !LATIN_EDGE.test(p[p.length - 1]!) || !LATIN_EDGE.test(after);
    if (okBefore && okAfter) return phraseRaw.trim();
    from = i + 1;
  }
}
const findAny = (text: string, list: readonly string[]) => {
  for (const p of list) {
    const f = findPhrase(text, p);
    if (f) return f;
  }
  return null;
};

/** Words that turn a sentence into a negative one (English, Hindi / Urdu, Telugu, in Latin letters or script). */
const NEGATIONS = new Set([
  'not', 'no', 'never', 'cannot', "can't", 'cant', "won't", 'wont', "isn't", 'isnt', "aren't", "don't", 'dont', "doesn't", 'doesnt', "didn't",
  "wouldn't", "couldn't", "shouldn't", 'unable', 'impossible', 'without', 'nahi', 'nahin', 'nhi', 'mat', 'ledu', 'ledhu', 'kadu', 'kaadu',
  'नहीं', 'मत', 'نہیں', 'లేదు', 'కాదు',
]);
/** The phrase is in the text and at least once NOT inside a negative clause ("…, not immediately" does not count). */
function findAnyNotNegated(text: string, list: readonly string[]): string | null {
  const t = normalizeText(text);
  for (const raw of list) {
    const p = normalizeText(raw);
    if (!p) continue;
    let from = 0;
    while (true) {
      const i = t.indexOf(p, from);
      if (i < 0) break;
      from = i + 1;
      const before = t[i - 1] ?? ' ';
      const after = t[i + p.length] ?? ' ';
      if ((LATIN_EDGE.test(p[0]!) && LATIN_EDGE.test(before)) || (LATIN_EDGE.test(p[p.length - 1]!) && LATIN_EDGE.test(after))) continue;
      // The clause around the match: from the last . , ; ! ? (or "but" / "however") before it to the next one after it.
      const start = Math.max(t.lastIndexOf('.', i), t.lastIndexOf(',', i), t.lastIndexOf(';', i), t.lastIndexOf('!', i), t.lastIndexOf('?', i), t.lastIndexOf('।', i)) + 1;
      const ends = ['.', ',', ';', '!', '?', '।'].map((c) => t.indexOf(c, i + p.length)).filter((x) => x >= 0);
      const end = ends.length ? Math.min(...ends) : t.length;
      // Within the clause, "but" / "however" before the match starts a new thought.
      const head = t.slice(start, i);
      const turn = Math.max(head.lastIndexOf(' but '), head.lastIndexOf(' however '));
      const clause = t.slice(turn >= 0 ? start + turn : start, end);
      // A phrase that is itself negative ("not my problem") is always a match; otherwise look at the rest of the clause.
      const own = p.split(/\s+/).some((w) => NEGATIONS.has(w));
      const rest = clause.replace(p, ' ');
      const words = rest.split(/[\s]+/).map((w) => w.replace(/^[^\p{L}']+|[^\p{L}']+$/gu, ''));
      if (own || !words.some((w) => NEGATIONS.has(w))) return raw.trim();
    }
  }
  return null;
}

/** Character-trigram Dice similarity; works for any script. */
export function similarity(a: string, b: string): number {
  const grams = (s: string) => {
    const t = ` ${normalizeText(s).replace(/[^\p{L}\p{N} ]/gu, '')} `;
    const m = new Map<string, number>();
    for (let i = 0; i < t.length - 2; i++) {
      const g = t.slice(i, i + 3);
      m.set(g, (m.get(g) ?? 0) + 1);
    }
    return m;
  };
  const x = grams(a);
  const y = grams(b);
  let inter = 0;
  let total = 0;
  for (const [g, n] of x) {
    inter += Math.min(n, y.get(g) ?? 0);
    total += n;
  }
  for (const n of y.values()) total += n;
  return total === 0 ? 0 : (2 * inter) / total;
}

const quote = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// ------------------------------------------------------------------ the checker

/** Facts about the chat the rules may use. */
export interface ChatContext {
  /** ICX workspace (INR, PKR …): romanised Hindi / Urdu is read as Hindi in INR and as Urdu in PKR. */
  workspace?: string | null;
  /** Brand of the chat as ICX names it (e.g. "Crickex India"). */
  brand?: string | null;
  /** ICX channel (telegram, livechat …). */
  channel?: string | null;
  /** Every brand name seen in ICX chats ("SBJ66 Pakistan" …): the brands the agents handle, besides the configured list. */
  knownBrands?: readonly string[];
}
/** Romanised Hindi and Urdu are the same words: the workspace tells which one the customer speaks. */
export const WORKSPACE_HINDI_URDU: Record<string, 'hi' | 'ur'> = { INR: 'hi', PKR: 'ur' };

export function evaluateRule(rule: Pick<ExecutableRule, 'ruleType' | 'definition'>, messages: readonly ChatMessage[], ctx: ChatContext = {}): RuleHit[] {
  const agent = messages.filter((m) => m.sender === 'agent');
  const hits: RuleHit[] = [];
  switch (rule.ruleType) {
    case 'required_phrase': {
      const d = rule.definition as RuleDefinition<'required_phrase'>;
      if (agent.length === 0) return [];
      const silent = silentAfterWelcome(messages);
      if (d.scope === 'if_customer_silent') {
        if (!silent) break; // no workflow before the agent, or the customer replied
        // The rule's own wording, or the same question in Roman Urdu / Hindi / Urdu / Telugu ("Kya ap abi bi connected hen?").
        if (!agent.some((m) => findAny(m.content, d.phrases) || findAny(m.content, NO_REPLY_HINTS))) {
          const at = agent[agent.length - 1]!;
          hits.push({
            messageSeq: at.seq,
            matchedText: null,
            reason: `The customer did not reply after the agent's first message, and the chat ended without asking “${d.phrases[0]}”.`,
            findingType: 'confirmed',
            confidence: 0.9,
          });
        }
        break;
      }
      // The closing wording is not expected when the customer went silent after the welcome ("Are we still connected?" ends the chat).
      if (d.scope === 'last' && (silent || closedForNoReply(messages))) break;
      // A sender ICX did not name (often a second agent who took over) wrote after the agent's last reply:
      // the real closing may be there, so the closing is not judged on incomplete data.
      if (d.scope === 'last') {
        const lastAgentSeq = agent[agent.length - 1]!.seq;
        if (messages.some((m) => m.seq > lastAgentSeq && m.sender === 'system' && m.senderName === 'Unknown sender' && m.content.trim().length > 15)) break;
      }
      // "last": the closing is often split over the last two replies ("Anything else?" then a thank-you message).
      // The workflow / bot already sent it (e.g. "Welcome to Crickex India Telegram Support!"): the agent need not repeat it.
      // Only on Telegram: there the workflow sends the welcome; on Live chat the agent must still greet.
      if (d.autoCounts && /telegram|\btg\b/i.test(ctx.channel ?? '') && messages.some((m) => (m.sender === 'workflow' || m.sender === 'bot') && findAny(m.content, d.phrases))) break;
      // "last": the last replies that say something (a stray ".tha" / "ok" after the closing does not push it out),
      // up to three, as the closing is often split ("Anything else?", then a thank-you message).
      const real = agent.filter((m) => (m.content.match(/[\p{L}\p{N}]/gu) ?? []).length > 5);
      const scope = d.scope === 'first' ? [agent[0]!] : d.scope === 'last' ? (real.length ? real : agent).slice(-3) : agent;
      if (!scope.some((m) => findAny(m.content, d.phrases))) {
        const at = scope[scope.length - 1]!;
        const where = d.scope === 'first' ? 'the first agent reply' : d.scope === 'last' ? 'the last agent replies' : 'any agent reply';
        hits.push({ messageSeq: at.seq, matchedText: null, reason: `Required wording not found in ${where} (expected e.g. “${d.phrases[0]}”).`, findingType: 'potential', confidence: 0.7 });
      }
      break;
    }
    case 'forbidden_phrase': {
      const d = rule.definition as RuleDefinition<'forbidden_phrase'>;
      let scope: readonly ChatMessage[] = agent;
      if (d.scope === 'after_workflow') {
        const firstAgent = messages.findIndex((m) => m.sender === 'agent');
        const workflowRan = firstAgent > 0 && messages.slice(0, firstAgent).some((m) => m.sender === 'workflow');
        scope = workflowRan ? agent.slice(0, 2) : [];
      }
      for (const m of scope) {
        const f = d.ignoreNegated !== false ? findAnyNotNegated(m.content, d.phrases) : findAny(m.content, d.phrases);
        if (f)
          hits.push({
            messageSeq: m.seq,
            matchedText: f,
            reason: d.scope === 'after_workflow' ? `Agent asked “${f}” although the customer had already gone through the workflow menu.` : `Agent used forbidden wording “${f}”.`,
            findingType: d.scope === 'after_workflow' ? 'potential' : 'confirmed',
            confidence: d.scope === 'after_workflow' ? 0.8 : 0.95,
          });
      }
      break;
    }
    case 'trigger_response': {
      const d = rule.definition as RuleDefinition<'trigger_response'>;
      if (d.skipIfDetailsGiven && customerGaveDetails(messages)) break;
      // The player stopped answering and the agent closed after asking "are you still connected?": nothing to ask for.
      if (d.skipIfDetailsGiven && (silentAfterWelcome(messages) || closedForNoReply(messages))) break;
      let coveredUntil = -1;
      messages.forEach((m, i) => {
        if (m.sender !== 'customer' || i <= coveredUntil) return;
        const trig = findAny(m.content, d.triggers);
        if (!trig) return;
        // The agent already gave this response three times before (e.g. first, second and third warning): the
        // process is done (the chat is closed next), so no new response is expected.
        if (messages.slice(0, i).filter((a) => a.sender === 'agent' && findAny(a.content, d.responses)).length >= 3) return;
        const next: ChatMessage[] = [];
        let j = i + 1;
        for (; j < messages.length && next.length < d.withinAgentMessages; j++) if (messages[j]!.sender === 'agent') next.push(messages[j]!);
        coveredUntil = j - 1;
        if (next.length === 0) return; // the agent never replied: response-time rules cover that
        // For "ask for details" rules, asking for any of the player's details counts (username, slip screenshot, TID / UTR…).
        if (!next.some((a) => findAny(a.content, d.responses) || (d.skipIfDetailsGiven && findAny(a.content, DETAILS_REQUEST_HINTS)))) {
          hits.push({
            messageSeq: next[next.length - 1]!.seq,
            matchedText: trig,
            reason: `Customer mentioned “${trig}” (message #${m.seq}) but the next ${next.length} agent repl${next.length > 1 ? 'ies' : 'y'} did not include the required response (e.g. “${d.responses[0]}”).`,
            findingType: 'potential',
            confidence: 0.7,
          });
        }
      });
      break;
    }
    case 'sequence': {
      const d = rule.definition as RuleDefinition<'sequence'>;
      // A message that names a later step ("this is your second warning") is that step, even if it also uses
      // words of an earlier one ("abusive language").
      const firstAt = d.steps.map((s, j) => agent.find((m) => findAny(m.content, s.phrases) && !d.steps.slice(j + 1).some((x) => findAny(m.content, x.phrases))));
      const last = d.steps.length - 1;
      if (d.lastAloneOk && firstAt[last] && firstAt.slice(0, last).every((x) => !x)) break;
      for (let k = 1; k < d.steps.length; k++) {
        const later = firstAt[k];
        if (!later) continue;
        for (let j = 0; j < k; j++) {
          const earlier = firstAt[j];
          if (!earlier || earlier.seq > later.seq) {
            hits.push({
              messageSeq: later.seq,
              matchedText: findAny(later.content, d.steps[k]!.phrases),
              reason: `“${d.steps[k]!.label}” happened before “${d.steps[j]!.label}”${earlier ? ` (message #${earlier.seq})` : ' (not done at all)'}.`,
              findingType: 'potential',
              confidence: 0.75,
            });
            break;
          }
        }
      }
      break;
    }
    case 'fact_value': {
      const d = rule.definition as RuleDefinition<'fact_value'>;
      for (const m of agent) {
        const topic = findAny(m.content, d.topics);
        if (!topic) continue;
        const wrong = findAny(m.content, d.wrongValues);
        if (wrong) {
          hits.push({ messageSeq: m.seq, matchedText: wrong, reason: `Wrong value “${wrong}” for “${topic}”; the SOP says “${d.correctValues[0]}”.`, findingType: 'confirmed', confidence: 0.9 });
        } else if (/\d/.test(m.content) && !findAny(m.content, d.correctValues)) {
          hits.push({
            messageSeq: m.seq,
            matchedText: quote(m.content, 80),
            reason: `Agent gave a figure about “${topic}” that is not the SOP value (“${d.correctValues[0]}”). Check the message.`,
            findingType: 'needs_review',
            confidence: 0.5,
          });
        }
      }
      break;
    }
    case 'response_time': {
      const d = rule.definition as RuleDefinition<'response_time'>;
      const firstAgent = messages.findIndex((m) => m.sender === 'agent');
      if (firstAgent < 0) break;
      const late = (m: ChatMessage, from: ChatMessage, what: string) => {
        const secs = Math.round((Date.parse(m.sentAt) - Date.parse(from.sentAt)) / 1000);
        if (secs > d.maxSeconds)
          hits.push({
            messageSeq: m.seq,
            matchedText: null,
            reason: `${what} took ${fmtSecs(secs)} after message #${from.seq}; the limit is ${fmtSecs(d.maxSeconds)}.`,
            findingType: 'confirmed',
            confidence: 0.95,
          });
      };
      if (d.measure === 'first_response') {
        const before = messages.slice(0, firstAgent);
        const firstCustomer = before.find((m) => m.sender === 'customer');
        if (!firstCustomer) break;
        // Hand-over: the last workflow / bot / system message before the agent joined.
        const handover = [...before].reverse().find((m) => m.sender === 'workflow' || m.sender === 'bot' || m.sender === 'system');
        const start = handover && Date.parse(handover.sentAt) > Date.parse(firstCustomer.sentAt) ? handover : firstCustomer;
        late(messages[firstAgent]!, start, handover && start === handover ? 'First reply after the hand-over to the agent' : 'First reply');
        break;
      }
      // Every later reply: the clock starts at the customer's first unanswered message.
      let waitingSince: ChatMessage | null = null;
      for (const m of messages.slice(firstAgent + 1)) {
        if (m.sender === 'customer') waitingSince ??= m;
        else if (m.sender === 'agent' && waitingSince) {
          late(m, waitingSince, 'Reply');
          waitingSince = null;
        }
      }
      break;
    }
    case 'template_similarity': {
      const d = rule.definition as RuleDefinition<'template_similarity'>;
      for (const m of agent) {
        if (!findAny(m.content, d.triggers)) continue;
        const sim = similarity(m.content, d.template);
        if (sim < d.minSimilarity) {
          hits.push({
            messageSeq: m.seq,
            matchedText: quote(m.content, 80),
            reason: `Reply is ${Math.round(sim * 100)}% similar to the standard wording (minimum ${Math.round(d.minSimilarity * 100)}%).`,
            findingType: 'potential',
            confidence: 0.6,
          });
        }
      }
      break;
    }
    case 'message_hygiene': {
      const d = rule.definition as RuleDefinition<'message_hygiene'>;
      const seen = new Map<string, number>();
      for (const m of agent) {
        const text = m.content.trim();
        const letters = text.replace(/[^A-Za-z]/g, '');
        if (d.checks.includes('empty') && text === '') hits.push(h(m, null, 'Empty message.'));
        else if (d.checks.includes('all_caps') && letters.length >= 12 && letters === letters.toUpperCase()) hits.push(h(m, quote(text, 60), 'Message written in all capitals.'));
        if (d.checks.includes('too_long') && text.length > d.maxLength) hits.push(h(m, null, `Message is ${text.length} characters (limit ${d.maxLength}).`));
        // Voice messages, pictures and files are not "the same text" (each has its own content).
        const mediaOnly = /^\[(?:voice|image|video|file|attachment|sticker|audio)\](?:\s+https?:\/\/\S+)?$/i.test(text);
        if (d.checks.includes('duplicate') && text.length >= 2 && !mediaOnly) {
          const key = normalizeText(text);
          const n = (seen.get(key) ?? 0) + 1;
          seen.set(key, n);
          if (n === d.duplicateTimes) hits.push(h(m, quote(text, 60), `Same message sent ${n} times in this chat (spam).`));
        }
      }
      if (d.checks.includes('same_language')) hits.push(...languageMismatches(messages, WORKSPACE_HINDI_URDU[(ctx.workspace ?? '').toUpperCase()]));
      if (d.checks.includes('early_close')) {
        const hit = earlyClose(messages, d.closeAskPhrases?.length ? d.closeAskPhrases : CLOSE_ASK_HINTS, d.minCloseMinutes ?? 2);
        if (hit) hits.push(hit);
      }
      if (d.checks.includes('wrong_brand')) hits.push(...wrongBrand(agent, ctx.brand ?? '', withKnownBrands(d.brands?.length ? d.brands : DEFAULT_BRANDS, ctx.knownBrands ?? [])));
      break;
    }
  }
  return hits;
}

/** Closing questions that need the player's answer (or a wait) before the chat is closed. */
export const CLOSE_ASK_HINTS = [
  'anything else', 'any other', 'anything further', 'further assist', 'help you with anything', 'something else',
  'still connected', 'are you there', 'are you still there', 'still with us', 'still online',
  'kuch aur', 'koi aur', 'kisi aur', 'aur madad', 'aur kuch', 'aur koi', 'kya aap abhi', 'connected hain', 'کچھ اور', 'مزید مدد', 'کوئی اور', 'और कुछ', 'कोई और',
];

/**
 * Premature closing: after the agent's last closing question ("anything else?", "are you still connected?"),
 * the player did not reply and the chat closed (its last message) less than `minMinutes` later.
 * A reply from the player (ok / no / thanks …) lets the agent close at once.
 */
function earlyClose(messages: readonly ChatMessage[], phrases: readonly string[], minMinutes: number): RuleHit | null {
  // The agent's closing notice ("I see you have been away, so I am closing the chat …") is not the question:
  // it is the close itself, sent after waiting.
  const isNotice = (m: ChatMessage) =>
    m.sender === 'agent' &&
    (!!findAny(m.content, CLOSE_NOTICE_HINTS) ||
      // Any wording that says the chat is being closed / ended ("I will temporarily close the chatroom …").
      /\b(clos(e|ing)|end(ing)?|terminat(e|ing))\b[^.?!]{0,40}\b(chat\s?room|chat|session|conversation)\b|\breopen\b[^.?!]{0,20}\b(chat\s?room|chat)\b/i.test(m.content));
  let at = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.sender === 'agent' && !isNotice(m) && findAny(m.content, phrases)) {
      at = i;
      break;
    }
  }
  if (at < 0) return null;
  const after = messages.slice(at + 1);
  if (after.some((m) => m.sender === 'customer' && m.content.trim())) return null;
  if (after.length === 0) return null; // when the chat closed is unknown
  // The wait ends at the agent's closing notice, or else at the chat's last message (the close).
  const closeMsg = after.find(isNotice) ?? after[after.length - 1]!;
  const ask = messages[at]!;
  const gapMs = Date.parse(closeMsg.sentAt) - Date.parse(ask.sentAt);
  if (!Number.isFinite(gapMs) || gapMs >= minMinutes * 60_000) return null;
  const secs = Math.max(0, Math.round(gapMs / 1000));
  return {
    messageSeq: ask.seq,
    matchedText: quote(ask.content, 60),
    reason: `The chat was closed ${Math.floor(secs / 60)} min ${secs % 60} s after this question with no reply from the player (wait at least ${minMinutes} min).`,
    findingType: 'potential',
    confidence: 0.8,
  };
}

/** The agent's closing notice when the player stopped replying. */
const CLOSE_NOTICE_HINTS = [
  'closing this chat', 'close this chat', 'closing the chat', 'close the chat', 'end this chat', 'ending this chat', 'end the chat', 'ending the chat',
  'chat session', 'close our chat', 'closing our chat', 'been away', 'no longer responding', 'not responding', 'no response', 'no reply',
  'close kar', 'band kar', 'close kr', 'session close', 'away hain', 'away ho', 'jawab nahi', 'jawab nhi', 'reply nahi', 'reply nhi',
  'چیٹ بند', 'بند کر', 'चैट बंद', 'बंद कर', 'chatroom', 'chat room band', 'reopen the chat',
];

/** Brands with their names and link codes (links look like ingo1.com/cxinte for Crickex). */
export const DEFAULT_BRANDS: { name: string; aliases: string[]; code: string }[] = [
  { name: 'Crickex', aliases: ['crickex'], code: 'cx' },
  { name: 'Mostplay', aliases: ['mostplay', 'most play'], code: 'mp' },
  { name: 'BetJili', aliases: ['betjili', 'bet jili'], code: 'bj' },
  { name: 'Heybaji', aliases: ['heybaji', 'hey baji'], code: 'hb' },
  { name: 'Darazplay', aliases: ['darazplay', 'daraz play'], code: 'dp' },
  { name: 'Super Baji', aliases: ['superbaji', 'super baji', 'superbajiply'], code: '' },
  { name: 'Betvisa', aliases: ['betvisa', 'bet visa'], code: '' },
  { name: 'Baji Live', aliases: ['baji live', 'bajilive', 'baji.live'], code: '' },
  { name: 'Jeetbuzz', aliases: ['jeetbuzz', 'jeet buzz'], code: '' },
  { name: 'Six6s', aliases: ['six6s'], code: '' },
  { name: 'Krikya', aliases: ['krikya'], code: '' },
  { name: 'Jaya9', aliases: ['jaya9'], code: '' },
  { name: 'Babu88', aliases: ['babu88'], code: '' },
  { name: 'Marvelbet', aliases: ['marvelbet'], code: '' },
  // In ICX this brand is called "Welcome"; its links use JWY / JW (e.g. …/JWYPKR).
  { name: 'Jeetway', aliases: ['jeetway', 'jeet way'], code: 'jw' },
];

/** ICX brand names that are not the brand's real name ("Welcome" is Jeetway). */
const ICX_BRAND_NAMES: Record<string, string> = { welcome: 'Jeetway' };

/** A brand name as ICX gives it, without the country / currency ("SBJ66 Pakistan" → "SBJ66"). */
export function brandBase(name: string): string {
  const base = name
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(pakistan|india|bangladesh|nepal|sri ?lanka|pkr|inr|bdt|npr|lkr|pk|in|bd)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return ICX_BRAND_NAMES[base.toLowerCase()] ?? base;
}

/** Words agents write every day: an ICX brand made only of these is not treated as a brand. */
const NOT_BRAND_WORDS = new Set(
  (
    'welcome hello hi support service services customer customers help helpdesk desk live livechat chat chats test testing demo default general ' +
    'official team vip bot bots telegram whatsapp facebook messenger website web app online agent agents cs care center centre global main new old ' +
    'sports sport casino games game bet betting club pro plus max ok deposit withdrawal withdraw payment bonus promo promotion account login register'
  ).split(' '),
);

/** The configured brands plus every other brand the agents handle (seen in ICX), so none is left out. */
export function withKnownBrands(
  brands: readonly { name: string; aliases: string[]; code: string }[],
  known: readonly string[],
): { name: string; aliases: string[]; code: string }[] {
  const flat = (a: string) => a.toLowerCase().replace(/[\s._-]+/g, '');
  const out = brands.map((x) => ({ ...x, aliases: [...x.aliases] }));
  for (const k of known) {
    const base = brandBase(k);
    const f = flat(base);
    // Short plain words could be ordinary words: a brand needs 4+ letters, or a digit (KV8).
    if (f.length < 3 || (f.length < 4 && !/\d/.test(f))) continue;
    // An ICX "brand" that is an everyday word (a bot or desk named "Welcome", "Support" …) is not a brand.
    if (base.toLowerCase().split(/\s+/).every((w) => NOT_BRAND_WORDS.has(w))) continue;
    if (out.some((x) => [x.name, ...x.aliases].some((a) => flat(a) === f))) continue;
    // Its links carry the name too, e.g. https://pkgo1.com/SBJ66PKR, https://pkgo1.com/KV8PKR.
    out.push({ name: base, aliases: [f], code: f });
  }
  return out;
}

/** Wrong brand: an agent message names another brand, or shares another brand's link (its link code). */
function wrongBrand(agent: readonly ChatMessage[], chatBrand: string, brands: readonly { name: string; aliases: string[]; code: string }[]): RuleHit[] {
  const b = chatBrand.toLowerCase().replace(/\s+/g, '');
  const flat = (a: string) => a.toLowerCase().replace(/\s+/g, '');
  const base = flat(brandBase(chatBrand)).replace(/[._-]+/g, '');
  // The chat's own brand: its exact name without the country, else the longest matching name ("Heybaji" is not "Baji Live").
  const own =
    brands.find((x) => base && [x.name, ...x.aliases].some((a) => flat(a).replace(/[._-]+/g, '') === base)) ??
    brands
      .flatMap((x) => [x.name, ...x.aliases].map((a) => ({ x, a: flat(a) })))
      .filter((c) => c.a.length >= 4 && b.includes(c.a))
      .sort((p, q) => q.a.length - p.a.length)[0]?.x;
  if (!own) return []; // brand of the chat unknown: nothing to compare
  const out: RuleHit[] = [];
  for (const m of agent) {
    for (const other of brands) {
      if (other === own) continue;
      let found = findAny(m.content, [other.name, ...other.aliases]);
      if (!found) {
        // Inside a link or a domain the name is joined to other letters (e.g. superbajiply.com/pkr).
        const links = m.content.match(/(?:https?:\/\/|www\.)[^\s<>"')]+|\b[a-z0-9-]+\.(?:com|net|org|live|io|co|vip|xyz|app|bet|in|pk)\b[^\s<>"')]*/gi) ?? [];
        for (const l of links) {
          const ll = l.toLowerCase();
          const hit = [other.name, ...other.aliases].map(flat).find((a) => a.length >= 5 && ll.includes(a) && !(own.aliases.some((o) => flat(o).length >= 5 && ll.includes(flat(o)) && flat(o).includes(a))));
          if (hit) {
            found = l;
            break;
          }
        }
      }
      if (!found && other.code) {
        // A link whose first path part starts with the other brand's code, e.g. ingo1.com/mpinte.
        const re = new RegExp(`https?://[^\\s/]+/(${other.code}[a-z0-9]{1,10})\\b`, 'i');
        const mm = re.exec(m.content);
        if (mm && !(own.code && mm[1]!.toLowerCase().startsWith(own.code.toLowerCase()))) found = mm[0];
      }
      if (!found && other.code && other.code.toLowerCase() !== own.code.toLowerCase()) {
        // A later part of the link, or the app file, is the other brand's code: …/download/dp/dp.apk is Darazplay's app.
        const code = other.code.toLowerCase();
        for (const l of m.content.match(/https?:\/\/[^\s<>"')]+/gi) ?? []) {
          const parts = l.replace(/^https?:\/\/[^/]+/i, '').split(/[/?#&=]/).filter(Boolean).map((x) => x.toLowerCase());
          if (parts.some((x) => x === code || x.replace(/\.(apk|ipa|aab|xapk)$/, '') === code)) {
            found = l;
            break;
          }
        }
      }
      if (found) {
        out.push({
          messageSeq: m.seq,
          matchedText: found,
          reason: `This is a ${own.name} chat, but the agent shared ${other.name} information (“${found}”).`,
          findingType: 'potential',
          confidence: 0.85,
        });
        break;
      }
    }
  }
  return out;
}

/**
 * After an ICX workflow, the agent sent the welcome message and the customer never replied again
 * (the problem is not solved yet). The agent must then ask "Are we still connected?" before closing,
 * and the usual closing wording is not expected.
 */
export function silentAfterWelcome(messages: readonly ChatMessage[]): boolean {
  const first = messages.findIndex((m) => m.sender === 'agent');
  if (first <= 0) return false;
  if (!messages.slice(0, first).some((m) => m.sender === 'workflow')) return false;
  if (messages.slice(first + 1).some((m) => m.sender === 'customer' && m.content.trim())) return false;
  // The agent already answered the problem (the customer gave it in the workflow / form) and asked
  // "anything else?": the problem is solved, so "Are we still connected?" is not needed.
  return !messages.slice(first).some((m) => m.sender === 'agent' && findAny(m.content, RESOLVED_HINTS));
}
/**
 * The agent asked whether the customer is still there ("Are you still connected?") or said they got
 * no reply, and the customer never answered after that: the chat is closed for no reply, so the usual
 * closing wording ("anything else?") is not expected.
 */
export function closedForNoReply(messages: readonly ChatMessage[]): boolean {
  const at = messages.findIndex((m) => m.sender === 'agent' && findAny(m.content, NO_REPLY_HINTS));
  if (at < 0) return false;
  return !messages.slice(at + 1).some((m) => m.sender === 'customer' && m.content.trim());
}
/** The agent asks the player for their details (any language the agents use). */
const DETAILS_REQUEST_HINTS = [
  'username', 'user name', 'user id', 'userid', 'player id', 'account id', 'screenshot', 'screen shot', 'deposit slip', 'receipt',
  'tid', 'utr', 'transaction id', 'trx id', 'txn id', 'reference number', 'ref no', 'order id', 'withdrawal id', 'game id', 'id send', 'id share',
  'यूजरनेम', 'स्क्रीनशॉट', 'یوزرنیم', 'اسکرین شاٹ', 'యూజర్‌నేమ్', 'స్క్రీన్‌షాట్',
];
const NO_REPLY_HINTS = [
  'still connected', 'are we connected', 'are you connected', 'are you there', 'are you still there', 'still there', 'still online', 'still with me',
  'no response', 'no reply', 'not responding', 'no longer responding', 'stopped responding', 'no longer active', 'did not reply', "didn't reply", 'have not received', "haven't received", 'not received any',
  'connected hen', 'connected hain', 'connected hai', 'connected ho', 'abi bi connected', 'abhi bhi connected', 'jawab nhi', 'jawab nahi', 'jawab nahin',
  'reply nhi', 'reply nahi', 'reply nahin', 'koi jawab', 'online hain', 'online ho',
  'क्या आप जुड़े', 'जवाब नहीं', 'کیا آپ ابھی', 'جواب نہیں', 'కనెక్ట్ అయ్యి', 'స్పందన లేదు',
];

/** "Anything else I can help with?" in the languages the agents use: the agent treats the problem as solved. */
const RESOLVED_HINTS = [
  'anything else', 'any further assistance', 'further assistance', 'anything more', 'aur kuch', 'kuch aur', 'inkemaina', 'inkedaina', 'inka emaina',
  'और कुछ', 'कुछ और', 'اور کچھ', 'کچھ اور', 'ఇంకేమైనా', 'ఇంకేదైనా', 'வேறு ஏதாவது', 'আর কিছু', 'something else', 'anything further', 'kisi aur', 'aur koi',
  'koi aur', 'aur kisi', 'aur madad', 'vere edaina', 'inka vere', 'किसी और', 'कोई और', 'کسی اور', 'کوئی اور', 'ఇంకా ఏమైనా', 'వేరే ఏదైనా',
];

/** The language of a message: en, hi, ur, te, ta, bn … (any script, or romanised); "hi-ur" when romanised Hindi / Urdu cannot be told apart. */
export function languageOf(text: string): string | null {
  const t = text.replace(/https?:\/\/\S+/g, ' ').trim();
  if (t.replace(/[^\p{L}]/gu, '').length < 6) return null;
  const roman = romanizedLanguage(t);
  if (roman) return roman;
  const lang = detectLanguage(t);
  if (lang === 'unknown') return null;
  if (lang === 'en' && (t.match(/[A-Za-z]+/g) ?? []).length < 3) return null; // "ok sir", "Thanks": too short to tell
  return lang;
}
export const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English', hi: 'Hindi', ur: 'Urdu', 'hi-ur': 'Hindi / Urdu', te: 'Telugu', ta: 'Tamil', bn: 'Bengali', pa: 'Punjabi', kn: 'Kannada',
  zh: 'Chinese', ja: 'Japanese', ko: 'Korean', th: 'Thai', vi: 'Vietnamese',
};
/** Same language? Romanised Hindi / Urdu ("hi-ur") matches Hindi or Urdu. */
function sameLanguage(a: string, b: string) {
  if (a === b) return true;
  const hu = new Set(['hi', 'ur', 'hi-ur']);
  return (a === 'hi-ur' || b === 'hi-ur') && hu.has(a) && hu.has(b);
}

/** Agent replies in another language than the customer's last typed message (menu choices and forms are skipped). */
function languageMismatches(messages: readonly ChatMessage[], hindiUrdu?: 'hi' | 'ur'): RuleHit[] {
  const lang = (t: string) => {
    const g = languageOf(t);
    return g === 'hi-ur' && hindiUrdu ? hindiUrdu : g;
  };
  const out: RuleHit[] = [];
  let customerLang: string | null = null;
  let flagged = false;
  for (const m of messages) {
    if (m.sender === 'customer') {
      if (/^(🔘|📋)/u.test(m.content)) continue;
      const g = lang(m.content);
      if (g) {
        customerLang = g;
        flagged = false;
      }
    } else if (m.sender === 'agent' && customerLang && !flagged) {
      const g = lang(m.content);
      if (g && !sameLanguage(g, customerLang)) {
        flagged = true; // once per customer language turn
        out.push({
          messageSeq: m.seq,
          matchedText: quote(m.content, 60),
          reason: `Customer wrote in ${LANGUAGE_NAMES[customerLang] ?? customerLang}, the agent replied in ${LANGUAGE_NAMES[g] ?? g}.`,
          findingType: 'potential',
          confidence: 0.7,
        });
      }
    }
  }
  return out;
}

const h = (m: ChatMessage, matched: string | null, reason: string): RuleHit => ({ messageSeq: m.seq, matchedText: matched, reason, findingType: 'confirmed', confidence: 0.9 });

function fmtSecs(s: number) {
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ''}`.trim();
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
}
