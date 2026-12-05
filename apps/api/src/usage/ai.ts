import { DEFAULT_PER_USER_DAILY_NEURONS, estimateTranslationNeurons } from '@icx/shared';
import type { AiBinding } from '../env';
import type { UsageGuard } from './guard';

/**
 * The ONLY place in the codebase allowed to call Workers AI (enforced by scripts/check-billing-safety.mjs).
 * Translation uses Cloudflare's free daily Neurons. When the configured limit is reached, translation pauses.
 * There is deliberately no fallback to any other translation provider.
 */
export const TRANSLATION_MODEL = '@cf/meta/m2m100-1.2b';

export type TranslateOutcome =
  | { status: 'translated'; text: string; neurons: number }
  | { status: 'paused'; reason: 'USAGE_LIMIT_REACHED' | 'USER_LIMIT_REACHED' | 'PROVIDER_QUOTA'; resetsAt?: string }
  | { status: 'unavailable'; reason: 'AI_BINDING_MISSING' | 'PROVIDER_ERROR' };

export interface TranslateParams {
  text: string;
  sourceLang: string;
  targetLang: string;
  userId: string;
  perUserDailyNeurons?: number;
}

function looksLikeQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /neuron|quota|limit|429|exceeded|capacity/i.test(msg);
}

export async function guardedTranslate(
  ai: AiBinding | undefined,
  guard: UsageGuard,
  p: TranslateParams,
): Promise<TranslateOutcome> {
  if (!ai) return { status: 'unavailable', reason: 'AI_BINDING_MISSING' };
  const estimate = estimateTranslationNeurons(p.text);

  const reserved = await guard.reserve('ai_neurons', estimate, {
    userId: p.userId,
    userDailyLimit: p.perUserDailyNeurons ?? DEFAULT_PER_USER_DAILY_NEURONS,
  });
  if (!reserved.ok) return { status: 'paused', reason: reserved.code, resetsAt: reserved.resetsAt };

  try {
    const out = (await ai.run(TRANSLATION_MODEL, {
      text: p.text,
      source_lang: p.sourceLang,
      target_lang: p.targetLang,
    })) as { translated_text?: string };
    // Workers AI does not return token counts for this model; keep the (conservative) estimate as usage.
    await guard.settle(reserved.reservation, estimate);
    return { status: 'translated', text: out.translated_text ?? '', neurons: estimate };
  } catch (err) {
    if (looksLikeQuotaError(err)) {
      // Cloudflare says the allowance is gone: count it as used and pause for the rest of the day.
      await guard.settle(reserved.reservation, estimate);
      await guard.pause('ai_neurons', 'provider quota error');
      return { status: 'paused', reason: 'PROVIDER_QUOTA' };
    }
    await guard.release(reserved.reservation);
    return { status: 'unavailable', reason: 'PROVIDER_ERROR' };
  }
}
