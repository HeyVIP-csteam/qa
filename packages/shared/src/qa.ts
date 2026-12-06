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
