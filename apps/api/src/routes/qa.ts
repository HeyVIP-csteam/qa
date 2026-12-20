import { businessDay, BUSINESS_UTC_OFFSET_HOURS } from '@icx/shared';
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireAuth, requirePermission } from '../auth/middleware';
import { auditStatement } from '../lib/audit';
import { latestRuleSet, runEngine } from '../qa/run';
import { autoReview } from '../qa/ai-review';
import { runFollowUps } from '../db/auto-update';
import { warmIcxCounts } from '../icx/counts';
import { presenceIfDue } from '../icx/presence';
import { verifyTriggerKey } from './icx';
import { processNotifications } from '../notify/sync';
import { loadSettings } from '../notify/settings';
import { dropStaleAsks, sendReminders } from '../notify/webhook';

/** The rule-based QA engine: run by the trigger Worker every minute, or by hand. */
export const qaRoutes = new Hono<AppEnv>();

qaRoutes.post('/run', async (c) => {
  await verifyTriggerKey(c);
  // Unfinished follow-up work after an update continues here, in small batches.
  try {
    await runFollowUps(c.env.DB);
  } catch {
    /* tried again next minute */
  }
  // Online status of agents (Agents & Teams), every 15 minutes.
  try {
    await presenceIfDue(c.env);
  } catch {
    /* tried again next run */
  }
  // Keep ICX Genie's chat counts of the last 7 days ready, so Reading check never waits for ICX.
  try {
    await warmIcxCounts(c.env);
  } catch {
    /* tried again next minute */
  }
  // Mistake notifications waiting (Telegram / Google Sheet), and retries.
  try {
    await processNotifications(c.env, { limit: 10 });
    const ns = await loadSettings(c.env.DB, c.env.PASSWORD_PEPPER);
    if (ns.enabled) await sendReminders(c.env, ns);
    await dropStaleAsks(c.env, ns);
  } catch {
    /* tried again next minute */
  }
  const engine = await runEngine(c.env);
  // Then the AI second opinion on one chat with findings (stops by itself near the daily AI limit).
  let aiReview: unknown = null;
  try {
    aiReview = await autoReview(c.env);
  } catch (e) {
    aiReview = { status: 'error', detail: String(e).slice(0, 200) };
  }
  return c.json({ ...engine, aiReview });
});

qaRoutes.get('/status', requireAuth, requirePermission('chats.view', 'sop.manage_rules', 'sop.approve_rules', 'integrations.manage'), async (c) => {
  const db = c.env.DB;
  // Checked since the start of today in GMT+8.
  const today = new Date(Date.parse(`${businessDay()}T00:00:00Z`) - BUSINESS_UTC_OFFSET_HOURS * 3_600_000).toISOString();
  const [pending, checkedToday, rs] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS n FROM chat_sessions WHERE qa_status = 'pending'`).first<{ n: number }>(),
    db.prepare(`SELECT COUNT(*) AS n FROM chat_sessions WHERE evaluated_at >= ?1`).bind(today).first<{ n: number }>(),
    latestRuleSet(db),
  ]);
  return c.json({
    pending: pending?.n ?? 0,
    checkedToday: checkedToday?.n ?? 0,
    ruleSet: rs ? { version: rs.version, ruleCount: rs.rules.length } : null,
  });
});

qaRoutes.post('/run-now', requireAuth, requirePermission('qa.reevaluate'), async (c) => {
  const r = await runEngine(c.env);
  await auditStatement(c, 'qa.engine_run_manual', 'qa_engine', null, { checked: r.checked }).run();
  return c.json(r);
});
