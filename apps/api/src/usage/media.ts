/**
 * Reading pictures and voice messages, only when someone presses "Read text" / "Transcribe".
 * Like translation, every call reserves Neurons in the usage guard first (daily limit and per-user
 * limit), so it pauses instead of running over the configured allowance. Part of the guarded
 * modules in usage/ (scripts/check-billing-safety.mjs).
 */
import { DEFAULT_PER_USER_DAILY_NEURONS } from '@icx/shared';
import type { AiBinding } from '../env';
import type { UsageGuard } from './guard';
import { looksLikeQuotaError, type TranslateOutcome } from './ai';

/** Vision model for pictures (no licence prompt needed). */
export const PICTURE_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
/** Speech-to-text for voice messages (~47 Neurons per audio minute). */
export const VOICE_MODEL = '@cf/openai/whisper-large-v3-turbo';

/** Conservative estimates (settled as the actual usage, since the models return no exact count). */
const PICTURE_NEURONS = 120; // ~2,000 image tokens in + ~500 tokens out
export function voiceNeurons(bytes: number): number {
  const minutes = Math.max(0.25, bytes / 480_000); // voice notes are ~64 kbit/s or less
  return Math.ceil(minutes * 50) + 5;
}

const PICTURE_PROMPT =
  'You are helping a customer-service QA reviewer. Read ALL text in this picture exactly as written: keep numbers, IDs, amounts, dates, times and statuses as they are. ' +
  'Write it line by line. Then add one last line starting with "Summary:" that says in plain English what the picture shows (e.g. "withdrawal record, status pending"). ' +
  'If there is no text, only write the Summary line. Do not add anything else.';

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
  feature: 'picture' | 'voice',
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

export async function readPicture(
  ai: AiBinding | undefined,
  guard: UsageGuard,
  img: { bytes: Uint8Array; mime: string },
  user: { userId: string; perUserDailyNeurons?: number },
): Promise<TranslateOutcome> {
  const dataUrl = `data:${img.mime};base64,${toBase64(img.bytes)}`;
  const r = await run(ai, guard, PICTURE_NEURONS, user, 'picture', async (a) => {
    const out = (await a.run(PICTURE_MODEL, {
      messages: [{ role: 'user', content: [{ type: 'text', text: PICTURE_PROMPT }, { type: 'image_url', image_url: { url: dataUrl } }] }],
      max_tokens: 600,
      temperature: 0,
    })) as { response?: string | { text?: string } };
    return typeof out.response === 'string' ? out.response : (out.response?.text ?? '');
  });
  return 'ok' in r ? { status: 'translated', text: r.value.trim(), neurons: r.neurons } : r;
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
