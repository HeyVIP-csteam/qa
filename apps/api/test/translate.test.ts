import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage } from '@icx/shared';
import { insertSessionStatement, seedTeamAndAgent } from './fixtures';
import { loginAs, req } from './auth-helpers';

const calls: { text?: string; source_lang?: string; target_lang?: string; messages?: { role: string; content: string }[] }[] = [];
let mode: 'ok' | 'quota' = 'ok';
const AI = {
  async run(_model: string, input: Record<string, unknown>) {
    calls.push(input as never);
    if (mode === 'quota') throw new Error('3036: Account limited: daily free allocation of 10,000 neurons exceeded');
    if (input.messages) return { response: 'Translation: "Brother, the money has not come"', usage: { prompt_tokens: 110, completion_tokens: 9 } };
    // A real translation is in the target language.
    return { translated_text: input.target_lang === 'zh' ? `[zh] 译文 ${String(input.text).length}` : `[${input.target_lang}] Translated text of ${String(input.text).length} characters` };
  },
};
const withAi = { ...env, AI };

const m = (seq: number, sender: ChatMessage['sender'], content: string): ChatMessage => ({ seq, sender, senderName: sender, content, sentAt: new Date(Date.UTC(2026, 11, 1, 1, 0, seq)).toISOString() });

beforeAll(async () => {
  await seedTeamAndAgent('tr');
  const long = Array.from({ length: 30 }, (_, i) => m(i + 1, i % 2 ? 'agent' : 'customer', `退款什么时候到账？第${i + 1}次`));
  await env.DB.batch([
    await insertSessionStatement({
      id: 'tr-1',
      externalId: 'TR-1',
      agentId: 'agent-tr',
      messages: [m(1, 'customer', 'मेरा पैसा अभी तक नहीं आया'), m(2, 'agent', 'Please share your UTR number.'), m(3, 'customer', '[image]'), m(4, 'agent', '您好，请稍等'), m(5, 'customer', 'Bhai paisa nahi aaya')],
    }),
    await insertSessionStatement({ id: 'tr-2', externalId: 'TR-2', agentId: 'agent-tr', messages: long }),
  ]);
});
beforeEach(async () => {
  calls.length = 0;
  mode = 'ok';
  await env.DB.batch([env.DB.prepare(`DELETE FROM usage_counters`), env.DB.prepare(`DELETE FROM usage_user_daily`), env.DB.prepare(`DELETE FROM translations`)]);
});

describe('chat translation', () => {
  it('translates only what is needed, stores it, and the second request costs nothing', async () => {
    const { cookie } = await loginAs('qa_reviewer');
    const r = (await (await req(cookie, '/api/chats/tr-1/translate', { method: 'POST', json: { target: 'english' }, env: withAi })).json()) as {
      status: string;
      translations: Record<string, string>;
      skipped: Record<string, string>;
    };
    expect(r.status).toBe('done');
    expect(Object.keys(r.translations).sort()).toEqual(['1', '4', '5']);
    expect(r.skipped).toEqual({ '2': 'same_language', '3': 'no_text' });
    expect(calls.map((c) => (c.messages ? 'llm' : `${c.source_lang}>${c.target_lang}`))).toEqual(['hi>en', 'zh>en', 'llm']);
    // romanised Hindi went to the instruction model; its wrapping was cleaned off
    expect(r.translations['5']).toBe('Brother, the money has not come');
    expect(calls[2]!.messages![0]!.content).toContain('into English');
    expect(calls[2]!.messages![1]!.content).toBe('Translate into English:\n\nBhai paisa nahi aaya');
    const used = await env.DB.prepare(`SELECT used FROM usage_counters WHERE metric = 'ai_neurons'`).first<{ used: number }>();
    expect(used!.used).toBeGreaterThan(0);

    calls.length = 0;
    const again = (await (await req(cookie, '/api/chats/tr-1/translate', { method: 'POST', json: { target: 'english' }, env: withAi })).json()) as { status: string; translatedNow: number };
    expect(again).toMatchObject({ status: 'done', translatedNow: 0 });
    expect(calls).toHaveLength(0);
    const cached = (await (await req(cookie, '/api/chats/tr-1/translation?target=english')).json()) as { translations: Record<string, string>; remaining: number };
    expect(cached.remaining).toBe(0);
    expect(cached.translations['1']).toContain('[en]');
    // original content untouched
    const orig = await env.DB.prepare(`SELECT messages_json FROM chat_sessions WHERE id = 'tr-1'`).first<{ messages_json: string }>();
    expect(orig!.messages_json).toContain('मेरा पैसा');
  });

  it('translates long chats in batches', async () => {
    const { cookie } = await loginAs('qa_reviewer');
    const post = async () => (await (await req(cookie, '/api/chats/tr-2/translate', { method: 'POST', json: { target: 'english' }, env: withAi })).json()) as { status: string; remaining: number; translatedNow: number };
    expect(await post()).toMatchObject({ status: 'partial', translatedNow: 12, remaining: 18 });
    expect(await post()).toMatchObject({ status: 'partial', remaining: 6 });
    expect(await post()).toMatchObject({ status: 'done', remaining: 0 });
    const row = await env.DB.prepare(`SELECT translated_json FROM translations WHERE session_id = 'tr-2'`).first<{ translated_json: string }>();
    expect(Object.keys(JSON.parse(row!.translated_json))).toHaveLength(30);
  });

  it('pauses at the per-user limit and at the daily safety limit, never falling back', async () => {
    const { cookie } = await loginAs('qa_reviewer');
    await env.DB.prepare(`INSERT OR REPLACE INTO app_settings (key, value_json) VALUES ('translation', '{"defaultTargetLang":"english","perUserDailyNeurons":1}')`).run();
    const r1 = (await (await req(cookie, '/api/chats/tr-2/translate', { method: 'POST', json: {}, env: withAi })).json()) as { status: string; reason: string };
    expect(r1).toMatchObject({ status: 'paused', reason: 'USER_LIMIT_REACHED' });
    await env.DB.prepare(`DELETE FROM app_settings WHERE key = 'translation'`).run();

    mode = 'quota';
    const r2 = (await (await req(cookie, '/api/chats/tr-2/translate', { method: 'POST', json: {}, env: withAi })).json()) as { status: string; reason: string };
    expect(r2).toMatchObject({ status: 'paused', reason: 'PROVIDER_QUOTA' });
    const paused = await env.DB.prepare(`SELECT paused_at FROM usage_counters WHERE metric = 'ai_neurons'`).first<{ paused_at: string | null }>();
    expect(paused!.paused_at).not.toBeNull();
    mode = 'ok';
    calls.length = 0;
    const r3 = (await (await req(cookie, '/api/chats/tr-2/translate', { method: 'POST', json: {}, env: withAi })).json()) as { status: string };
    expect(r3.status).toBe('paused');
    expect(calls).toHaveLength(0); // no AI call at all while paused
  });

  it('reports unavailable without the AI binding; needs chats.translate; respects team scope', async () => {
    const { cookie } = await loginAs('qa_reviewer');
    expect(await (await req(cookie, '/api/chats/tr-1/translate', { method: 'POST', json: {} })).json()).toMatchObject({ status: 'unavailable', reason: 'AI_BINDING_MISSING' });
    const viewer = await loginAs('viewer');
    expect((await req(viewer.cookie, '/api/chats/tr-1/translate', { method: 'POST', json: {}, env: withAi })).status).toBe(403);
    await seedTeamAndAgent('other');
    const other = await loginAs('team_leader', { teamId: 'team-other' });
    expect((await req(other.cookie, '/api/chats/tr-1/translate', { method: 'POST', json: {}, env: withAi })).status).toBe(404);
  });
});

describe('instruction model answers in the wrong language', () => {
  it('asks once more, and fails instead of storing romanised Hindi as English', async () => {
    const { isInLanguage } = await import('../src/usage/ai');
    expect(isInLanguage('Namaste player! Aapka swagat hai. Aaj main aapko kaise madad kar sakta hoon?', 'en')).toBe(false);
    expect(isInLanguage('Welcome, player! How can I help you today?', 'en')).toBe(true);
    expect(isInLanguage('欢迎，玩家！', 'zh')).toBe(true);
  });
});

describe('translate one message on request', () => {
  it('translates a message the automatic check took for English', async () => {
    const { cookie } = await loginAs('qa_reviewer');
    calls.length = 0;
    const r = (await (await req(cookie, '/api/chats/tr-1/translate', { method: 'POST', json: { target: 'english', seq: 2 }, env: withAi })).json()) as { translations: Record<string, string> };
    expect(calls).toHaveLength(1);
    expect(calls[0]!.messages![1]!.content).toContain('Please share your UTR number.');
    expect(r.translations['2']).toBe('Brother, the money has not come');
  });
});

describe('broken translations', () => {
  it('spots a translation that loops', async () => {
    const { looksBroken, textForModel } = await import('../src/usage/ai');
    expect(looksBroken('“Thank you Crickex! 😊😊😊😊😊😊😊😊😊😊😊 ♡♡♡♡♡♡♡♡♡♡♡♡', 'ಪ್ರಿಯ ಆಟಗಾರರೇ, Crickex ಆನ್‌ಲೈನ್ ಗ್ರಾಹಕ ಸೇವೆಗೆ ಸ್ವಾಗತ!')).toBe(true);
    expect(looksBroken('Remember, player! After you request a withdrawal it can take 4 to 24 hours.', 'x'.repeat(60))).toBe(false);
    expect(textForModel('👋 Dear player 😊🍀 welcome!')).toBe('Dear player welcome!');
  });
});

describe('reading pictures and voice messages (on request)', () => {
  it('only reads links that are in the chat', async () => {
    const { cookie } = await loginAs('qa_manager');
    const r = await req(cookie, '/api/chats/tr-1/media-text', { method: 'POST', json: { url: 'https://evil.test/x.png', kind: 'image' } });
    expect(r.status).toBe(404);
    expect(((await r.json()) as { error: string }).error).toBe('MEDIA_NOT_IN_CHAT');
  });

  it('reads a picture and a voice message through the usage guard', async () => {
    const { readPicture, transcribeVoice, PICTURE_MODEL, VOICE_MODEL } = await import('../src/usage/media');
    const { UsageGuard } = await import('../src/usage/guard');
    const seen: string[] = [];
    const ai = {
      async run(model: string, input: Record<string, unknown>) {
        seen.push(model);
        if (model === VOICE_MODEL) return { text: 'mera withdrawal pending hai' };
        expect(JSON.stringify(input)).toContain('data:image/png;base64,');
        return { response: 'Withdrawal ID 12345\nStatus: Pending\nSummary: withdrawal record, status pending' };
      },
    };
    const guard = new UsageGuard(env.DB);
    const pic = await readPicture(ai, guard, { bytes: new Uint8Array([137, 80, 78, 71]), mime: 'image/png' }, { userId: 'u1' });
    expect(pic).toMatchObject({ status: 'translated', text: expect.stringContaining('Status: Pending') });
    const voice = await transcribeVoice(ai, guard, new Uint8Array(1000), { userId: 'u1' });
    expect(voice).toMatchObject({ status: 'translated', text: 'mera withdrawal pending hai' });
    expect(seen).toEqual([PICTURE_MODEL, VOICE_MODEL]);
    mode = 'quota';
    const paused = await readPicture({ run: async () => { throw new Error('3036: daily neurons exceeded'); } }, guard, { bytes: new Uint8Array(4), mime: 'image/png' }, { userId: 'u1' });
    expect(paused.status).toBe('paused');
  });
});
