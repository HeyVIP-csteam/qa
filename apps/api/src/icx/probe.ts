/**
 * Connection test for the ICX page. Signs in, lists a few chats per workspace, reads one finished
 * chat and reports what came back: status values, field names, how each sender was classified.
 * Read-only; nothing is stored except the new access token.
 */
import type { Env } from '../env';
import { IcxClient, type FetchFn } from './client';
import { getReaderConfig } from './config';
import { keysOf, sessionStatus, summarizeFields, playerFieldsOf, sessionFromDetail, messageSessionId, extractTime } from './extract';
import { metaFromSession, readOne } from './sync';

export interface ProbeWorkspace {
  key: string;
  ok: boolean;
  error?: string;
  /** Status values seen in the newest chats (any status). */
  statusCounts: Record<string, number>;
  /** Newest chats matching the configured statuses. */
  matching: number;
  sessionFields: string[];
  /** Field values of the sample chat (content-free summary), to find brand / channel fields. */
  sessionSummary?: Record<string, string>;
  detailSummary?: Record<string, string>;
  /** Player fields with values (to find where ICX keeps the DI User ID). */
  playerFields?: Record<string, string>;
  sample?: {
    sessionId: string;
    channel: string;
    brand: string;
    agent: string;
    agentId: string;
    /** Never assigned to an agent: passed over unless "Read bot-only chats" is on. */
    botOnly: boolean;
    historyPages: number;
    messageFields: string[];
    messagesCarrySessionId: boolean;
    filteredOut: number;
    messageCount: number;
    senders: Record<string, number>;
    unresolvedSenders: number;
    preview: { time: string; sender: string; rule: string; name: string; text: string; fields: Record<string, string> }[];
  };
}

export interface ProbeResult {
  login: { ok: boolean; error?: string };
  workspaces: ProbeWorkspace[];
  icxRequests: number;
}

export async function probeConnection(env: Env, opts: { fetch?: FetchFn } = {}): Promise<ProbeResult> {
  const config = await getReaderConfig(env.DB);
  const client = new IcxClient(env.DB, env.PASSWORD_PEPPER, { fetch: opts.fetch, maxRequests: 24, ignoreLoginBackoff: true });
  const result: ProbeResult = { login: { ok: false }, workspaces: [], icxRequests: 0 };
  try {
    await client.login();
    result.login.ok = true;
  } catch (e) {
    result.login.error = (e as Error).message;
    result.icxRequests = client.requests;
    return result;
  }

  for (const ws of config.workspaces.filter((w) => w.enabled)) {
    const pw: ProbeWorkspace = { key: ws.key, ok: false, statusCounts: {}, matching: 0, sessionFields: [] };
    result.workspaces.push(pw);
    try {
      const any = await client.listSessions(ws.id, 0, [], 20);
      for (const s of any) {
        const st = sessionStatus(s) || '(none)';
        pw.statusCounts[st] = (pw.statusCounts[st] ?? 0) + 1;
      }
      pw.sessionFields = keysOf(any[0]);
      const finished = await client.listSessions(ws.id, 0, config.statuses, 5);
      const wanted = new Set(config.statuses);
      const matching = finished.filter((s) => !sessionStatus(s) || wanted.has(sessionStatus(s)));
      pw.matching = matching.length;
      pw.ok = true;
      const first = matching[0] as { id?: unknown } | undefined;
      if (first?.id) {
        const id = String(first.id);
        const meta = metaFromSession(first);
        pw.sessionSummary = summarizeFields(first);
        const learned = new Map<string, string>();
        const built = await readOne(client, id, meta, new Map(), learned);
        if (built.detailSummary) pw.detailSummary = built.detailSummary;
        const pf: Record<string, string> = { ...playerFieldsOf(first, 'list.'), ...built.playerFields };
        try {
          const d = sessionFromDetail(await client.sessionDetail(id));
          if (d) playerFieldsOf(d, 'detail.', pf);
        } catch {
          /* the detail is optional here */
        }
        pw.playerFields = pf;
        // The player's history: does it hold their other chats, and how are messages tied to a chat?
        try {
          const custId = meta.customerId || String((first as Record<string, unknown>).customer_id ?? '');
          const hist: unknown[] = [];
          for (let p = 0; p < 4; p++) {
            const b = await client.historyPage(id, custId, p * 50);
            hist.push(...b);
            if (b.length < 50) break;
          }
          const ids = new Map<string, number>();
          let withId = 0;
          const keyHits: Record<string, number> = {};
          for (const m of hist) {
            const sid = messageSessionId(m);
            if (sid) {
              withId++;
              ids.set(sid, (ids.get(sid) ?? 0) + 1);
            }
            if (m && typeof m === 'object') for (const k of Object.keys(m)) if (/session|conversation|chat_id|ticket/i.test(k)) keyHits[k] = (keyHits[k] ?? 0) + 1;
          }
          const times = hist.map((m) => extractTime(m) ?? 0).filter(Boolean);
          pf['history: messages read (4 pages max)'] = String(hist.length);
          pf['history: messages with a chat id'] = String(withId);
          pf['history: different chat ids'] = `${ids.size} (${[...ids.entries()].map(([k, n]) => `${k.slice(0, 8)}…${k === id ? ' (this chat)' : ''}: ${n}`).join(', ')})`;
          pf['history: chat-like field names'] = Object.entries(keyHits).map(([k, n]) => `${k} (${n})`).join(', ') || '(none)';
          if (times.length) pf['history: time span'] = `${new Date(Math.min(...times)).toISOString().slice(0, 16)} → ${new Date(Math.max(...times)).toISOString().slice(0, 16)}`;
          // Other ways to reach a player's earlier chats (ICX lists only "is_last_session" chats).
          const tryList = async (label: string, extra: string) => {
            try {
              const out = await client.get(
                `/chat-sessions/list?limit=50&offset=0&workspace_id=${encodeURIComponent(ws.id)}&sort_name=last_message_at&sort_by=DESC${extra}`,
                'list',
              );
              const arr = (Array.isArray((out as { data?: { data?: unknown[] } })?.data?.data) ? (out as { data: { data: unknown[] } }).data.data : []) as Record<string, unknown>[];
              const last = arr.filter((x) => x.is_last_session === true).length;
              const notLast = arr.filter((x) => x.is_last_session === false).length;
              const mine = arr.filter((x) => (x.customer as { id?: string } | undefined)?.id === custId || x.from_user_id === custId).length;
              pf[`try ${label}`] = `${arr.length} chats (latest-of-player ${last}, earlier ${notLast}${custId ? `, this player ${mine}` : ''})`;
            } catch (e) {
              pf[`try ${label}`] = `error: ${(e as Error).message.slice(0, 120)}`;
            }
          };
          await tryList('list (as now)', '&is_mentioned=false&is_banned=false');
          await tryList('list is_last_session=false', '&is_last_session=false');
          await tryList('list is_last_session=all', '&is_last_session=all');
          await tryList('list of this player', `&customer_id=${encodeURIComponent(custId)}`);
          await tryList('list of this player (from_user_id)', `&from_user_id=${encodeURIComponent(custId)}`);
          try {
            const out = await client.get(`/messages/conversation/customer?limit=50&offset=0&customer_id=${encodeURIComponent(custId)}&order=desc`, 'history');
            const arr = (Array.isArray((out as { data?: unknown[] })?.data) ? (out as { data: unknown[] }).data : Array.isArray((out as { data?: { data?: unknown[] } })?.data?.data) ? (out as { data: { data: unknown[] } }).data.data : []) as unknown[];
            const sids = new Set(arr.map((m) => messageSessionId(m)).filter(Boolean));
            pf['try history without chat id'] = `${arr.length} messages, ${sids.size} different chats`;
          } catch (e) {
            pf['try history without chat id'] = `error: ${(e as Error).message.slice(0, 120)}`;
          }
          // The list item for the same player: their number of chats ICX shows elsewhere, if any.
          for (const k of ['total_sessions', 'session_count', 'sessions_count', 'conversation_count', 'total_conversations']) {
            const v = (first as Record<string, unknown>)[k];
            if (v != null) pf[`list.${k}`] = String(v);
          }
        } catch (e) {
          pf['history: error'] = (e as Error).message.slice(0, 200);
        }
        const senders: Record<string, number> = {};
        for (const m of built.raw.messages) senders[m.sender] = (senders[m.sender] ?? 0) + 1;
        pw.sample = {
          sessionId: id,
          channel: built.meta.channel,
          brand: built.meta.bot,
          agent: built.raw.agent.name,
          agentId: built.raw.agent.id,
          botOnly: !built.meta.assignee,
          historyPages: built.pages,
          messageFields: built.messageFields,
          messagesCarrySessionId: built.carriesSessionId,
          filteredOut: built.filteredOut,
          messageCount: built.raw.messages.length,
          senders,
          unresolvedSenders: built.unresolved,
          preview: built.raw.messages.slice(-10).map((m, i, arr) => ({
            time: m.sentAt,
            sender: m.sender,
            rule: built.rules[built.rules.length - arr.length + i] ?? '',
            name: m.senderName ?? '',
            text: m.content.slice(0, 120),
            fields: built.lastFieldSummaries[built.lastFieldSummaries.length - arr.length + i] ?? {},
          })),
        };
      }
    } catch (e) {
      pw.error = (e as Error).message;
    }
  }
  result.icxRequests = client.requests;
  return result;
}
