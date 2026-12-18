import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { loadSettings } from '../notify/settings';
import { handleUpdate, type TgUpdate } from '../notify/webhook';

/**
 * Telegram calls this for the QA bot (Notifications → Telegram buttons → Connect). No sign-in: the request must
 * carry the secret given to Telegram when connecting. Always answers 200 so Telegram does not resend.
 */
export const tgHookRoutes = new Hono<AppEnv>();

tgHookRoutes.post('/webhook', async (c) => {
  const s = await loadSettings(c.env.DB, c.env.PASSWORD_PEPPER);
  const got = c.req.header('x-telegram-bot-api-secret-token') ?? '';
  if (!s.tgSecret || !s.tgConnected || got.length !== s.tgSecret.length || got !== s.tgSecret) return c.json({ ok: false }, 401);
  let update: TgUpdate;
  try {
    update = await c.req.json<TgUpdate>();
  } catch {
    return c.json({ ok: true });
  }
  const background = (p: Promise<unknown>) => {
    try {
      c.executionCtx.waitUntil(p);
    } catch {
      void p;
    }
  };
  try {
    await handleUpdate(c.env, update, { background });
  } catch (e) {
    console.error('telegram update failed', (e as Error).message);
  }
  return c.json({ ok: true });
});
