/**
 * Automatic database updates: after a new version is deployed, the first API request applies the
 * pending migrations (one D1 transaction each, same record as /setup) and any one-time follow-up
 * (rebuilding daily_stats). A brand-new, empty database is still set up from the /setup page.
 * If an update fails, requests answer DATABASE_UPDATE_FAILED with the reason instead of failing later.
 */
import { applyNextMigration, migrationStatus } from './migrate';
import { backfillUsernamesIfPending } from '../icx/usernames';
import { rebuildStatsIfPending } from '../qa/rebuild';
import { deleteBotChatsIfPending } from '../qa/delete-bot-chats';
import { recheckAllIfPending, recheckLivechatGreetingIfPending, recheckRulesIfPending } from '../qa/recheck-rules';
import { rereadMediaIfPending, rereadUnknownSendersIfPending, rereadMissingUsernamesIfPending, rereadSiblingsIfPending, queueSettleRereads, autoBackfillIfDue } from '../icx/sync';
import { publishRuleSet } from '../sop/publish';

let ready = false; // per isolate: checked once, then free
let running: Promise<void> | null = null;

export class DatabaseUpdateError extends Error {
  constructor(
    public migration: string,
    message: string,
  ) {
    super(message);
  }
}

export async function ensureDatabaseUpdated(db: D1Database): Promise<void> {
  if (ready) return;
  running ??= update(db).finally(() => {
    running = null;
  });
  await running;
}

async function update(db: D1Database) {
  let status = await migrationStatus(db);
  if (status.applied.length === 0) {
    ready = true; // not set up yet: /setup does the first install
    return;
  }
  let applied = 0;
  while (status.pending.length > 0) {
    const name = status.pending[0]!;
    try {
      await applyNextMigration(db);
      applied++;
    } catch (e) {
      // Another request may have applied it at the same moment: only fail if it is still pending.
      status = await migrationStatus(db);
      if (status.pending.includes(name)) throw new DatabaseUpdateError(name, (e as Error).message.slice(0, 300));
      continue;
    }
    status = await migrationStatus(db);
  }
  if (applied > 0) await publishRuleSet(db, null);
  ready = true;
}

/**
 * One-time follow-ups after an update (rebuild stats, fill usernames, re-check chats, re-read media).
 * They run in the background (after the response, and on every trigger run), never while a page
 * waits: one run at a time, re-checking chats in small batches until done.
 */
export async function runFollowUps(db: D1Database): Promise<void> {
  const now = Date.now();
  const lock = await db.prepare(`SELECT value FROM icx_state WHERE key = 'followups_lock'`).first<{ value: string }>();
  if (lock && now - Number(lock.value) < 90_000) return;
  await db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('followups_lock', ?1)`).bind(String(now)).run();
  try {
    await rebuildStatsIfPending(db);
    await backfillUsernamesIfPending(db);
    await recheckRulesIfPending(db);
    await recheckLivechatGreetingIfPending(db);
    await recheckAllIfPending(db);
    await deleteBotChatsIfPending(db);
    await rereadMediaIfPending(db);
    await rereadUnknownSendersIfPending(db);
    await rereadMissingUsernamesIfPending(db);
    await rereadSiblingsIfPending(db);
    await queueSettleRereads(db);
    await autoBackfillIfDue(db);
  } finally {
    await db.prepare(`DELETE FROM icx_state WHERE key = 'followups_lock'`).run();
  }
}

/** For tests. */
export function resetAutoUpdate() {
  ready = false;
  running = null;
}
