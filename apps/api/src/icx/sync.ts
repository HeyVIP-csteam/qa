import { BUSINESS_UTC_OFFSET_HOURS } from '@icx/shared';
import { businessDay } from '@icx/shared';
/**
 * The ICX reader. Each run (every minute from the trigger Worker, or "Sync now") does a small,
 * bounded amount of work so it fits the free plan (10 ms CPU, <= 50 outbound requests):
 *
 *  1. Discovery: read ONE page of one workspace's session list (finished chats, newest first) and
 *     queue the chats not seen before. A cursor walks down the list across runs until it reaches
 *     chats already scanned (minus an overlap window for chats that close late).
 *  2. Reading: take a few queued chats, read their full message history, and store each chat once
 *     in chat_sessions (same duplicate rules as everywhere else; original content is immutable).
 *
 * Nothing is ever sent to ICX customers. A run lock stops two runs overlapping.
 */
import type { SenderType } from '@icx/shared';
import type { Env } from '../env';
import { prepareSession, storeSessions, MAX_MESSAGE_LENGTH, type PreparedSession } from '../ingest/core';
import { fillDetailsStatement, replaceStoredChat } from './replace';
import { UsageGuard } from '../usage/guard';
import { IcxClient, IcxError, RATE_PAUSE_KEY, type FetchFn } from './client';
import {
  HISTORY_MAX_PAGES,
  HISTORY_PAGE_SIZE,
  LIST_PAGE_SIZE,
  MAX_ATTEMPTS,
  MAX_SCAN_PAGES,
  BACKFILL_MAX_PAGES,
  RUN_LOCK_MS,
  getReaderConfig,
  type ReaderConfig,
  type Workspace,
  MAX_ICX_REQUESTS_PER_RUN,
  QUIET_ICX_REQUESTS_PER_RUN,
} from './config';
import {
  activityMs,
  actorIds,
  assignNoticeName,
  assigneeName,
  attachmentLabel,
  mediaOf,
  botName,
  channelOf,
  teamOf,
  extractAssignee,
  extractText,
  extractTime,
  formAnswers,
  isMenuChoice,
  mayHoldForm,
  keysOf,
  messageKey,
  summarizeFields,
  messageSessionId,
  plainText,
  primaryCustomerId,
  senderName,
  senderTypeFor,
  sessionFromDetail,
  sessionStartMs,
  sessionStatus,
  customerNameOf,
  playerFieldsOf,
  assignNoticeTarget,
} from './extract';
import { STATE_KEYS } from './secrets';

/** What is kept from a list entry until the chat is read (no message content, no customer name). */
export interface QueueMeta {
  customerId: string;
  assignee: string;
  assigneeName: string;
  bot: string;
  channel: string;
  status: string;
  startMs: number | null;
  /** ICX team of the chat (for the "View chat" link). */
  team?: string;
  /** The player's name as ICX shows it (used when no username is found in the messages). */
  customerName?: string;
  /** An earlier chat of a player, found in their history (not in ICX's list): its agent comes from its messages. */
  sibling?: boolean;
}

export interface RunResult {
  ran: boolean;
  reason?: 'disabled' | 'locked' | 'no_account' | 'usage_paused' | 'not_configured' | 'rate_paused';
  workspace?: string;
  listed: number;
  queued: number;
  stored: number;
  duplicates: number;
  conflicts: number;
  /** Stored chats that ICX had a newer version of: replaced and checked again. */
  replaced: number;
  failed: number;
  unresolvedSenders: number;
  /** Bot-only chats passed over (setting "Read bot-only chats" off). */
  skipped: number;
  icxRequests: number;
  scanComplete?: boolean;
  errors: string[];
}

const emptyResult = (): RunResult => ({ ran: false, listed: 0, queued: 0, stored: 0, duplicates: 0, conflicts: 0, replaced: 0, failed: 0, unresolvedSenders: 0, skipped: 0, icxRequests: 0, errors: [] });

export function metaFromSession(s: unknown): QueueMeta {
  return {
    customerId: primaryCustomerId(s),
    assignee: extractAssignee(s),
    assigneeName: assigneeName(s),
    bot: botName(s),
    channel: channelOf(s),
    team: teamOf(s),
    customerName: customerNameOf(s),
    status: sessionStatus(s),
    startMs: sessionStartMs(s),
  };
}

/** Chats read per run when someone presses Sync now (each needs ~3 ICX requests; 30 per run). */
export const MANUAL_CHATS_PER_RUN = 8;

export async function runSync(env: Env, opts: { fetch?: FetchFn; now?: number; manual?: boolean } = {}): Promise<RunResult> {
  const db = env.DB;
  const now = opts.now ?? Date.now();
  const out = emptyResult();
  const saved = await getReaderConfig(db);
  if (!saved.enabled && !opts.manual) return { ...out, reason: 'disabled' };
  const config = opts.manual ? { ...saved, sessionsPerRun: Math.max(saved.sessionsPerRun, MANUAL_CHATS_PER_RUN) } : saved;
  if (!env.PASSWORD_PEPPER || !env.CUSTOMER_ID_SALT) return { ...out, reason: 'not_configured' };

  const hasAccount = await db.prepare(`SELECT 1 AS x FROM icx_state WHERE key = ?1`).bind(STATE_KEYS.credentials).first();
  if (!hasAccount) return { ...out, reason: 'no_account' };

  const guard = new UsageGuard(db);
  // A chat is ~10 rows written; stop well before the D1 daily write allowance.
  if (!(await guard.canUse('d1_rows_written', 200))) return { ...out, reason: 'usage_paused' };

  // Run lock (also limits "Sync now" spam to one run at a time).
  const lock = await db
    .prepare(
      `INSERT INTO icx_state (key, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
       WHERE CAST(icx_state.value AS INTEGER) < ?4`,
    )
    .bind(STATE_KEYS.lock, String(now + RUN_LOCK_MS), new Date(now).toISOString(), now)
    .run();
  if (!lock.meta.changes) return { ...out, reason: 'locked' };

  out.ran = true;
  // ICX said "too many requests": wait out the pause before asking again.
  const pausedUntil = Number((await db.prepare(`SELECT value FROM icx_state WHERE key = ?1`).bind(RATE_PAUSE_KEY).first<{ value: string }>())?.value ?? 0);
  if (pausedUntil > now) {
    await db.prepare(`UPDATE icx_state SET value = '0' WHERE key = ?1`).bind(STATE_KEYS.lock).run();
    return { ...out, ran: false, reason: 'rate_paused' };
  }
  // Full speed only while catching up; afterwards half the requests a minute.
  const catchUp = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM icx_queue WHERE status = 'pending' AND low_priority <= 1)
            + (SELECT COUNT(*) FROM icx_state WHERE key IN (?1, ?2, ?3)) AS n`,
    )
    .bind(BACKFILL_KEY, EARLIER_SCAN_KEY, PLAYER_SCAN_KEY)
    .first<{ n: number }>();
  const client = new IcxClient(db, env.PASSWORD_PEPPER, {
    fetch: opts.fetch,
    maxRequests: (catchUp?.n ?? 0) > 0 ? MAX_ICX_REQUESTS_PER_RUN : QUIET_ICX_REQUESTS_PER_RUN,
  });
  const finalStmts: D1PreparedStatement[] = [];
  const logError = (kind: string, reason: string, sessionId: string | null = null, ws: string | null = null) => {
    out.errors.push(`${kind}: ${reason}`);
    finalStmts.push(db.prepare(`INSERT INTO icx_errors (session_id, workspace_key, kind, reason) VALUES (?1, ?2, ?3, ?4)`).bind(sessionId, ws, kind, reason.slice(0, 500)));
  };

  try {
    // New chats only: a long "Read missing chats" backlog never stops new chats from being found.
    const pending = await db.prepare(`SELECT COUNT(*) AS n FROM icx_queue WHERE status = 'pending' AND low_priority = 0`).first<{ n: number }>();
    // Missing chats of past days (then re-reads) use only spare capacity: while today's D1 writes stay under 75%
    // of the limit, so reading today's chats always keeps a quarter of the allowance.
    const limits = await guard.limits();
    const spare = await guard.canUse('d1_rows_written', Math.ceil((limits.d1_rows_written.pause ?? 90_000) * 0.25));
    // Discovery every run while the queue is short; when there is a backlog, read first.
    if ((pending?.n ?? 0) < config.sessionsPerRun * 10) {
      const job = await getBackfill(db);
      // New chats keep being found while a past period is read: both run, one list page each.
      // Up to 5 list pages inside the period a minute (about 500 chats), so a week is searched in a few hours.
      if (job && spare) for (let k = 0; k < 5 && job.workspaces.length; k++) await backfillStep(db, client, config, job, now, out, finalStmts, logError);
      else if (job && !job.pausedAt) finalStmts.push(saveBackfillStatement(db, { ...job, pausedAt: new Date(now).toISOString() }));
      await discover(db, client, config, now, out, finalStmts, logError);
      await playerIdScanStep(db, client, config, now, logError);
      await earlierChatsScanStep(db, client, now, logError);
    }
    // Chats read before team IDs were stored get theirs, a couple per run, while the queue is short.
    if ((pending?.n ?? 0) < config.sessionsPerRun) await queueMissingTeams(db, 2);
    await readQueued(env, db, client, config, guard, now, out, finalStmts, logError, spare);
  } catch (e) {
    if (e instanceof IcxError) logError(e.kind, e.message);
    else logError('internal', (e as Error).message);
  } finally {
    out.icxRequests = client.requests;
    const day = businessDay(now);
    finalStmts.push(
      db
        .prepare(
          `INSERT INTO icx_sync_daily (date, runs, listed, queued, stored, duplicates, conflicts, failed, icx_requests, last_run_at)
           VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
           ON CONFLICT(date) DO UPDATE SET runs = runs + 1, listed = listed + excluded.listed, queued = queued + excluded.queued,
             stored = stored + excluded.stored, duplicates = duplicates + excluded.duplicates, conflicts = conflicts + excluded.conflicts,
             failed = failed + excluded.failed, icx_requests = icx_requests + excluded.icx_requests, last_run_at = excluded.last_run_at`,
        )
        .bind(day, out.listed, out.queued, out.stored, out.duplicates, out.conflicts, out.failed, out.icxRequests, new Date(now).toISOString()),
      db.prepare(`UPDATE icx_state SET value = '0' WHERE key = ?1`).bind(STATE_KEYS.lock),
    );
    await db.batch(finalStmts);
  }
  return out;
}

type LogError = (kind: string, reason: string, sessionId?: string | null, ws?: string | null) => void;

interface WsState {
  workspace_id: string;
  high_water_ms: number | null;
  scan_top_ms: number | null;
  scan_offset: number;
  last_list_at: string | null;
}

async function discover(db: D1Database, client: IcxClient, config: ReaderConfig, now: number, out: RunResult, finalStmts: D1PreparedStatement[], logError: LogError) {
  const enabled = config.workspaces.filter((w) => w.enabled);
  if (enabled.length === 0) return;
  const { results } = await db
    .prepare(`SELECT workspace_id, high_water_ms, scan_top_ms, scan_offset, last_list_at FROM icx_workspace_state WHERE workspace_id IN (${enabled.map((_, i) => `?${i + 1}`).join(',')})`)
    .bind(...enabled.map((w) => w.id))
    .all<WsState>();
  const byId = new Map(results.map((r) => [r.workspace_id, r]));
  // Rotate: the workspace listed longest ago goes first.
  const ws: Workspace = enabled.slice().sort((a, b) => (byId.get(a.id)?.last_list_at ?? '').localeCompare(byId.get(b.id)?.last_list_at ?? ''))[0]!;
  const st: WsState = byId.get(ws.id) ?? { workspace_id: ws.id, high_water_ms: null, scan_top_ms: null, scan_offset: 0, last_list_at: null };
  out.workspace = ws.key;
  const nowIso = new Date(now).toISOString();

  let page: unknown[];
  try {
    page = await client.listSessions(ws.id, st.scan_offset, config.statuses);
  } catch (e) {
    const msg = e instanceof IcxError ? e.message : (e as Error).message;
    logError(e instanceof IcxError ? e.kind : 'list', msg, null, ws.key);
    finalStmts.push(
      db
        .prepare(
          `INSERT INTO icx_workspace_state (workspace_id, scan_offset, last_list_at, last_error, last_error_at) VALUES (?1, ?2, ?3, ?4, ?3)
           ON CONFLICT(workspace_id) DO UPDATE SET last_list_at = excluded.last_list_at, last_error = excluded.last_error, last_error_at = excluded.last_error_at`,
        )
        .bind(ws.id, st.scan_offset, nowIso, msg.slice(0, 300)),
    );
    if (e instanceof IcxError && (e.kind === 'login' || e.kind === 'config')) throw e; // nothing else can work this run
    return;
  }

  const cutoff = st.high_water_ms != null ? st.high_water_ms - config.overlapHours * 3_600_000 : now - config.backfillHours * 3_600_000;
  const wanted = new Set(config.statuses);
  let top = st.scan_top_ms ?? 0;
  let reachedOld = page.length < LIST_PAGE_SIZE;
  const queueStmts: D1PreparedStatement[] = [];
  for (const s of page) {
    const id = s && typeof s === 'object' && 'id' in s ? String((s as { id: unknown }).id ?? '') : '';
    if (!id) continue;
    out.listed++;
    const act = activityMs(s);
    if (act) {
      top = Math.max(top, act);
      if (act < cutoff) {
        reachedOld = true;
        continue;
      }
    }
    const meta = metaFromSession(s);
    // Never read a chat that is still open, even if ICX ignored the status filter.
    if (meta.status && !wanted.has(meta.status)) continue;
    queueStmts.push(
      db
        .prepare(
          `INSERT INTO icx_queue (session_id, workspace_key, activity_ms, meta_json) VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT(session_id) DO UPDATE SET activity_ms = excluded.activity_ms, meta_json = excluded.meta_json, status = 'pending', low_priority = 0,
             attempts = 0, next_try_ms = 0, last_error = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE excluded.activity_ms > icx_queue.activity_ms AND icx_queue.status <> 'pending'`,
        )
        .bind(id, ws.key, act || now, JSON.stringify(meta)),
    );
  }
  if (queueStmts.length) {
    const res = await db.batch(queueStmts);
    out.queued = res.reduce((n, r) => n + (r.meta.changes ? 1 : 0), 0);
  }

  const pagesDeep = st.scan_offset / LIST_PAGE_SIZE + 1;
  const complete = reachedOld || pagesDeep >= MAX_SCAN_PAGES;
  out.scanComplete = complete;
  const newHigh = complete ? Math.max(st.high_water_ms ?? 0, top) || null : st.high_water_ms;
  finalStmts.push(
    db
      .prepare(
        `INSERT INTO icx_workspace_state (workspace_id, high_water_ms, scan_top_ms, scan_offset, last_list_at, last_ok_at, last_error)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5, NULL)
         ON CONFLICT(workspace_id) DO UPDATE SET high_water_ms = excluded.high_water_ms, scan_top_ms = excluded.scan_top_ms,
           scan_offset = excluded.scan_offset, last_list_at = excluded.last_list_at, last_ok_at = excluded.last_ok_at, last_error = NULL`,
      )
      .bind(ws.id, newHigh, complete ? null : top || null, complete ? 0 : st.scan_offset + LIST_PAGE_SIZE, nowIso),
  );
}

interface QueueRow {
  session_id: string;
  workspace_key: string;
  meta_json: string;
  attempts: number;
  reread: number;
}

async function readQueued(
  env: Env,
  db: D1Database,
  client: IcxClient,
  config: ReaderConfig,
  guard: UsageGuard,
  now: number,
  out: RunResult,
  finalStmts: D1PreparedStatement[],
  logError: LogError,
  spare = true,
) {
  // New chats first (oldest of them first); missing chats of past days after them, then re-reads, with spare capacity only.
  const { results: rows } = await db
    .prepare(
      `SELECT session_id, workspace_key, meta_json, attempts, reread FROM icx_queue
        WHERE status = 'pending' AND next_try_ms <= ?1 AND (low_priority = 0 OR ?3 = 1)
        ORDER BY low_priority, activity_ms LIMIT ?2`,
    )
    // Bot-only chats that are only counted cost almost nothing, so they do not use up the run:
    // up to three times as many rows are taken, and the run stops after sessionsPerRun real reads.
    .bind(now, config.readBotOnly ? config.sessionsPerRun : config.sessionsPerRun * 3, spare ? 1 : 0)
    .all<QueueRow>();
  if (rows.length === 0) return;
  let worked = 0;

  const metas = rows.map((r) => JSON.parse(r.meta_json) as QueueMeta);
  // Earlier chats of the players read in this run (ICX lists only each player's latest chat), per currency.
  const siblings = new Map<string, Map<string, { act: number; customerId: string }>>();
  const siblingMap = (ws: string) => {
    let m = siblings.get(ws);
    if (!m) siblings.set(ws, (m = new Map()));
    return m;
  };
  // Every human ICX agent we know (from "Sync teams from ICX" and earlier chats), with names.
  const { results: known } = await db
    .prepare(`SELECT agent_code AS code, name FROM agents WHERE kind <> 'bot' AND status = 'active' AND length(agent_code) >= 8`)
    .all<{ code: string; name: string }>();
  const knownAgents = new Set(known.map((k) => k.code));
  const assignees = [...new Set(metas.map((m) => m.assignee).filter(Boolean))];
  const names = new Map<string, string>();
  if (assignees.length) {
    const { results } = await db
      .prepare(`SELECT user_id, name FROM icx_users WHERE user_id IN (${assignees.map((_, i) => `?${i + 1}`).join(',')})`)
      .bind(...assignees)
      .all<{ user_id: string; name: string }>();
    for (const r of results) names.set(r.user_id, r.name);
  }
  for (const k of known) if (!names.has(k.code)) names.set(k.code, k.name);

  const prepared: { row: QueueRow; session: PreparedSession }[] = [];
  const learned = new Map<string, string>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (worked >= config.sessionsPerRun) break;
    try {
      const built = await readOne(client, row.session_id, metas[i]!, names, learned, {
        skipUnassigned: !config.readBotOnly,
        knownAgents,
        siblings: siblingMap(row.workspace_key),
        now,
        finished: new Set(config.statuses),
      });
      worked++;
      out.unresolvedSenders += built.unresolved;
      const p = await prepareSession(built.raw, i);
      if (!p.ok) {
        logError('invalid', p.result.reason ?? 'invalid chat', row.session_id, row.workspace_key);
        finalStmts.push(queueUpdate(db, row.session_id, 'failed', MAX_ATTEMPTS, now, p.result.reason ?? 'invalid'));
        out.failed++;
        continue;
      }
      p.session.workspace = row.workspace_key;
      p.session.brand = built.meta.bot || null;
      p.session.channel = built.meta.channel || null;
      p.session.icxTeamId = built.meta.team || null;
      p.session.customerName = built.meta.customerName || null;
      prepared.push({ row, session: p.session });
    } catch (e) {
      if (e instanceof SkipChat) {
        finalStmts.push(queueUpdate(db, row.session_id, 'done', row.attempts, now, `skipped: ${e.message}`));
        out.skipped++;
        continue;
      }
      if (e instanceof NotFinished) {
        worked++;
        finalStmts.push(queueUpdate(db, row.session_id, 'pending', row.attempts, now + NOT_FINISHED_WAIT_MS, `waiting: ${e.message}`));
        out.skipped++;
        continue;
      }
      if (e instanceof IcxError && e.kind === 'budget') break; // out of requests for this run; try again next run
      worked++;
      const kind = e instanceof IcxError ? e.kind : 'internal';
      const msg = (e as Error).message;
      const attempts = row.attempts + 1;
      logError(kind, msg, row.session_id, row.workspace_key);
      finalStmts.push(queueUpdate(db, row.session_id, attempts >= MAX_ATTEMPTS ? 'failed' : 'pending', attempts, now + 2 ** attempts * 60_000, msg));
      if (attempts >= MAX_ATTEMPTS) out.failed++;
      if (e instanceof IcxError && (e.kind === 'login' || e.kind === 'config')) break;
    }
  }

  for (const [id, name] of learned) {
    finalStmts.push(
      db.prepare(`INSERT INTO icx_users (user_id, name) VALUES (?1, ?2) ON CONFLICT(user_id) DO UPDATE SET name = excluded.name, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`).bind(id, name),
      // Agents created earlier with a placeholder name get the real one.
      db.prepare(`UPDATE agents SET name = ?2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE agent_code = ?1 AND name LIKE 'Agent %'`).bind(id, name),
    );
  }
  // The players' other chats found in their history: queued as missing chats (read after new chats), unless
  // already stored complete. A stored copy that ends before the latest message the history shows was read
  // while that chat was still going on: it is read again (the newer version replaces it).
  for (const [ws, m] of siblings) {
    for (const [sid, v] of m) {
      finalStmts.push(
        db
          .prepare(
            `INSERT INTO icx_queue (session_id, workspace_key, activity_ms, meta_json, low_priority)
             SELECT ?1, ?2, ?3, ?4, 1
              WHERE NOT EXISTS (SELECT 1 FROM chat_sessions WHERE source = 'icx' AND external_chat_id = ?1 AND ended_at >= ?5)
             ON CONFLICT(session_id) DO UPDATE SET status = 'pending', reread = 1, attempts = 0, next_try_ms = 0, last_error = NULL,
               activity_ms = excluded.activity_ms, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE icx_queue.status <> 'pending' AND excluded.activity_ms > icx_queue.activity_ms + 60000`,
          )
          .bind(sid, ws, v.act, JSON.stringify({ customerId: v.customerId, sibling: true }), new Date(v.act - 60_000).toISOString()),
      );
      out.queued++;
    }
  }
  if (prepared.length === 0) return;

  const results = await storeSessions(db, guard, 'icx', env.CUSTOMER_ID_SALT!, prepared.map((p) => p.session));
  for (const r of results) {
    const p = prepared.find((x) => x.session.index === r.index)!;
    let note: string | null = null;
    if (r.status === 'inserted') out.stored++;
    else if (r.status === 'duplicate') {
      out.duplicates++;
      finalStmts.push(fillDetailsStatement(db, 'icx', p.session)); // same chat: fill in missing team / brand / channel
    } else if (r.status === 'conflict') {
      // ICX has a newer version of a stored chat: it replaces the stored one and is checked again.
      const rep = await replaceStoredChat(db, 'icx', p.session);
      if (rep.outcome === 'replaced') {
        out.replaced++;
        finalStmts.push(...rep.statements);
        note = 'replaced by the newer version in ICX';
      } else {
        out.conflicts++;
        note = 'conflict: original kept (a person already reviewed it)';
        logError('conflict', 'ICX has a newer version, but the stored chat was already reviewed: original kept', p.row.session_id, p.row.workspace_key);
      }
    }
    finalStmts.push(queueUpdate(db, p.row.session_id, 'done', p.row.attempts, now, note));
  }
}

function queueUpdate(db: D1Database, id: string, status: 'pending' | 'done' | 'failed', attempts: number, nextTry: number, error: string | null) {
  return db
    .prepare(
      `UPDATE icx_queue SET status = ?2, attempts = ?3, next_try_ms = ?4, last_error = ?5, reread = CASE WHEN ?2 = 'pending' THEN reread ELSE 0 END,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE session_id = ?1`,
    )
    .bind(id, status, attempts, nextTry, error ? error.slice(0, 300) : null);
}

export interface BuiltChat {
  raw: {
    chatId: string;
    agent: { id: string; name: string };
    customer: { id: string } | null;
    messages: { sender: SenderType; senderName?: string; content: string; sentAt: string }[];
  };
  unresolved: number;
  truncated: boolean;
  filteredOut: number;
  pages: number;
  /** For the connection test: field names of a raw message, whether messages carry a session id, per-message rule. */
  messageFields: string[];
  carriesSessionId: boolean;
  rules: string[];
  /** Chat info after the detail lookup (brand / channel / assignee may come from there). */
  meta: QueueMeta;
  /** Content-free field summary of the chat detail, when it was read (connection test only). */
  detailSummary: Record<string, string> | null;
  /** Field summaries of the last 10 messages (connection test only). */
  lastFieldSummaries: Record<string, string>[];
  /** Player fields with values from the chat, its detail and the customer's messages (connection test only). */
  playerFields: Record<string, string>;
}

/** Chats that never reached an agent are stored under this pseudo-agent, so they are easy to tell apart. */
export const WORKFLOW_BOT_ID = 'WORKFLOW_BOT';
export const WORKFLOW_BOT_NAME = 'Workflow bot (no agent)';

/** Thrown by readOne when a chat never reached an agent and bot-only chats are not read. */
export class SkipChat extends Error {}
/** ICX says the chat is still open: it is read again later, once it is finished (not a failure). */
export class NotFinished extends Error {}

/** Read one chat's history and turn it into the stored shape. */
function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** True when the message was sent by an ICX bot (bot ID, or a sender marked as a bot). */
function sentByBot(m: unknown): boolean {
  if (!m || typeof m !== 'object') return false;
  const o = m as Record<string, unknown>;
  if (o.bot_id || o.botId || o.is_bot === true || o.isBot === true) return true;
  for (const k of ['sender', 'user', 'author', 'from']) {
    const v = o[k];
    if (v && typeof v === 'object') {
      const u = v as Record<string, unknown>;
      if (u.is_bot === true || u.isBot === true || u.bot_id || /bot/i.test(String(u.type ?? u.role ?? ''))) return true;
    }
  }
  return /bot/i.test(String(o.sender_type ?? o.senderType ?? ''));
}

/** Unresolved senders that may be the customer or a bot, so they are never taken as an agent. */
const HELD_BACK = new Set(['unresolved:customer-metadata-unresolved', 'unresolved:bot-id-with-human-metadata', 'unresolved:not-an-object']);

export async function readOne(
  client: IcxClient,
  sessionId: string,
  meta: QueueMeta,
  names: Map<string, string>,
  learned: Map<string, string>,
  opts: { skipUnassigned?: boolean; knownAgents?: Set<string>; siblings?: Map<string, { act: number; customerId: string }>; now?: number; finished?: Set<string> } = {},
): Promise<BuiltChat> {
  let customerId = meta.customerId;
  let session: unknown = { id: sessionId, customer_id: customerId };
  let detailSummary: Record<string, string> | null = null;
  // The chat list does not always carry the bot (brand) name or the assignee: read the detail then.
  // The team (for the "View chat" link) is only in the detail too.
  if (!customerId || !meta.assignee || !meta.bot || !meta.team) {
    const detail = sessionFromDetail(await client.sessionDetail(sessionId));
    if (detail) {
      session = detail;
      detailSummary = summarizeFields(detail);
      // Where ICX keeps the player's IDs (field names only, for the connection test).
      const cu = (detail as Record<string, unknown>).customer;
      if (isObject(cu)) {
        detailSummary['customer (fields)'] = keysOf(cu).join(', ');
        if (isObject(cu.metadata)) detailSummary['customer.metadata (fields)'] = keysOf(cu.metadata).join(', ');
      }
      const m2 = metaFromSession(detail);
      customerId ||= m2.customerId;
      meta = { ...meta, assignee: meta.assignee || m2.assignee, assigneeName: meta.assigneeName || m2.assigneeName, bot: meta.bot || m2.bot, channel: meta.channel || m2.channel, team: meta.team || m2.team, customerName: meta.customerName || m2.customerName, startMs: meta.startMs ?? m2.startMs, status: meta.status || m2.status };
    }
  }
  // A chat found in a player's history (or read again) can still be going on: never store it half-way.
  if (opts.finished && meta.status && !opts.finished.has(meta.status)) throw new NotFinished(`chat still open (${meta.status})`);
  if (opts.skipUnassigned && !meta.assignee && !meta.sibling) throw new SkipChat('bot-only chat (never assigned to an agent)');
  if (!customerId) throw new IcxError('history', 'customer ID not found for this chat');
  session = { ...(session as object), customer_id: customerId };

  // History, newest first, until the start of this chat or the page cap.
  const startBound = meta.startMs != null ? meta.startMs - 60_000 : null;
  const all: unknown[] = [];
  let pages = 0;
  let truncated = false;
  for (let p = 0; p < HISTORY_MAX_PAGES; p++) {
    const batch = await client.historyPage(sessionId, customerId, p * HISTORY_PAGE_SIZE);
    pages++;
    all.push(...batch);
    if (batch.length < HISTORY_PAGE_SIZE) break;
    const oldest = Math.min(...batch.map((m) => extractTime(m) ?? Infinity));
    if (startBound != null && oldest < startBound) break;
    if (p === HISTORY_MAX_PAGES - 1) truncated = true;
  }

  // ICX's chat list shows one row per player (their latest chat), so a player's earlier chats are never listed.
  // The player's whole history (one request, newest 50 messages) shows them: those of the last 8 days are
  // noted, to be read too.
  if (opts.siblings && customerId) {
    const since = (opts.now ?? Date.now()) - EARLIER_WINDOW_DAYS * 86_400_000;
    const hist: unknown[] = [];
    try {
      // Up to 3 pages (150 messages), until the history is older than the window.
      for (let page = 0; page < 3; page++) {
        const b = await client.customerHistoryPage(customerId, page * HISTORY_PAGE_SIZE);
        hist.push(...b);
        const oldest = Math.min(...b.map((m) => extractTime(m) ?? Infinity));
        if (b.length < HISTORY_PAGE_SIZE || oldest < since) break;
      }
    } catch (e) {
      if (e instanceof IcxError && e.kind === 'budget') throw e;
    }
    for (const m of [...all, ...hist]) {
      const sid = messageSessionId(m);
      if (!sid || sid === sessionId) continue;
      const t = extractTime(m) ?? 0;
      if (t < since) continue;
      const prev = opts.siblings.get(sid);
      if (!prev || t > prev.act) opts.siblings.set(sid, { act: t, customerId });
    }
  }

  // Keep only this chat's messages: by session id when messages carry one, else by start time.
  const seen = new Set<string>();
  let filteredOut = 0;
  const hasSessionIds = all.some((m) => messageSessionId(m));
  const msgs = all.filter((m) => {
    const key = messageKey(m);
    if (key && seen.has(key)) return false;
    if (key) seen.add(key);
    const keep = hasSessionIds ? messageSessionId(m) === sessionId : startBound == null || (extractTime(m) ?? Infinity) >= startBound;
    if (!keep) filteredOut++;
    return keep;
  });

  // An earlier chat found in the player's history: its agent is the last one it was assigned to.
  if (meta.sibling && !meta.assignee) {
    for (const m of msgs) {
      const t = assignNoticeTarget(m);
      if (t) meta = { ...meta, assignee: t.id, assigneeName: t.name || meta.assigneeName };
    }
  }

  // The player's DI User ID: on the chat (list / detail), else on the customer object the messages carry,
  // else from the chat detail (one more request, only when it was not read above).
  if (!meta.customerName) {
    for (const m of msgs) {
      const n = isObject(m) ? customerNameOf({ customer: (m as Record<string, unknown>).customer, customer_name: (m as Record<string, unknown>).customer_name }) : '';
      if (n) {
        meta = { ...meta, customerName: n };
        break;
      }
    }
  }
  if (!meta.customerName && !detailSummary) {
    try {
      const detail = sessionFromDetail(await client.sessionDetail(sessionId));
      const n = detail ? customerNameOf(detail) : '';
      if (n) meta = { ...meta, customerName: n };
    } catch (e) {
      if (e instanceof IcxError && e.kind === 'budget') throw e;
    }
  }

  // Who is the agent: the assignee; else the most frequent agent sender.
  // The assignee and every other ICX agent we know (a chat handed to a second agent has messages from both;
  // without this the second agent's messages were stored as system messages).
  const agentIds = new Set<string>([...(meta.assignee ? [meta.assignee] : []), ...(opts.knownAgents ?? [])]);
  const typed = msgs
    .map((m) => ({ m, t: extractTime(m) }))
    .filter((x): x is { m: unknown; t: number } => x.t != null)
    .sort((a, b) => a.t - b.t)
    .map(({ m, t }) => ({ m, t, ...senderTypeFor(session, m, agentIds) }))
    // A human sender with an ID that is not the customer's and not a bot, writing real text, is an agent
    // (typically the agent who had the chat before a transfer, or the one who took it over).
    // An automatic message sent by an ICX bot (it carries a bot ID) is a bot message, not a system note.
    .map((x) =>
      (x.sender === 'system' || x.unresolved) && sentByBot(x.m) && plainText(extractText(x.m)).trim()
        ? { ...x, sender: 'bot' as const, unresolved: false, rule: 'bot-message' }
        : x,
    )
    .map((x) =>
      x.unresolved && !HELD_BACK.has(x.rule) && plainText(extractText(x.m)).trim()
        ? { ...x, sender: 'agent' as const, unresolved: false, rule: 'other-agent-id' }
        : x,
    );
  let agentId = meta.assignee;
  if (!agentId) {
    const counts = new Map<string, number>();
    for (const x of typed) if (x.sender === 'agent') for (const id of actorIds(x.m).slice(0, 1)) counts.set(id, (counts.get(id) ?? 0) + 1);
    agentId = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  }
  if (!agentId && meta.sibling && opts.skipUnassigned) throw new SkipChat('bot-only chat (never assigned to an agent)');

  // Agent name: cache, session, assignment notice, a message by the agent, then /users/{id}.
  let agentName = agentId ? names.get(agentId) ?? learned.get(agentId) ?? '' : WORKFLOW_BOT_NAME;
  if (!agentName && meta.assigneeName) agentName = meta.assigneeName;
  if (!agentName) for (const x of typed) if ((agentName = assignNoticeName(x.m, agentId))) break;
  if (!agentName) for (const x of typed) if (x.sender === 'agent' && actorIds(x.m).includes(agentId) && (agentName = senderName(x.m))) break;
  if (!agentName) {
    try {
      agentName = await client.userName(agentId);
    } catch (e) {
      if (e instanceof IcxError && e.kind === 'budget') throw e;
    }
  }
  if (agentId && agentName && agentName !== names.get(agentId)) learned.set(agentId, agentName);
  if (!agentName) agentName = `Agent ${agentId.slice(0, 8)}`;
  // Names of other agents in the chat that we do not know yet (at most 2 lookups per chat).
  let lookups = 0;
  for (const x of typed) {
    if (x.sender !== 'agent' || senderName(x.m)) continue;
    const id = actorIds(x.m)[0] ?? '';
    if (!id || id === agentId || names.has(id) || learned.has(id) || lookups >= 2) continue;
    lookups++;
    try {
      const n = await client.userName(id);
      if (n) learned.set(id, n);
    } catch (e) {
      if (e instanceof IcxError && e.kind === 'budget') throw e;
    }
  }

  let unresolved = 0;
  const messages = typed.map((x) => {
    if (x.unresolved) unresolved++;
    // Form answers are read from customer messages only (bot/workflow messages carry the form definition).
    const form = x.sender === 'customer' && mayHoldForm(x.m) ? formAnswers(x.m) : '';
    // Pictures, voice messages, videos and files keep their link, so they can be shown / played.
    const media = mediaOf(x.m);
    const textPart = plainText(extractText(x.m));
    const mediaPart = media ? `${media.label} ${media.url}` : '';
    const body = textPart && !textPart.includes(media?.url ?? '\u0000') ? (mediaPart ? `${textPart}\n${mediaPart}` : textPart) : mediaPart || textPart || attachmentLabel(x.m);
    const text = form ? `📋 Form submitted\n${form}` : x.sender === 'customer' && isMenuChoice(x.m) && body ? `🔘 ${body}` : body;
    const name =
      x.sender === 'agent' ? senderName(x.m) || names.get(actorIds(x.m)[0] ?? '') || learned.get(actorIds(x.m)[0] ?? '') || agentName
      : x.sender === 'bot' ? meta.bot || 'Bot'
      : x.sender === 'workflow' ? 'Workflow'
      : x.sender === 'customer' ? 'Customer'
      : x.unresolved ? 'Unknown sender' : 'System';
    return { sender: x.sender, senderName: name.slice(0, 100), content: text.slice(0, MAX_MESSAGE_LENGTH), sentAt: new Date(x.t).toISOString() };
  });

  return {
    raw: { chatId: sessionId, agent: { id: agentId || WORKFLOW_BOT_ID, name: agentName }, customer: { id: customerId }, messages },
    unresolved,
    truncated,
    filteredOut,
    pages,
    messageFields: keysOf(all[0]),
    carriesSessionId: hasSessionIds,
    rules: typed.map((x) => x.rule),
    lastFieldSummaries: typed.slice(-10).map((x) => summarizeFields(x.m)),
    meta,
    detailSummary,
    playerFields: (() => {
      const pf: Record<string, string> = {};
      playerFieldsOf(session, 'chat.', pf);
      const cm = msgs.find((m) => isObject(m) && isObject((m as Record<string, unknown>).customer));
      if (cm) playerFieldsOf(cm, 'message.', pf);
      return pf;
    })(),
  };
}

// ---------------------------------------------------------------- read again / past period / missing teams

/** Queue stored chats to be read again (newest first). Returns how many were queued. */
export async function queueReread(db: D1Database, count: number, where = '1 = 1', args: unknown[] = [], lowPriority = false): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT external_chat_id AS id, COALESCE(workspace, '') AS ws, CAST(strftime('%s', ended_at) AS INTEGER) * 1000 AS act
         FROM chat_sessions WHERE source = 'icx' AND ${where} ORDER BY ended_at DESC LIMIT ${Math.max(1, Math.min(500, Math.floor(count)))}`,
    )
    .bind(...args)
    .all<{ id: string; ws: string; act: number }>();
  if (results.length === 0) return 0;
  const stmts = results.map((r) =>
    db
      .prepare(
        `INSERT INTO icx_queue (session_id, workspace_key, activity_ms, meta_json, reread, low_priority) VALUES (?1, ?2, ?3, '{}', 1, ?4)
         ON CONFLICT(session_id) DO UPDATE SET status = 'pending', attempts = 0, next_try_ms = 0, last_error = NULL, reread = 1, low_priority = ?4,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      )
      .bind(r.id, r.ws || 'INR', r.act || Date.now(), lowPriority ? 2 : 0),
  );
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return results.length;
}

/** A few chats stored before team IDs were read get read again (same content: only the team is filled in). */
async function queueMissingTeams(db: D1Database, n: number) {
  await queueReread(
    db,
    n,
    `icx_team_id IS NULL AND agent_id NOT IN (SELECT id FROM agents WHERE agent_code = 'WORKFLOW_BOT')
     AND external_chat_id NOT IN (SELECT session_id FROM icx_queue WHERE status = 'pending' OR (reread = 0 AND updated_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')))`,
  );
}

export interface BackfillJob {
  /** Workspaces still to list, with the list offset reached. */
  workspaces: { id: string; key: string; offset: number }[];
  fromMs: number;
  toMs: number;
  queued: number;
  startedAt: string;
  /** How far back the search has looked (oldest chat time seen in the list), for the progress line. */
  reachedMs?: number;
  /** Chats of the period that were already stored (nothing to add). */
  alreadyHad?: number;
  /** Set when the last run could not search because today's free allowance has no room to spare. */
  pausedAt?: string | null;
  /** Currencies finished: pages looked through and why the search stopped. */
  done?: { workspace: string; pages: number; why: string }[];
}
const BACKFILL_KEY = 'backfill_job';

export async function getBackfill(db: D1Database): Promise<BackfillJob | null> {
  const r = await db.prepare(`SELECT value FROM icx_state WHERE key = ?1`).bind(BACKFILL_KEY).first<{ value: string }>();
  if (!r) return null;
  try {
    return JSON.parse(r.value) as BackfillJob;
  } catch {
    return null;
  }
}

export function saveBackfillStatement(db: D1Database, job: BackfillJob | null): D1PreparedStatement {
  return job
    ? db
        .prepare(`INSERT INTO icx_state (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
        .bind(BACKFILL_KEY, JSON.stringify(job))
    : db.prepare(`DELETE FROM icx_state WHERE key = ?1`).bind(BACKFILL_KEY);
}

/** One page of "Read a past period": queue the finished chats whose last activity is inside the period. */
async function backfillStep(
  db: D1Database,
  client: IcxClient,
  config: ReaderConfig,
  job: BackfillJob,
  now: number,
  out: RunResult,
  finalStmts: D1PreparedStatement[],
  logError: LogError,
) {
  const ws = job.workspaces[0];
  if (!ws) {
    finalStmts.push(saveBackfillStatement(db, null));
    return;
  }
  out.workspace = ws.key;
  job.pausedAt = null;
  let page: unknown[] = [];
  // The list is newest first: pages that are all newer than the period are skipped quickly (up to 8 per run,
  // no writes), so the search reaches the period in minutes, not hours.
  for (let hop = 0; hop < 8; hop++) {
    try {
      page = await client.listSessions(ws.id, ws.offset, config.statuses);
    } catch (e) {
      logError(e instanceof IcxError ? e.kind : 'list', (e as Error).message, null, ws.key);
      finalStmts.push(saveBackfillStatement(db, job));
      return;
    }
    const times = page.map((x) => activityMs(x)).filter((t): t is number => !!t);
    const oldest = times.length ? Math.min(...times) : null;
    if (oldest != null) job.reachedMs = Math.min(job.reachedMs ?? oldest, oldest);
    const allNewer = page.length === LIST_PAGE_SIZE && oldest != null && oldest > job.toMs;
    if (!allNewer || ws.offset / LIST_PAGE_SIZE + 1 >= BACKFILL_MAX_PAGES) break;
    out.listed += page.length;
    ws.offset += LIST_PAGE_SIZE;
  }
  const wanted = new Set(config.statuses);
  const stmts: D1PreparedStatement[] = [];
  // The list is not strictly in time order (a chat closed long ago moves up when it is touched again), so
  // one older chat does not end the search: only a page that is older than the period as a whole does.
  const pageTimes = page.map((x) => activityMs(x)).filter((t): t is number => !!t);
  const endOfList = page.length < LIST_PAGE_SIZE;
  const older = endOfList || (pageTimes.length > 0 && Math.max(...pageTimes) < job.fromMs);
  for (const s of page) {
    const id = s && typeof s === 'object' && 'id' in s ? String((s as { id: unknown }).id ?? '') : '';
    if (!id) continue;
    out.listed++;
    const act = activityMs(s);
    if (!act || act > job.toMs || act < job.fromMs) continue;
    const meta = metaFromSession(s);
    if (meta.status && !wanted.has(meta.status)) continue;
    stmts.push(
      db
        .prepare(
          `INSERT INTO icx_queue (session_id, workspace_key, activity_ms, meta_json, low_priority) VALUES (?1, ?2, ?3, ?4, 1)
           ON CONFLICT(session_id) DO UPDATE SET status = 'pending', attempts = 0, next_try_ms = 0, last_error = NULL, low_priority = 1,
             meta_json = excluded.meta_json, activity_ms = excluded.activity_ms, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE icx_queue.status = 'failed' OR (icx_queue.status = 'pending' AND icx_queue.low_priority = 2)
              -- Passed over before (e.g. no agent yet when first seen) but an agent handled it and it is not stored.
              OR (icx_queue.status = 'done' AND COALESCE(json_extract(excluded.meta_json, '$.assignee'), '') <> ''
                  AND NOT EXISTS (SELECT 1 FROM chat_sessions cs WHERE cs.source = 'icx' AND cs.external_chat_id = icx_queue.session_id))`,
        )
        .bind(id, ws.key, act, JSON.stringify(meta)),
    );
  }
  if (stmts.length) {
    const res = await db.batch(stmts);
    const n = res.reduce((k, r) => k + (r.meta.changes ? 1 : 0), 0);
    out.queued += n;
    job.queued += n;
    job.alreadyHad = (job.alreadyHad ?? 0) + (stmts.length - n);
  }
  // Done with this workspace when the list is older than the period (or very deep); else next page.
  // A past day sits behind every newer chat in the list (newest first), so this goes much deeper.
  if (older || ws.offset / LIST_PAGE_SIZE + 1 >= BACKFILL_MAX_PAGES) {
    const why = endOfList ? 'end of the ICX list' : older ? 'reached chats older than the period' : 'searched as deep as allowed';
    job.done = [...(job.done ?? []), { workspace: ws.key, pages: ws.offset / LIST_PAGE_SIZE + 1, why }];
    job.workspaces.shift();
    job.reachedMs = undefined; // the next currency starts from its newest chats
  } else ws.offset += LIST_PAGE_SIZE;
  if (!job.workspaces.length) {
    // Kept for the reading check: what the last search found and why it stopped.
    finalStmts.push(
      db
        .prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('backfill_last', ?1)`)
        .bind(JSON.stringify({ fromMs: job.fromMs, toMs: job.toMs, queued: job.queued, alreadyHad: job.alreadyHad ?? 0, done: job.done ?? [], finishedAt: new Date(now).toISOString() })),
    );
  }
  finalStmts.push(saveBackfillStatement(db, job.workspaces.length ? job : null));
  void now;
}

/**
 * Missing chats are read again without anyone pressing a button: every 3 hours the last 7 finished days are
 * compared with ICX's own counts (agent-handled chats), and when chats are missing and no "read missing chats"
 * job is running, one is started for those days.
 */
export async function autoBackfillIfDue(db: D1Database, now = Date.now()): Promise<void> {
  const last = await db.prepare(`SELECT value FROM icx_state WHERE key = 'auto_backfill_at'`).first<{ value: string }>();
  if (last && now - Number(last.value) < 3 * 3_600_000) return;
  await db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('auto_backfill_at', ?1)`).bind(String(now)).run();
  if (await getBackfill(db)) return; // one is running
  const off = BUSINESS_UTC_OFFSET_HOURS * 3_600_000;
  const today = new Date(now + off).toISOString().slice(0, 10);
  const from = new Date(now + off - 14 * 86_400_000).toISOString().slice(0, 10);
  const { results } = await db
    .prepare(
      `SELECT c.date, SUM(c.agent) AS icx,
              (SELECT COUNT(*) FROM chat_sessions s JOIN agents a ON a.id = s.agent_id
                WHERE s.source = 'icx' AND s.conversation_date = c.date AND a.kind <> 'bot') AS stored
         FROM icx_daily_counts c WHERE c.date >= ?1 AND c.date < ?2 GROUP BY c.date ORDER BY c.date`,
    )
    .bind(from, today)
    .all<{ date: string; icx: number; stored: number }>();
  const started = await db.prepare(`SELECT MIN(conversation_date) AS d FROM chat_sessions WHERE source = 'icx'`).first<{ d: string | null }>();
  const missing = results.filter((r) => (!started?.d || r.date >= started.d) && r.icx - r.stored > Math.max(5, r.icx * 0.01)).map((r) => r.date);
  if (!missing.length) return;
  const config = await getReaderConfig(db);
  const fromMs = Date.parse(`${missing[0]}T00:00:00Z`) - off;
  const toMs = Date.parse(`${missing[missing.length - 1]}T23:59:59.999Z`) - off;
  const job: BackfillJob = {
    workspaces: config.workspaces.filter((w) => w.enabled).map((w) => ({ id: w.id, key: w.key, offset: 0 })),
    fromMs,
    toMs,
    queued: 0,
    startedAt: new Date(now).toISOString(),
  };
  await saveBackfillStatement(db, job).run();
}

const EARLIER_SCAN_KEY = 'earlier_chats_scan';
/** How far back a player's earlier chats are looked for while reading (days). */
const EARLIER_WINDOW_DAYS = 14;
/** A chat that is still open is looked at again after this long. */
const NOT_FINISHED_WAIT_MS = 15 * 60_000;
/**
 * One pass over the players of the last 8 days: ICX lists only each player's latest chat, so their earlier
 * chats were never read. Each player's history (newest first, back 8 days) shows those chats; any not stored
 * is queued as a missing chat. ~15 players a minute (1–3 requests each), within the request budget.
 */
async function earlierChatsScanStep(db: D1Database, client: IcxClient, now: number, logError: LogError) {
  const r = await db.prepare(`SELECT value FROM icx_state WHERE key = ?1`).bind(EARLIER_SCAN_KEY).first<{ value: string }>();
  if (!r) return;
  let st: { cursor: string; since: number; found: number; players: number };
  try {
    st = JSON.parse(r.value);
  } catch {
    st = { cursor: '', since: 0, found: 0, players: 0 };
  }
  if (!st.since) {
    // From the first day read (or 14 days back at most): every day the reading check counts.
    const first = await db.prepare(`SELECT MIN(conversation_date) AS d FROM chat_sessions WHERE source = 'icx'`).first<{ d: string | null }>();
    const fromFirst = first?.d ? Date.parse(`${first.d}T00:00:00Z`) - 8 * 3_600_000 : now - EARLIER_WINDOW_DAYS * 86_400_000;
    st = { cursor: '', since: Math.max(fromFirst, now - EARLIER_WINDOW_DAYS * 86_400_000), found: 0, players: 0 };
  }
  const { results } = await db
    .prepare(
      `SELECT json_extract(meta_json, '$.customerId') AS cid, session_id AS sid, workspace_key AS ws, MAX(activity_ms) AS act
         FROM icx_queue WHERE activity_ms >= ?1 AND COALESCE(json_extract(meta_json, '$.customerId'), '') > ?2
        GROUP BY cid ORDER BY cid LIMIT 25`,
    )
    .bind(st.since, st.cursor)
    .all<{ cid: string; sid: string; ws: string; act: number }>();
  if (results.length === 0) {
    await db.prepare(`DELETE FROM icx_state WHERE key = ?1`).bind(EARLIER_SCAN_KEY).run();
    return;
  }
  const stmts: D1PreparedStatement[] = [];
  for (const p of results) {
    const found = new Map<string, number>();
    try {
      for (let page = 0; page < 10; page++) {
        const batch = await client.customerHistoryPage(p.cid, page * HISTORY_PAGE_SIZE);
        let oldest = Infinity;
        for (const m of batch) {
          const t = extractTime(m) ?? 0;
          oldest = Math.min(oldest, t);
          const sid = messageSessionId(m);
          if (sid && sid !== p.sid && t >= st.since && t > (found.get(sid) ?? 0)) found.set(sid, t);
        }
        if (batch.length < HISTORY_PAGE_SIZE || oldest < st.since) break;
      }
    } catch (e) {
      if (e instanceof IcxError && e.kind === 'budget') break; // next minute
      logError(e instanceof IcxError ? e.kind : 'history', (e as Error).message, p.sid, p.ws);
    }
    st.cursor = p.cid;
    st.players++;
    for (const [sid, act] of found) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO icx_queue (session_id, workspace_key, activity_ms, meta_json, low_priority)
             SELECT ?1, ?2, ?3, ?4, 1 WHERE NOT EXISTS (SELECT 1 FROM chat_sessions WHERE source = 'icx' AND external_chat_id = ?1)
             ON CONFLICT(session_id) DO NOTHING`,
          )
          .bind(sid, p.ws, act, JSON.stringify({ customerId: p.cid, sibling: true })),
      );
    }
  }
  if (stmts.length) {
    const res = await db.batch(stmts);
    st.found += res.reduce((k, x) => k + (x.meta.changes ? 1 : 0), 0);
  }
  await db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES (?1, ?2)`).bind(EARLIER_SCAN_KEY, JSON.stringify(st)).run();
}

const PLAYER_SCAN_KEY = 'player_id_scan';
/**
 * Player IDs of stored chats are corrected from the ICX chat list (each list item carries
 * customer.metadata.user_id, the DI User ID): one request covers 100 chats and only changed rows are written,
 * so all chats of the last 31 days are corrected within hours, without reading any chat again.
 */
async function playerIdScanStep(db: D1Database, client: IcxClient, config: ReaderConfig, now: number, logError: LogError) {
  const r = await db.prepare(`SELECT value FROM icx_state WHERE key = ?1`).bind(PLAYER_SCAN_KEY).first<{ value: string }>();
  if (!r) return;
  let job: { workspaces: { id: string; key: string; offset: number }[]; untilMs: number; fixed: number };
  try {
    job = JSON.parse(r.value);
  } catch {
    job = { workspaces: [], untilMs: 0, fixed: 0 };
  }
  if (!job.workspaces) {
    job = { workspaces: config.workspaces.filter((w) => w.enabled).map((w) => ({ id: w.id, key: w.key, offset: 0 })), untilMs: now - 31 * 86_400_000, fixed: 0 };
  }
  for (let hop = 0; hop < 6 && job.workspaces.length; hop++) {
    const ws = job.workspaces[0]!;
    let page: unknown[];
    try {
      page = await client.listSessions(ws.id, ws.offset, config.statuses);
    } catch (e) {
      if (e instanceof IcxError && e.kind === 'budget') break;
      logError(e instanceof IcxError ? e.kind : 'list', (e as Error).message, null, ws.key);
      break;
    }
    const stmts: D1PreparedStatement[] = [];
    let oldest = Infinity;
    for (const s of page) {
      const id = isObject(s) ? String(s.id ?? '') : '';
      const name = customerNameOf(s);
      const act = activityMs(s);
      if (act) oldest = Math.min(oldest, act);
      if (!id || !name) continue;
      stmts.push(
        db
          .prepare(`UPDATE chat_sessions SET customer_username = ?2 WHERE source = 'icx' AND external_chat_id = ?1 AND customer_username IS NOT ?2`)
          .bind(id, name),
      );
    }
    if (stmts.length) {
      const res = await db.batch(stmts);
      job.fixed += res.reduce((k, x) => k + (x.meta.changes ? 1 : 0), 0);
    }
    if (page.length < LIST_PAGE_SIZE || oldest < job.untilMs || ws.offset / LIST_PAGE_SIZE + 1 >= 2500) job.workspaces.shift();
    else ws.offset += LIST_PAGE_SIZE;
  }
  if (job.workspaces.length)
    await db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES (?1, ?2)`).bind(PLAYER_SCAN_KEY, JSON.stringify(job)).run();
  else await db.prepare(`DELETE FROM icx_state WHERE key = ?1`).bind(PLAYER_SCAN_KEY).run();
}

/** A chat with messages stored as system messages that hold real text (an agent ICX did not name). */
export const UNNAMED_TEXT_SQL = `source = 'icx' AND EXISTS (SELECT 1 FROM json_each(messages_json) j
  WHERE json_extract(j.value, '$.sender') = 'system' AND length(trim(json_extract(j.value, '$.content'))) > 15
    AND trim(json_extract(j.value, '$.content')) NOT LIKE '[%')`;

/** True when stored messages include such a system message (checked when a chat is opened). */
export function hasUnnamedText(messages: unknown[]): boolean {
  return messages.some((m) => {
    const x = m as { sender?: string; content?: string };
    const t = (x.content ?? '').trim();
    return x.sender === 'system' && t.length > 15 && !t.startsWith('[');
  });
}

/** Re-reads one chat from ICX first in line (the next run, within about a minute); at most once an hour per chat. */
export async function rereadNow(db: D1Database, externalChatId: string, workspace: string | null): Promise<boolean> {
  const r = await db
    .prepare(
      `INSERT INTO icx_queue (session_id, workspace_key, activity_ms, meta_json, reread, low_priority) VALUES (?1, ?2, 0, '{}', 1, 0)
       ON CONFLICT(session_id) DO UPDATE SET status = 'pending', attempts = 0, next_try_ms = 0, last_error = NULL, reread = 1, low_priority = 0,
         activity_ms = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE (icx_queue.status <> 'pending' OR icx_queue.low_priority >= 1)
         AND icx_queue.updated_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')`,
    )
    .bind(externalChatId, workspace || 'INR')
    .run();
  return (r.meta.changes ?? 0) > 0;
}

/**
 * One-time: chats where a second agent's messages were stored as "Unknown sender" (system) are read
 * again, after new chats and with spare capacity, so those messages count as the agent's.
 */
export async function rereadUnknownSendersIfPending(db: D1Database): Promise<void> {
  const flag = await db.prepare(`SELECT value FROM icx_state WHERE key = 'reread_unknown_senders'`).first<{ value: string }>();
  if (flag?.value !== '1') return;
  await queueReread(db, 500, `${UNNAMED_TEXT_SQL} AND reviewed_at IS NULL`, [], true);
  await db.prepare(`DELETE FROM icx_state WHERE key = 'reread_unknown_senders'`).run();
}

/**
 * One-time: every stored ICX chat without a player name is read again (newest first, after new chats and only
 * with spare capacity), so it gets the name ICX shows. Queued 500 at a time while fewer than 300 are waiting.
 */
export async function rereadMissingUsernamesIfPending(db: D1Database): Promise<void> {
  const flag = await db.prepare(`SELECT value FROM icx_state WHERE key = 'reread_missing_usernames'`).first<{ value: string }>();
  if (!flag?.value) return;
  const waiting = await db.prepare(`SELECT COUNT(*) AS n FROM icx_queue WHERE status = 'pending' AND low_priority = 2`).first<{ n: number }>();
  if ((waiting?.n ?? 0) >= 300) return;
  const queued = await queueReread(
    db,
    500,
    `messages_json IS NOT NULL AND ended_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-31 days')
     AND external_chat_id NOT IN (SELECT session_id FROM icx_queue WHERE updated_at >= ?1)`,
    [flag.value],
    true,
  );
  if (queued === 0) await db.prepare(`DELETE FROM icx_state WHERE key = 'reread_missing_usernames'`).run();
}

/** How long after a chat is stored it is read once more (a chat ICX later re-opens gets its last messages). */
const SETTLE_AFTER_MS = 2 * 3_600_000;

/**
 * Every stored ICX chat is read once more about two hours after it was stored (not reviewed ones): ICX sometimes
 * adds messages to a chat after it was listed as closed, and lists only each player's latest chat, so those
 * messages were never seen. A newer version replaces the stored one and is checked again. Runs at most every
 * 10 minutes, 60 chats at a time, only while few low-priority chats wait.
 */
export async function queueSettleRereads(db: D1Database, now = Date.now()): Promise<number> {
  const st = await db.prepare(`SELECT key, value FROM icx_state WHERE key IN ('settle_cursor', 'settle_last_run')`).all<{ key: string; value: string }>();
  const get = (k: string) => st.results.find((r) => r.key === k)?.value;
  if (now - Number(get('settle_last_run') ?? 0) < 10 * 60_000) return 0;
  await db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('settle_last_run', ?1)`).bind(String(now)).run();
  const waiting = await db.prepare(`SELECT COUNT(*) AS n FROM icx_queue WHERE status = 'pending' AND low_priority = 2`).first<{ n: number }>();
  if ((waiting?.n ?? 0) >= 200) return 0;
  const until = new Date(now - SETTLE_AFTER_MS).toISOString();
  const from = get('settle_cursor') ?? until; // first run: from now on (the migration sets an earlier start)
  const { results } = await db
    .prepare(
      `SELECT external_chat_id AS id, COALESCE(workspace, '') AS ws, created_at AS at FROM chat_sessions
        WHERE source = 'icx' AND created_at > ?1 AND created_at <= ?2 AND reviewed_at IS NULL
        ORDER BY created_at LIMIT 60`,
    )
    .bind(from, until)
    .all<{ id: string; ws: string; at: string }>();
  const next = results.length === 60 ? results[results.length - 1]!.at : until;
  const stmts = results.map((r) =>
    db
      .prepare(
        `INSERT INTO icx_queue (session_id, workspace_key, activity_ms, meta_json, reread, low_priority) VALUES (?1, ?2, ?3, '{}', 1, 2)
         ON CONFLICT(session_id) DO UPDATE SET status = 'pending', attempts = 0, next_try_ms = 0, last_error = NULL, reread = 1,
           low_priority = MIN(icx_queue.low_priority, 2), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE icx_queue.status <> 'pending'`,
      )
      .bind(r.id, r.ws || 'INR', now),
  );
  stmts.push(db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('settle_cursor', ?1)`).bind(next));
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return results.length;
}

/**
 * One-time: chats found in a player's history were stored without checking that they were finished, so some
 * were stored half-way (e.g. the agent's "are you still connected?" and closing messages missing). Every such
 * chat of the last 30 days is read again, after new chats and only with spare capacity.
 */
export async function rereadSiblingsIfPending(db: D1Database): Promise<void> {
  const flag = await db.prepare(`SELECT value FROM icx_state WHERE key = 'reread_siblings'`).first<{ value: string }>();
  if (!flag?.value) return;
  const waiting = await db.prepare(`SELECT COUNT(*) AS n FROM icx_queue WHERE status = 'pending' AND low_priority = 2`).first<{ n: number }>();
  if ((waiting?.n ?? 0) >= 300) return;
  const queued = await queueReread(
    db,
    500,
    `external_chat_id IN (SELECT session_id FROM icx_queue WHERE meta_json LIKE '%"sibling":true%' AND status <> 'pending' AND updated_at < ?1)`,
    [flag.value],
    true,
  );
  if (queued === 0) await db.prepare(`DELETE FROM icx_state WHERE key = 'reread_siblings'`).run();
}

/** One-time: chats whose media were stored without a link ("[voice]", "[attachment]" …) are read again. */
export async function rereadMediaIfPending(db: D1Database): Promise<void> {
  const flag = await db.prepare(`SELECT value FROM icx_state WHERE key = 'reread_media'`).first<{ value: string }>();
  if (flag?.value !== '1') return;
  await queueReread(
    db,
    300,
    `(messages_json LIKE '%"[voice]"%' OR messages_json LIKE '%"[attachment]"%' OR messages_json LIKE '%"[image]"%'
      OR messages_json LIKE '%"[file]"%' OR messages_json LIKE '%"[video]"%')`,
  );
  await db.prepare(`DELETE FROM icx_state WHERE key = 'reread_media'`).run();
}
