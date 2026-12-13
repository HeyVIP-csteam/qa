import { Hono } from 'hono';
import { z } from 'zod';
import {
  DEFAULT_PER_USER_DAILY_NEURONS,
  DEFAULT_QA_THRESHOLDS,
  USAGE_DEFINITIONS,
  USAGE_METRICS,
  validateQaThresholds,
  validateUsageLimit,
  type QaThresholds,
  type UsageLimitSetting,
  type UsageMetric,
} from '@icx/shared';
import type { AppEnv } from '../env';
import { requireAuth, requirePermission } from '../auth/middleware';
import { auditStatement } from '../lib/audit';
import { HttpError, body } from '../lib/http';
import { UsageGuard } from '../usage/guard';

export const settingsRoutes = new Hono<AppEnv>();
settingsRoutes.use('*', requireAuth);

/** Translation is only into English or Chinese. */
export const TRANSLATION_TARGETS = ['english', 'chinese'] as const;

export interface TranslationSettings {
  defaultTargetLang: (typeof TRANSLATION_TARGETS)[number];
  perUserDailyNeurons: number;
}

async function readSetting<T>(db: D1Database, key: string, fallback: T): Promise<T> {
  const row = await db.prepare(`SELECT value_json FROM app_settings WHERE key = ?1`).bind(key).first<{ value_json: string }>();
  if (!row) return fallback;
  try {
    return { ...fallback, ...(JSON.parse(row.value_json) as Partial<T>) };
  } catch {
    return fallback;
  }
}

export async function getQaThresholds(db: D1Database): Promise<QaThresholds> {
  const t = await readSetting(db, 'qa_thresholds', DEFAULT_QA_THRESHOLDS);
  return validateQaThresholds(t) === null ? t : DEFAULT_QA_THRESHOLDS;
}

export async function getTranslationSettings(db: D1Database): Promise<TranslationSettings> {
  const t = await readSetting<TranslationSettings>(db, 'translation', {
    defaultTargetLang: 'english',
    perUserDailyNeurons: DEFAULT_PER_USER_DAILY_NEURONS,
  });
  if (!TRANSLATION_TARGETS.includes(t.defaultTargetLang)) t.defaultTargetLang = 'english';
  return t;
}

export interface AiReviewSettings {
  /** Review chats with findings automatically (one a minute). */
  auto: boolean;
  /** At most this many Neurons a day for the automatic review. */
  autoDailyNeurons: number;
}
export async function getAiReviewSettings(db: D1Database): Promise<AiReviewSettings> {
  const s = await readSetting<AiReviewSettings>(db, 'ai_review', { auto: false, autoDailyNeurons: 2000 });
  return { auto: s.auto === true, autoDailyNeurons: Number.isFinite(s.autoDailyNeurons) ? Math.max(0, s.autoDailyNeurons) : 2000 };
}

function writeSetting(c: Parameters<typeof auditStatement>[0], key: string, before: unknown, after: unknown) {
  const user = c.get('user');
  return c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO app_settings (key, value_json, updated_by, updated_at) VALUES (?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    ).bind(key, JSON.stringify(after), user?.id ?? null),
    auditStatement(c, 'settings.updated', 'setting', key, { before, after }),
  ]);
}

settingsRoutes.get('/', requirePermission('settings.usage_limits', 'settings.qa_thresholds', 'usage.view'), async (c) => {
  const guard = new UsageGuard(c.env.DB);
  return c.json({
    usageLimits: await guard.limits(),
    usageDefinitions: USAGE_DEFINITIONS,
    qaThresholds: await getQaThresholds(c.env.DB),
    translation: await getTranslationSettings(c.env.DB),
    translationTargets: TRANSLATION_TARGETS,
  });
});

const limitSchema = z.object({ warn: z.number().nonnegative(), pause: z.number().positive().nullable() });

settingsRoutes.put('/usage-limits', requirePermission('settings.usage_limits'), async (c) => {
  const input = await body(c, z.partialRecord(z.enum(USAGE_METRICS), limitSchema));
  const guard = new UsageGuard(c.env.DB);
  const current = await guard.limits();
  const next: Record<UsageMetric, UsageLimitSetting> = { ...current };
  const errors: { metric: string; message: string }[] = [];
  const planRow = await c.env.DB.prepare(`SELECT value_json FROM app_settings WHERE key = 'cloudflare_plan'`).first<{ value_json: string }>();
  const plan = planRow?.value_json === '"paid"' ? 'paid' : 'free';
  for (const [metric, setting] of Object.entries(input) as [UsageMetric, UsageLimitSetting][]) {
    const problem = validateUsageLimit(metric, setting, plan);
    if (problem) errors.push({ metric, message: problem });
    else next[metric] = setting;
  }
  if (errors.length) throw new HttpError(422, 'INVALID_USAGE_LIMITS', errors);
  // The per-user translation cap must stay inside the global daily translation limit.
  const tr = await getTranslationSettings(c.env.DB);
  if (next.ai_neurons.pause !== null && tr.perUserDailyNeurons > next.ai_neurons.pause) {
    throw new HttpError(422, 'INVALID_USAGE_LIMITS', [
      { metric: 'ai_neurons', message: `Lower the per-user translation limit (${tr.perUserDailyNeurons}) first.` },
    ]);
  }
  await writeSetting(c, 'usage_limits', current, next);
  return c.json({ usageLimits: next });
});

settingsRoutes.put('/qa-thresholds', requirePermission('settings.qa_thresholds'), async (c) => {
  const input = await body(
    c,
    z.object({
      failOnConfirmedCritical: z.boolean(),
      failMajorCount: z.number().int(),
      reviewConfidenceBelow: z.number(),
      deductions: z.object({ critical: z.number(), major: z.number(), minor: z.number(), opportunity_for_improvement: z.number() }),
      passSampleRate: z.number(),
      repeatMistakeThreshold: z.number().int(),
    }),
  );
  const problem = validateQaThresholds(input);
  if (problem) throw new HttpError(422, 'INVALID_QA_THRESHOLDS', [{ message: problem }]);
  await writeSetting(c, 'qa_thresholds', await getQaThresholds(c.env.DB), input);
  return c.json({ qaThresholds: input });
});

settingsRoutes.put('/translation', requirePermission('settings.usage_limits'), async (c) => {
  const input = await body(
    c,
    z.object({ defaultTargetLang: z.enum(TRANSLATION_TARGETS), perUserDailyNeurons: z.number().int().min(0) }),
  );
  const limits = await new UsageGuard(c.env.DB).limits();
  const max = limits.ai_neurons.pause ?? USAGE_DEFINITIONS.ai_neurons.freeAllowance;
  if (input.perUserDailyNeurons > max) {
    throw new HttpError(422, 'INVALID_TRANSLATION_SETTINGS', [{ message: `Per-user limit cannot exceed the daily limit (${max}).` }]);
  }
  await writeSetting(c, 'translation', await getTranslationSettings(c.env.DB), input);
  return c.json({ translation: input });
});

settingsRoutes.get('/ai-review', requirePermission('usage.view', 'settings.usage_limits'), async (c) => c.json({ aiReview: await getAiReviewSettings(c.env.DB) }));

settingsRoutes.put('/ai-review', requirePermission('settings.usage_limits'), async (c) => {
  const input = await body(c, z.object({ auto: z.boolean(), autoDailyNeurons: z.number().int().min(0) }));
  const limits = await new UsageGuard(c.env.DB).limits();
  const max = limits.ai_neurons.pause ?? USAGE_DEFINITIONS.ai_neurons.freeAllowance;
  if (input.autoDailyNeurons > max) throw new HttpError(422, 'INVALID_AI_REVIEW_SETTINGS', [{ message: `Cannot be more than the daily limit (${max}).` }]);
  await writeSetting(c, 'ai_review', await getAiReviewSettings(c.env.DB), input);
  return c.json({ aiReview: input });
});

/** Lift a pause before the period resets (still bounded by the thresholds). */
settingsRoutes.post('/usage/:metric/resume', requirePermission('settings.usage_limits'), async (c) => {
  const metric = z.enum(USAGE_METRICS).parse(c.req.param('metric'));
  await new UsageGuard(c.env.DB).resume(metric);
  await auditStatement(c, 'usage.resumed', 'usage', metric).run();
  return c.json({ ok: true });
});
