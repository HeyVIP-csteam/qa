/**
 * AI review of a chat's findings (second opinion for the human reviewer). Like translation, the call
 * first reserves Neurons in the usage guard; at the daily limit it pauses, and nothing is billed.
 * Part of the guarded modules in usage/ (scripts/check-billing-safety.mjs).
 */
import {
  DEFAULT_PER_USER_DAILY_NEURONS,
  REVIEW_IN_NEURONS_PER_TOKEN,
  REVIEW_MAX_OUTPUT_TOKENS,
  REVIEW_MODEL,
  REVIEW_OUT_NEURONS_PER_TOKEN,
  estimateReviewNeurons,
} from '@icx/shared';
import type { AiBinding } from '../env';
import type { UsageGuard } from './guard';
import { looksLikeQuotaError, type TranslateOutcome } from './ai';

export type ReviewOutcome = TranslateOutcome;

/**
 * Run one review. `user` is the person who pressed "AI review" (per-user daily cap applies);
 * null for the automatic review, which instead keeps `keepFree` Neurons of the day for translation.
 */
export async function guardedReview(
  ai: AiBinding | undefined,
  guard: UsageGuard,
  prompt: { system: string; user: string },
  user: { userId: string; perUserDailyNeurons?: number } | null,
  keepFree = 0,
): Promise<ReviewOutcome> {
  if (!ai) return { status: 'unavailable', reason: 'AI_BINDING_MISSING' };
  const estimate = estimateReviewNeurons(prompt.system.length + prompt.user.length);
  if (!user && !(await guard.canUse('ai_neurons', estimate + keepFree))) return { status: 'paused', reason: 'USAGE_LIMIT_REACHED' };
  const reserved = await guard.reserve('ai_neurons', estimate, user ? { userId: user.userId, userDailyLimit: user.perUserDailyNeurons ?? DEFAULT_PER_USER_DAILY_NEURONS } : {});
  if (!reserved.ok) return { status: 'paused', reason: reserved.code, resetsAt: reserved.resetsAt };
  try {
    const out = (await ai.run(REVIEW_MODEL, {
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      max_tokens: REVIEW_MAX_OUTPUT_TOKENS,
      temperature: 0.1,
    })) as { response?: unknown; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    const used =
      out.usage?.prompt_tokens != null && out.usage?.completion_tokens != null
        ? Math.ceil((out.usage.prompt_tokens * REVIEW_IN_NEURONS_PER_TOKEN + out.usage.completion_tokens * REVIEW_OUT_NEURONS_PER_TOKEN) * 1.05 * 100) / 100
        : estimate;
    await guard.settle(reserved.reservation, used, user ? 'ai_review' : 'ai_review_auto');
    const text = typeof out.response === 'string' ? out.response : JSON.stringify(out.response ?? '');
    return { status: 'translated', text, neurons: used };
  } catch (err) {
    if (looksLikeQuotaError(err)) {
      await guard.settle(reserved.reservation, estimate, user ? 'ai_review' : 'ai_review_auto');
      await guard.pause('ai_neurons', 'provider quota error');
      return { status: 'paused', reason: 'PROVIDER_QUOTA' };
    }
    await guard.release(reserved.reservation);
    return { status: 'unavailable', reason: 'PROVIDER_ERROR', detail: (err instanceof Error ? err.message : String(err)).slice(0, 200) };
  }
}
