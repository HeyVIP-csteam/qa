/**
 * Billing protection constants.
 *
 * FREE_ALLOWANCE values are Cloudflare's published free-plan allowances (checked 2026-12-05).
 * Pause thresholds can be configured, but never above the free allowance: validateUsageLimit() enforces it.
 */

export type UsagePeriod = 'day' | 'month';

export interface UsageMetricDefinition {
  key: UsageMetric;
  label: string;
  unit: string;
  period: UsagePeriod;
  /** Cloudflare free allowance for the period. */
  freeAllowance: number;
  /** Default warning threshold. */
  defaultWarn: number;
  /** Default pause threshold. null = warn only (the platform itself errors without charging). */
  defaultPause: number | null;
  /** True when exceeding the free allowance is billed (not merely an error). */
  billedWhenExceeded: boolean;
  /**
   * On the Workers Paid plan: the amount included in the monthly fee, per day (monthly included ÷ 31).
   * Limits may go up to this on that plan and still cost nothing extra.
   */
  includedPerDayOnPaid?: number;
}

export const USAGE_METRICS = [
  'ai_neurons',
  'd1_rows_written',
  'd1_rows_read',
  'worker_requests',
  'r2_storage_bytes',
  'r2_class_a_ops',
] as const;
export type UsageMetric = (typeof USAGE_METRICS)[number];

const GB = 1024 * 1024 * 1024;

export const USAGE_DEFINITIONS: Record<UsageMetric, UsageMetricDefinition> = {
  ai_neurons: {
    key: 'ai_neurons',
    label: 'Workers AI Neurons (translation, AI review, voice)',
    unit: 'neurons',
    period: 'day',
    freeAllowance: 10_000,
    defaultWarn: 7_000,
    defaultPause: 9_000,
    billedWhenExceeded: false,
  },
  d1_rows_written: {
    key: 'd1_rows_written',
    label: 'D1 rows written',
    unit: 'rows',
    period: 'day',
    freeAllowance: 100_000,
    defaultWarn: 70_000,
    defaultPause: 90_000,
    billedWhenExceeded: false,
    // Workers Paid: first 50 million rows written a month included.
    includedPerDayOnPaid: 1_600_000,
  },
  d1_rows_read: {
    key: 'd1_rows_read',
    label: 'D1 rows read',
    unit: 'rows',
    period: 'day',
    freeAllowance: 5_000_000,
    defaultWarn: 3_500_000,
    defaultPause: 4_500_000,
    billedWhenExceeded: false,
    // Workers Paid: first 25 billion rows read a month included.
    includedPerDayOnPaid: 800_000_000,
  },
  worker_requests: {
    key: 'worker_requests',
    label: 'Worker requests',
    unit: 'requests',
    period: 'day',
    freeAllowance: 100_000,
    defaultWarn: 70_000,
    defaultPause: null,
    billedWhenExceeded: false,
  },
  r2_storage_bytes: {
    key: 'r2_storage_bytes',
    label: 'R2 storage',
    unit: 'bytes',
    period: 'month',
    freeAllowance: 10 * GB,
    defaultWarn: 7 * GB,
    defaultPause: 9 * GB,
    billedWhenExceeded: true,
  },
  r2_class_a_ops: {
    key: 'r2_class_a_ops',
    label: 'R2 write operations (Class A)',
    unit: 'operations',
    period: 'month',
    freeAllowance: 1_000_000,
    defaultWarn: 700_000,
    defaultPause: 900_000,
    billedWhenExceeded: true,
  },
};

/** Extra per-user translation cap so one person cannot use the whole daily allowance. */
export const DEFAULT_PER_USER_DAILY_NEURONS = 1_500;

/** Workers AI m2m100-1.2b price: 31,050 neurons per million input tokens and per million output tokens. */
export const M2M100_NEURONS_PER_TOKEN = 31_050 / 1_000_000;
export const TRANSLATION_ESTIMATE_SAFETY_FACTOR = 1.2;

export interface UsageLimitSetting {
  warn: number;
  pause: number | null;
}

export function defaultUsageLimits(): Record<UsageMetric, UsageLimitSetting> {
  const out = {} as Record<UsageMetric, UsageLimitSetting>;
  for (const m of USAGE_METRICS) {
    out[m] = { warn: USAGE_DEFINITIONS[m].defaultWarn, pause: USAGE_DEFINITIONS[m].defaultPause };
  }
  return out;
}

/** Returns an error message when the setting is not allowed, otherwise null. */
/** The Cloudflare plan of the account, as the owner set it (the system never changes the plan). */
export type CloudflarePlan = 'free' | 'paid';

export function validateUsageLimit(metric: UsageMetric, setting: UsageLimitSetting, plan: CloudflarePlan = 'free'): string | null {
  const def = USAGE_DEFINITIONS[metric];
  const ceiling = plan === 'paid' && def.includedPerDayOnPaid ? def.includedPerDayOnPaid : def.freeAllowance;
  if (!Number.isFinite(setting.warn) || setting.warn < 0) return 'Warning threshold must be a positive number.';
  if (setting.pause === null) {
    if (def.defaultPause !== null) return 'This metric must keep a pause threshold.';
    return null;
  }
  if (!Number.isFinite(setting.pause) || setting.pause <= 0) return 'Pause threshold must be a positive number.';
  if (setting.pause > ceiling) {
    return plan === 'paid' && def.includedPerDayOnPaid
      ? `Pause threshold cannot exceed what the Workers Paid plan includes (${ceiling} ${def.unit} a day).`
      : `Pause threshold cannot exceed the free allowance (${def.freeAllowance} ${def.unit}).`;
  }
  if (setting.warn > setting.pause) return 'Warning threshold must not be higher than the pause threshold.';
  return null;
}

/** Usage period key. Cloudflare daily allowances reset at 00:00 UTC. */
export function periodKey(period: UsagePeriod, now: Date = new Date()): string {
  const iso = now.toISOString();
  return period === 'day' ? iso.slice(0, 10) : iso.slice(0, 7);
}

/** Conservative token estimate: CJK characters count as 1 token each; other text ~4 chars per token. */
export function estimateTokens(text: string): number {
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    const isCjk =
      (cp >= 0x3040 && cp <= 0x30ff) || // Japanese kana
      (cp >= 0x3400 && cp <= 0x9fff) || // CJK unified ideographs + ext A
      (cp >= 0xac00 && cp <= 0xd7af) || // Hangul
      (cp >= 0xf900 && cp <= 0xfaff); // CJK compatibility
    if (isCjk) cjk++;
    else other++;
  }
  return cjk + Math.ceil(other / 4);
}

/** Estimated neurons for translating `text`, assuming the output is about as long as the input. */
export function estimateTranslationNeurons(text: string): number {
  const tokens = estimateTokens(text);
  return Math.ceil(tokens * 2 * M2M100_NEURONS_PER_TOKEN * TRANSLATION_ESTIMATE_SAFETY_FACTOR * 100) / 100;
}

/**
 * Romanised Hindi / Urdu / Telugu … is translated with a small instruction model on Workers AI
 * (@cf/meta/llama-3.1-8b-instruct-fast; the fp8 model was retired by Cloudflare on 2026-11-20):
 * 4,119 Neurons per M input tokens, 34,868 per M output tokens.
 */
export const LLM_IN_NEURONS_PER_TOKEN = 4_119 / 1_000_000;
export const LLM_OUT_NEURONS_PER_TOKEN = 34_868 / 1_000_000;
/** Instruction text sent with every message (tokens). */
export const LLM_PROMPT_TOKENS = 90;
export function estimateLlmTranslationNeurons(text: string): { neurons: number; maxOutputTokens: number } {
  const tokens = estimateTokens(text);
  const maxOutputTokens = Math.min(600, Math.ceil(tokens * 2) + 40);
  const neurons = ((LLM_PROMPT_TOKENS + tokens) * LLM_IN_NEURONS_PER_TOKEN + maxOutputTokens * LLM_OUT_NEURONS_PER_TOKEN) * TRANSLATION_ESTIMATE_SAFETY_FACTOR;
  return { neurons: Math.ceil(neurons * 100) / 100, maxOutputTokens };
}
