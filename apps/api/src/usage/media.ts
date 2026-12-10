/**
 * Transcribing voice messages, only when someone presses "Transcribe" (pictures are only shown, never read).
 * Like translation, every call reserves Neurons in the usage guard first (daily limit and per-user
 * limit), so it pauses instead of running over the configured allowance. Part of the guarded
 * modules in usage/ (scripts/check-billing-safety.mjs).
 */
import { DEFAULT_PER_USER_DAILY_NEURONS } from '@icx/shared';
import type { AiBinding } from '../env';
import type { UsageGuard } from './guard';
import { looksLikeQuotaError, type TranslateOutcome } from './ai';

/** Speech-to-text for voice messages (~47 Neurons per audio minute). */
export const VOICE_MODEL = '@cf/openai/whisper-large-v3-turbo';

/** Conservative estimates (settled as the actual usage, since the models return no exact count). */
export function voiceNeurons(bytes: number): number {
  const minutes = Math.max(0.25, bytes / 480_000); // voice notes are ~64 kbit/s or less
  return Math.ceil(minutes * 50) + 5;
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function run<T>(
  ai: AiBinding | undefined,
  guard: UsageGuard,
  estimate: number,
  user: { userId: string; perUserDailyNeurons?: number },
  feature: 'voice',
  call: (ai: AiBinding) => Promise<T>,
): Promise<{ ok: true; value: T; neurons: number } | Exclude<TranslateOutcome, { status: 'translated' }>> {
  if (!ai) return { status: 'unavailable', reason: 'AI_BINDING_MISSING' };
  const reserved = await guard.reserve('ai_neurons', estimate, { userId: user.userId, userDailyLimit: user.perUserDailyNeurons ?? DEFAULT_PER_USER_DAILY_NEURONS });
  if (!reserved.ok) return { status: 'paused', reason: reserved.code, resetsAt: reserved.resetsAt };
  try {
    const value = await call(ai);
    await guard.settle(reserved.reservation, estimate, feature);
    return { ok: true, value, neurons: estimate };
  } catch (err) {
    if (looksLikeQuotaError(err)) {
      await guard.settle(reserved.reservation, estimate, feature);
      await guard.pause('ai_neurons', 'provider quota error');
      return { status: 'paused', reason: 'PROVIDER_QUOTA' };
    }
    await guard.release(reserved.reservation);
    return { status: 'unavailable', reason: 'PROVIDER_ERROR', detail: (err instanceof Error ? err.message : String(err)).slice(0, 200) };
  }
}

export async function transcribeVoice(
  ai: AiBinding | undefined,
  guard: UsageGuard,
  audio: Uint8Array,
  user: { userId: string; perUserDailyNeurons?: number },
): Promise<TranslateOutcome> {
  const r = await run(ai, guard, voiceNeurons(audio.length), user, 'voice', async (a) => {
    const out = (await a.run(VOICE_MODEL, { audio: toBase64(audio) })) as { text?: string };
    return out.text ?? '';
  });
  return 'ok' in r ? { status: 'translated', text: r.value.trim(), neurons: r.neurons } : r;
}
