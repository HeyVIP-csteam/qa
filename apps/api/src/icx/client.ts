/**
 * Read-only client for the ICX Genie backend: sign-in, session list, session detail, message
 * history, user lookup. Same endpoints, query parameters and headers as the busy-message script.
 * It never sends messages and never opens the Socket.IO connection.
 *
 * Token handling follows the script: reuse the stored token; on HTTP 401 adopt a newer stored token
 * if there is one, otherwise sign in once more. Signing in again with the same account elsewhere
 * cancels this token, which is why the QA system needs its own Genie account.
 */
import { HISTORY_PAGE_SIZE, ICX_API_BASE, ICX_REPORT_BASE, ICX_WEB_ORIGIN, LIST_PAGE_SIZE, MAX_ICX_REQUESTS_PER_RUN } from './config';
import { extractArray, parseAccessToken, userNameFromResponse } from './extract';
import { STATE_KEYS, getState, openJson, sealJson, setStateStmt, type GenieCredentials, type GenieToken } from './secrets';

export class IcxError extends Error {
  constructor(
    public kind: 'login' | 'list' | 'detail' | 'history' | 'user' | 'teams' | 'budget' | 'config' | 'network',
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

/** After a failed sign-in, automatic runs wait this long before trying again (protects the Genie account from lock-out). */
export const LOGIN_BACKOFF_MS = 15 * 60_000;
/** Pause after ICX answers 429 (too many requests) without a Retry-After header. */
export const RATE_PAUSE_MS = 5 * 60_000;
export const RATE_PAUSE_KEY = 'icx_rate_paused_until';

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export class IcxClient {
  requests = 0;
  private token: string | null = null;
  logins = 0;

  constructor(
    private db: D1Database,
    private pepper: string | undefined,
    private opts: { fetch?: FetchFn; maxRequests?: number; ignoreLoginBackoff?: boolean } = {},
  ) {}

  private get fetchFn(): FetchFn {
    return this.opts.fetch ?? ((u, i) => fetch(u, i));
  }

  private async raw(url: string, init: RequestInit, kind: IcxError['kind']): Promise<Response> {
    if (this.requests >= (this.opts.maxRequests ?? MAX_ICX_REQUESTS_PER_RUN)) throw new IcxError('budget', 'request budget for this run used up');
    this.requests++;
    let res: Response;
    try {
      res = await this.fetchFn(url, init);
    } catch (e) {
      throw new IcxError(kind === 'login' ? 'login' : 'network', `cannot reach ICX: ${(e as Error).message}`.slice(0, 300));
    }
    if (res.status === 429) {
      // ICX asks us to slow down: stop this run and pause all reading for a while (Retry-After, else 5 minutes).
      const after = Number(res.headers.get('Retry-After'));
      const ms = Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 60 * 60_000) : RATE_PAUSE_MS;
      const until = Date.now() + ms;
      await this.db.batch([setStateStmt(this.db, RATE_PAUSE_KEY, String(until))]);
      this.requests = Number.MAX_SAFE_INTEGER;
      throw new IcxError('budget', `ICX asked to slow down (HTTP 429); reading paused until ${new Date(until).toISOString()}`, 429);
    }
    return res;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { Accept: 'application/json, text/plain, */*', Origin: ICX_WEB_ORIGIN, Referer: `${ICX_WEB_ORIGIN}/`, 'Cache-Control': 'no-cache', ...extra };
  }

  async login(): Promise<string> {
    const creds = await openJson<GenieCredentials>(this.pepper, await getState(this.db, STATE_KEYS.credentials));
    if (!creds?.email || !creds.password) throw new IcxError('config', 'Genie account is not set');
    if (!this.opts.ignoreLoginBackoff) {
      const until = Number((await getState(this.db, STATE_KEYS.loginBlockedUntil)) ?? 0);
      if (until > Date.now()) throw new IcxError('login', `sign-in paused after a failed attempt until ${new Date(until).toISOString()}`);
    }
    this.logins++;
    const res = await this.raw(
      `${ICX_API_BASE}/auth/sign-in`,
      { method: 'POST', headers: this.headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ email: creds.email, password: creds.password }) },
      'login',
    );
    const text = await res.text();
    if (!res.ok) {
      await this.db.batch([setStateStmt(this.db, STATE_KEYS.loginBlockedUntil, String(Date.now() + LOGIN_BACKOFF_MS))]);
      throw new IcxError('login', `sign-in failed (HTTP ${res.status}): ${text.slice(0, 200)}`, res.status);
    }
    let token = '';
    try {
      token = parseAccessToken(JSON.parse(text));
    } catch {
      /* handled below */
    }
    if (!token) throw new IcxError('login', 'sign-in response has no access token');
    this.token = token;
    await this.db.batch([
      setStateStmt(this.db, STATE_KEYS.token, await sealJson(this.pepper, { token, savedAt: Date.now() } satisfies GenieToken)),
      setStateStmt(this.db, STATE_KEYS.loginBlockedUntil, '0'),
    ]);
    return token;
  }

  private async currentToken(): Promise<string> {
    if (this.token) return this.token;
    const stored = await openJson<GenieToken>(this.pepper, await getState(this.db, STATE_KEYS.token));
    if (stored?.token) return (this.token = stored.token);
    return this.login();
  }

  /** GET with bearer token; one recovery on 401 (newer stored token, else a fresh sign-in). */
  async get(path: string, kind: IcxError['kind']): Promise<unknown> {
    let token = await this.currentToken();
    let res = await this.raw(path.startsWith('https://') ? path : `${ICX_API_BASE}${path}`, { method: 'GET', headers: this.headers({ Authorization: `Bearer ${token}` }) }, kind);
    if (res.status === 401) {
      const stored = await openJson<GenieToken>(this.pepper, await getState(this.db, STATE_KEYS.token));
      token = stored?.token && stored.token !== token ? (this.token = stored.token) : await this.login();
      res = await this.raw(path.startsWith('https://') ? path : `${ICX_API_BASE}${path}`, { method: 'GET', headers: this.headers({ Authorization: `Bearer ${token}` }) }, kind);
    }
    const text = await res.text();
    if (!res.ok) throw new IcxError(kind, `HTTP ${res.status}: ${text.slice(0, 200)}`, res.status);
    try {
      return JSON.parse(text || '{}');
    } catch {
      throw new IcxError(kind, 'response is not JSON');
    }
  }

  /** One page of sessions, newest last-message first. statuses empty = any status. */
  async listSessions(workspaceId: string, offset: number, statuses: string[], limit = LIST_PAGE_SIZE): Promise<unknown[]> {
    const q = [
      `limit=${limit}`,
      `offset=${offset}`,
      `workspace_id=${encodeURIComponent(workspaceId)}`,
      'sort_name=last_message_at',
      'sort_by=DESC',
      ...statuses.map((s) => `status[]=${encodeURIComponent(s)}`),
      'is_mentioned=false',
      'is_banned=false',
    ].join('&');
    return extractArray(await this.get(`/chat-sessions/list?${q}`, 'list'), ['data', 'sessions']);
  }

  /** ICX Genie's Conversation Report for one GMT+8 day: total, agent-handled and bot-only chats. */
  async conversationOverview(workspaceId: string, day: string): Promise<{ total: number; agent: number; bot: number }> {
    const q = [`local_start_at=${encodeURIComponent(`${day} 00:00:00`)}`, `local_end_at=${encodeURIComponent(`${day} 23:59:59`)}`, 'timezone=8'].join('&');
    const out = (await this.get(`${ICX_REPORT_BASE}/reports/workspaces/${encodeURIComponent(workspaceId)}/conversations/overview?${q}`, 'list')) as {
      data?: { total_conversations?: unknown; agent_handled_conversations?: unknown; bot_only_conversations?: unknown };
    };
    const d = out?.data ?? {};
    const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : NaN);
    const total = num(d.total_conversations);
    if (!Number.isFinite(total)) throw new IcxError('list', 'Conversation Report answer has no total_conversations');
    return { total, agent: num(d.agent_handled_conversations) || 0, bot: num(d.bot_only_conversations) || 0 };
  }

  async sessionDetail(sessionId: string): Promise<unknown> {
    return this.get(`/chat-sessions/${encodeURIComponent(sessionId)}`, 'detail');
  }

  async historyPage(sessionId: string, customerId: string, offset: number): Promise<unknown[]> {
    const q = [`limit=${HISTORY_PAGE_SIZE}`, `offset=${offset}`, `customer_id=${encodeURIComponent(customerId)}`, `session_id=${encodeURIComponent(sessionId)}`, 'order=desc'].join('&');
    return extractArray(await this.get(`/messages/conversation/customer?${q}`, 'history'), ['data', 'messages']);
  }

  /**
   * A player's whole history, every chat (newest first). Without a chat id ICX returns all of the player's
   * chats; with one (historyPage) only that chat's messages.
   */
  async customerHistoryPage(customerId: string, offset: number): Promise<unknown[]> {
    const q = [`limit=${HISTORY_PAGE_SIZE}`, `offset=${offset}`, `customer_id=${encodeURIComponent(customerId)}`, 'order=desc'].join('&');
    return extractArray(await this.get(`/messages/conversation/customer?${q}`, 'history'), ['data', 'messages']);
  }

  /** The active teams of a workspace, each with its members (Team settings page in ICX). */
  async teams(workspaceId: string): Promise<unknown[]> {
    const q = ['limit=100', 'offset=0', `workspace_id=${encodeURIComponent(workspaceId)}`, 'activate_state=active', 'sort_by=name', 'sort_order=asc'].join('&');
    return extractArray(await this.get(`/teams?${q}`, 'teams'), ['data', 'teams']);
  }

  /**
   * Members of a workspace with their online status and last activity (Team settings page in ICX).
   * The page's own request is tried first; `path` is the one that worked last time.
   */
  async members(workspaceId: string, offset: number, path?: string): Promise<{ list: unknown[]; path: string }> {
    const ws = encodeURIComponent(workspaceId);
    // The ICX team panel's own request: GET /api/v1/workspaces/{ws}/members, with no paging (paging parameters give 400).
    const paths = [`/workspaces/${ws}/members`, path, `/members?workspace_id=${ws}`].filter((p): p is string => !!p && p.includes(ws));
    let last: unknown = null;
    for (const p of [...new Set(paths)]) {
      try {
        const paged = p.includes('?');
        if (!paged && offset > 0) return { list: [], path: p };
        const out = await this.get(paged ? `${p}&limit=100&offset=${offset}` : p, 'teams');
        return { list: extractArray(out, ['data', 'members', 'users']), path: p };
      } catch (e) {
        last = e;
        if (e instanceof IcxError && (e.kind === 'login' || e.kind === 'config' || e.kind === 'budget')) throw e;
      }
    }
    throw last ?? new IcxError('teams', 'members list not available');
  }

  async userName(userId: string): Promise<string> {
    return userNameFromResponse(await this.get(`/users/${encodeURIComponent(userId)}`, 'user'));
  }
}
