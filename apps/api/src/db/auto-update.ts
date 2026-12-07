/**
 * Automatic database updates: after a new version is deployed, the first API request applies the
 * pending migrations (one D1 transaction each, same record as /setup) and any one-time follow-up
 * (rebuilding daily_stats). A brand-new, empty database is still set up from the /setup page.
 * If an update fails, requests answer DATABASE_UPDATE_FAILED with the reason instead of failing later.
 */
import { applyNextMigration, migrationStatus } from './migrate';
import { backfillUsernamesIfPending } from '../icx/usernames';
import { rebuildStatsIfPending } from '../qa/rebuild';
import { recheckRulesIfPending } from '../qa/recheck-rules';
import { rereadMediaIfPending } from '../icx/sync';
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
  await rebuildStatsIfPending(db);
  await backfillUsernamesIfPending(db);
  await recheckRulesIfPending(db);
  await rereadMediaIfPending(db);
  ready = true;
}

/** For tests. */
export function resetAutoUpdate() {
  ready = false;
  running = null;
}
