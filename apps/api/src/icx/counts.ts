/**
 * Reading check: how many chats ICX Genie itself counted per day and currency (Data Center →
 * Conversation Report), next to what the QA system read. ICX keeps adding to a day's report for a
 * while after it ends, so a day is asked again (today every 15 min, earlier days every hour) until
 * it was asked 3 days after it ended; then it is kept. At most MAX_REQUESTS ICX requests per call,
 * so opening the report never strains the Genie account.
 */
import type { Env } from '../env';
import { businessDay } from '@icx/shared';
import { IcxClient, IcxError, type FetchFn } from './client';
import { getReaderConfig } from './config';

const REFRESH_TODAY_MS = 15 * 60_000;
const REFRESH_PAST_MS = 60 * 60_000;
/** A day's ICX count is final once asked this long after the day ended (GMT+8 midnight). */
const FINAL_AFTER_MS = 3 * 86_400_000;
const MAX_REQUESTS = 24;

export interface IcxDayCount {
  date: string;
  workspace: string;
  total: number;
  agent: number;
  bot: number;
  fetchedAt: string;
}

export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`) && out.length < 400; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Which (day, currency) pairs are missing from the cache or out of date. */
function staleOf(have: Map<string, IcxDayCount>, days: string[], wss: { key: string; id: string }[]) {
  const today = businessDay();
  const now = Date.now();
  // The day ends at GMT+8 midnight = 16:00 UTC of the same date.
  const isFinal = (r: IcxDayCount) => Date.parse(r.fetchedAt) > Date.parse(`${r.date}T00:00:00Z`) + 16 * 3_600_000 + FINAL_AFTER_MS;
  const todo: { day: string; ws: { key: string; id: string } }[] = [];
  for (const day of [...days].sort().reverse()) {
    if (day > today) continue;
    for (const ws of wss) {
      const r = have.get(`${day}|${ws.key}`);
      if (!r || (!isFinal(r) && now - Date.parse(r.fetchedAt) > (day === today ? REFRESH_TODAY_MS : REFRESH_PAST_MS))) todo.push({ day, ws });
    }
  }
  return todo;
}

async function cached(db: D1Database, days: string[], keys: string[]) {
  const { results } = await db
    .prepare(
      `SELECT date, workspace_key AS workspace, total, agent, bot, fetched_at AS fetchedAt FROM icx_daily_counts
        WHERE date IN (SELECT value FROM json_each(?1)) AND workspace_key IN (SELECT value FROM json_each(?2))`,
    )
    .bind(JSON.stringify(days), JSON.stringify(keys))
    .all<IcxDayCount>();
  return new Map(results.map((r) => [`${r.date}|${r.workspace}`, r]));
}

/**
 * The stored ICX counts only (never waits for ICX), plus how many day/currency pairs are missing or
 * out of date; those are fetched in the background (refreshIcxCounts) and by the trigger run.
 */
export async function cachedIcxCounts(db: D1Database, days: string[], workspaceKeys: string[]): Promise<{ counts: IcxDayCount[]; stale: number; error: string | null }> {
  const cfg = await getReaderConfig(db);
  const wss = cfg.workspaces.filter((w) => workspaceKeys.includes(w.key));
  const [have, err] = await Promise.all([cached(db, days, wss.map((w) => w.key)), db.prepare(`SELECT value FROM icx_state WHERE key = 'icx_counts_error'`).first<{ value: string }>()]);
  return { counts: [...have.values()], stale: staleOf(have, days, wss).length, error: err?.value ?? null };
}

/** Ask ICX for missing / out-of-date days (newest first), at most `max` requests, and store them. */
export async function refreshIcxCounts(env: Env, days: string[], workspaceKeys: string[], opts: { fetch?: FetchFn; max?: number } = {}) {
  return icxCounts(env, days, workspaceKeys, opts);
}

/** Trigger run: keep the last 7 days of every currency ready in the cache (a few ICX requests a run). */
export async function warmIcxCounts(env: Env): Promise<void> {
  const cfg = await getReaderConfig(env.DB);
  const today = businessDay();
  const days = daysBetween(new Date(Date.parse(`${today}T00:00:00Z`) - 6 * 86_400_000).toISOString().slice(0, 10), today);
  const keys = cfg.workspaces.filter((w) => w.enabled !== false).map((w) => w.key);
  const have = await cached(env.DB, days, keys);
  if (staleOf(have, days, cfg.workspaces.filter((w) => keys.includes(w.key))).length) await icxCounts(env, days, keys, { max: 4 });
}

/** Cached ICX counts for the days and currencies, asking ICX for missing or stale ones. */
export async function icxCounts(
  env: Env,
  days: string[],
  workspaceKeys: string[],
  opts: { fetch?: FetchFn; max?: number } = {},
): Promise<{ counts: IcxDayCount[]; errors: string[]; pending: number }> {
  const db = env.DB;
  const cfg = await getReaderConfig(db);
  const wss = cfg.workspaces.filter((w) => workspaceKeys.includes(w.key));
  const have = await cached(db, days, wss.map((w) => w.key));
  const todo = staleOf(have, days, wss);
  const errors: string[] = [];
  const max = opts.max ?? MAX_REQUESTS;
  const asked = todo.slice(0, max);
  if (asked.length) {
    // Shared with the background refresh and the trigger: one ICX question per day/currency at a time.
    const lock = await db.prepare(`SELECT value FROM icx_state WHERE key = 'icx_counts_lock'`).first<{ value: string }>();
    if (lock && Date.now() - Number(lock.value) < 60_000) return { counts: [...have.values()], errors: [], pending: todo.length };
    await db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('icx_counts_lock', ?1)`).bind(String(Date.now())).run();
    const client = new IcxClient(db, env.PASSWORD_PEPPER, { fetch: opts.fetch, maxRequests: max + 2 });
    const stmts: D1PreparedStatement[] = [];
    const at = new Date().toISOString();
    for (const t of asked) {
      try {
        const c = await client.conversationOverview(t.ws.id, t.day);
        const row = { date: t.day, workspace: t.ws.key, ...c, fetchedAt: at };
        have.set(`${t.day}|${t.ws.key}`, row);
        stmts.push(
          db
            .prepare(`INSERT OR REPLACE INTO icx_daily_counts (date, workspace_key, total, agent, bot, fetched_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`)
            .bind(t.day, t.ws.key, c.total, c.agent, c.bot, at),
        );
      } catch (e) {
        errors.push(`${t.ws.key} ${t.day}: ${e instanceof IcxError || e instanceof Error ? e.message : String(e)}`.slice(0, 200));
        if (e instanceof IcxError && (e.kind === 'login' || e.kind === 'config' || e.kind === 'budget')) break;
      }
    }
    stmts.push(db.prepare(`DELETE FROM icx_state WHERE key = 'icx_counts_lock'`));
    // The last problem is kept for the report ("could not be read …"); a good answer clears it.
    stmts.push(
      errors.length
        ? db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('icx_counts_error', ?1)`).bind(errors[0]!)
        : db.prepare(`DELETE FROM icx_state WHERE key = 'icx_counts_error'`),
    );
    await db.batch(stmts);
  }
  return { counts: [...have.values()].filter((r) => days.includes(r.date)), errors: [...new Set(errors)].slice(0, 5), pending: Math.max(0, todo.length - asked.length) };
}
