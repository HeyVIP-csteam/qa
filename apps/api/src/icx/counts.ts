/**
 * Reading check: how many chats ICX Genie itself counted per day and currency (Data Center →
 * Conversation Report), next to what the QA system read. Past days are asked once and kept;
 * today and yesterday are asked again when older than REFRESH_MS. At most MAX_REQUESTS ICX
 * requests per call, so opening the report never strains the Genie account.
 */
import type { Env } from '../env';
import { businessDay } from '@icx/shared';
import { IcxClient, IcxError, type FetchFn } from './client';
import { getReaderConfig } from './config';

const REFRESH_MS = 15 * 60_000;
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

/** Cached ICX counts for the days and currencies, asking ICX for missing or stale ones. */
export async function icxCounts(
  env: Env,
  days: string[],
  workspaceKeys: string[],
  opts: { fetch?: FetchFn } = {},
): Promise<{ counts: IcxDayCount[]; errors: string[]; pending: number }> {
  const db = env.DB;
  const cfg = await getReaderConfig(db);
  const wss = cfg.workspaces.filter((w) => workspaceKeys.includes(w.key));
  const { results } = await db
    .prepare(
      `SELECT date, workspace_key AS workspace, total, agent, bot, fetched_at AS fetchedAt FROM icx_daily_counts
        WHERE date IN (SELECT value FROM json_each(?1)) AND workspace_key IN (SELECT value FROM json_each(?2))`,
    )
    .bind(JSON.stringify(days), JSON.stringify(wss.map((w) => w.key)))
    .all<IcxDayCount>();
  const have = new Map(results.map((r) => [`${r.date}|${r.workspace}`, r]));
  const today = businessDay();
  const now = Date.now();
  // A day is final once it was asked well after it ended (GMT+8 midnight + 2 hours).
  const isFinal = (r: IcxDayCount) => Date.parse(r.fetchedAt) > Date.parse(`${r.date}T00:00:00Z`) + (24 - 8 + 2) * 3_600_000;
  const todo: { day: string; ws: (typeof wss)[number] }[] = [];
  for (const day of [...days].reverse()) {
    if (day > today) continue;
    for (const ws of wss) {
      const r = have.get(`${day}|${ws.key}`);
      if (!r || (!isFinal(r) && now - Date.parse(r.fetchedAt) > REFRESH_MS)) todo.push({ day, ws });
    }
  }
  const errors: string[] = [];
  const asked = todo.slice(0, MAX_REQUESTS);
  if (asked.length) {
    const client = new IcxClient(db, env.PASSWORD_PEPPER, { fetch: opts.fetch, maxRequests: MAX_REQUESTS + 2 });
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
    if (stmts.length) await db.batch(stmts);
  }
  return { counts: [...have.values()].filter((r) => days.includes(r.date)), errors: [...new Set(errors)].slice(0, 5), pending: Math.max(0, todo.length - asked.length) };
}
