import type { Severity } from './enums';

/** How a session's QA result is decided. Editable at /admin/settings (settings.qa_thresholds). */
export interface QaThresholds {
  /** FAIL when at least one confirmed Critical finding exists. */
  failOnConfirmedCritical: boolean;
  /** FAIL when this many confirmed Major findings exist. */
  failMajorCount: number;
  /** Findings below this detection confidence send the session to REVIEW. */
  reviewConfidenceBelow: number;
  /** Points deducted from 100 per confirmed finding. */
  deductions: Record<Severity, number>;
  /** Share of PASS sessions randomly sampled into the review queue. */
  passSampleRate: number;
  /** Same agent + same rule at least this many times in a period = repeat mistake. */
  repeatMistakeThreshold: number;
}

export const DEFAULT_QA_THRESHOLDS: QaThresholds = {
  failOnConfirmedCritical: true,
  failMajorCount: 2,
  reviewConfidenceBelow: 0.7,
  deductions: { critical: 40, major: 15, minor: 5, opportunity_for_improvement: 0 },
  passSampleRate: 0.05,
  repeatMistakeThreshold: 3,
};

export function validateQaThresholds(t: QaThresholds): string | null {
  if (!Number.isInteger(t.failMajorCount) || t.failMajorCount < 1 || t.failMajorCount > 20) return 'Major findings for FAIL must be 1–20.';
  if (!(t.reviewConfidenceBelow >= 0 && t.reviewConfidenceBelow <= 1)) return 'Review confidence must be between 0 and 1.';
  for (const [k, v] of Object.entries(t.deductions)) {
    if (!(Number.isFinite(v) && v >= 0 && v <= 100)) return `Deduction for ${k} must be 0–100.`;
  }
  if (!(t.deductions.critical >= t.deductions.major && t.deductions.major >= t.deductions.minor && t.deductions.minor >= t.deductions.opportunity_for_improvement)) {
    return 'Deductions must not increase as severity decreases (Critical ≥ Major ≥ Minor ≥ Opportunity).';
  }
  if (!(t.passSampleRate >= 0 && t.passSampleRate <= 0.5)) return 'Sampling rate must be between 0% and 50%.';
  if (!Number.isInteger(t.repeatMistakeThreshold) || t.repeatMistakeThreshold < 2 || t.repeatMistakeThreshold > 50) {
    return 'Repeat-mistake threshold must be 2–50.';
  }
  return null;
}

export const SEVERITY_LABELS: Record<Severity, string> = {
  critical: 'Critical',
  major: 'Major',
  minor: 'Minor',
  opportunity_for_improvement: 'Opportunity',
};

export const CATEGORY_LABELS: Record<string, string> = {
  wrong_information: 'Wrong Information',
  incorrect_reply: 'Incorrect Reply',
  missing_information: 'Missing Information',
  sop_violation: 'SOP Violation',
  unprofessional_communication: 'Unprofessional Communication',
  poor_customer_handling: 'Poor Customer Handling',
  missing_greeting: 'Missing Greeting',
  missing_closing: 'Missing Closing',
  incorrect_process: 'Incorrect Process',
  failure_to_escalate: 'Failure to Escalate',
  other: 'Other',
};

/**
 * Business time zone: GMT+8 (Taipei). A chat belongs to the day it ended on in GMT+8, and
 * "today" everywhere (dashboard, reports, chat list) is the GMT+8 day.
 */
export const BUSINESS_UTC_OFFSET_HOURS = 8;
export const BUSINESS_TIME_ZONE = 'Asia/Taipei';
/** YYYY-MM-DD of a moment (ms or ISO string) in the business time zone. */
export function businessDay(t: number | string = Date.now()): string {
  const ms = typeof t === 'string' ? Date.parse(t) : t;
  return new Date(ms + BUSINESS_UTC_OFFSET_HOURS * 3_600_000).toISOString().slice(0, 10);
}

/** Agent accounts that are bots (or bot reports), not people: kept out of QA scores. Can be changed by hand. */
export function looksLikeBot(agentCode: string, name: string): boolean {
  const n = name.toLowerCase();
  return agentCode === 'WORKFLOW_BOT' || /\bbots?\d*\b/.test(n) || /bots?\d*$/.test(n) || n.includes('genie report');
}

/**
 * The player's username, from what the customer typed in the chat or a workflow form
 * ("Please input your Betvisa Username: La4too"). null when the chat does not contain one.
 */
export function customerUsernameFrom(messages: readonly { sender: string; content: string }[]): string | null {
  // "Username: La4too" / "Please input your Crickex Username: Lingappalinga" (with a colon), or
  // "Username afaq112233" (no colon: then the name must contain a digit, so ordinary words are not taken).
  const withColon = /user\s*-?\s*name[^:：\n]{0,60}[:：]\s*@?([A-Za-z0-9][A-Za-z0-9_.@\-]{1,59})/i;
  const noColon = /user\s*-?\s*name\s+(?:is\s+)?@?([A-Za-z0-9_.@\-]*\d[A-Za-z0-9_.@\-]*)/i;
  const asksForIt = /user\s*-?\s*name|user\s*id|player\s*id|account\s*(?:id|name)|login\s*id/i;
  const oneWord = /^\s*@?([A-Za-z0-9][A-Za-z0-9_.@\-]{1,59})\s*$/;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.sender !== 'customer') continue;
    const hit = withColon.exec(m.content) ?? noColon.exec(m.content);
    if (hit && hit[1]!.length >= 2) return hit[1]!.slice(0, 60);
    // A one-word answer right after the bot / workflow / agent asked for the username.
    const bare = oneWord.exec(m.content);
    if (bare && /\d/.test(bare[1]!)) {
      const asked = messages.slice(Math.max(0, i - 4), i).some((p) => p.sender !== 'customer' && asksForIt.test(p.content));
      if (asked) return bare[1]!;
    }
  }
  return null;
}

/**
 * Whether the customer already gave their details in the chat: a username (see above), an ID-like
 * word on its own (letters and digits, e.g. "malikmubashir11"), a screenshot / file, the deposit form,
 * or a 12-digit UTR.
 */
export function customerGaveDetails(messages: readonly { sender: string; content: string }[]): boolean {
  if (customerUsernameFrom(messages)) return true;
  return messages.some(
    (m) =>
      m.sender === 'customer' &&
      (/^\s*@?[A-Za-z0-9_.\-]*\d[A-Za-z0-9_.\-]*\s*$/.test(m.content) && m.content.trim().length >= 5
        ? true
        : /\[(?:image|file|attachment)\]/i.test(m.content) ||
          // The deposit form, or a UTR / reference number (12 digits) typed in the chat.
          /form submitted/i.test(m.content) ||
          // "username: rahul123", "my id 5567321", "user id - abc_77".
          /(?:user\s*name|user\s*id|player\s*id|account\s*id|withdrawal\s*id|\bid\b)\s*(?:is|hai|h|:|-|=)?\s*@?[A-Za-z0-9_.\-]*\d[A-Za-z0-9_.\-]*/i.test(m.content) ||
          /(?<!\d)\d{12}(?!\d)/.test(m.content)),
  );
}
