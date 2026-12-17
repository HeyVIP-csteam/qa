import { z } from 'zod';

export const ICX_API_BASE = 'https://be-cs002.icxglobal.ai/api/v1';
/** ICX Genie's reports (Data Center → Conversation Report). */
export const ICX_REPORT_BASE = 'https://be-cs002.icxglobal.ai/api/v3';
export const ICX_WEB_ORIGIN = 'https://cs002.icxglobal.ai';
/** A chat in the ICX Genie help desk (address taken from ICX Genie itself). */
export const DEFAULT_CHAT_LINK = `${ICX_WEB_ORIGIN}/workspaces/{workspaceId}/help-desk?t=live-chat&member_id={agentId}&team_id={teamId}&session_id={chatId}`;

/** Free plan: at most 50 outbound requests per invocation. The reader stays well under that. */
export const MAX_ICX_REQUESTS_PER_RUN = 60;
/** Requests per run once there is nothing to catch up (no new or missing chats waiting, no backfill). */
export const QUIET_ICX_REQUESTS_PER_RUN = 30;
export const LIST_PAGE_SIZE = 100;
export const HISTORY_PAGE_SIZE = 50;
/** 20 pages x 50 = 1,000 messages; longer chats are stored up to this point and flagged. */
export const HISTORY_MAX_PAGES = 20;
/** A scan never walks deeper than this many list pages; it then starts again from the newest. */
export const MAX_SCAN_PAGES = 100;
/** "Read a past period": pages per currency it may list (100 chats a page, newest first). */
export const BACKFILL_MAX_PAGES = 800;
/** A chat that fails this many times is parked as "failed" (can be retried from the page). */
export const MAX_ATTEMPTS = 5;
/** Minimum gap between two runs (cron fires every minute; "Sync now" may be pressed in between). */
export const RUN_LOCK_MS = 50_000;

export const workspaceSchema = z.object({
  key: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,16}$/, 'letters, digits, - and _ only'),
  id: z.string().trim().regex(/^[0-9a-fA-F-]{8,64}$/, 'must be the ICX workspace ID'),
  enabled: z.boolean(),
});

export const readerConfigSchema = z.object({
  enabled: z.boolean(),
  workspaces: z.array(workspaceSchema).min(1).max(10),
  /** Session status values to read (ICX value, e.g. CLOSED). */
  statuses: z.array(z.string().trim().toUpperCase().regex(/^[A-Z_]{2,30}$/)).min(1).max(5),
  /** On the very first scan, how far back to read. */
  backfillHours: z.number().int().min(1).max(24 * 30),
  /**
   * Chats are listed by last-message time, but they close later (e.g. auto-close). Each scan
   * re-checks this window below the previous high-water mark so late-closing chats are not missed.
   */
  overlapHours: z.number().int().min(1).max(72),
  /** Chats read per run (each costs 1+ ICX requests). */
  sessionsPerRun: z.number().int().min(1).max(10),
  /** Read chats that never reached an agent (bot / workflow only). Stored under "Workflow bot (no agent)"; off: passed over. */
  readBotOnly: z.boolean().default(false),
  /**
   * Link to a chat in ICX Genie, for the "View chat" button. {chatId}, {workspaceId}, {agentId} and {teamId} are filled in.
   * Empty: the standard ICX Genie help-desk link (DEFAULT_CHAT_LINK).
   */
  chatLinkPattern: z.string().trim().max(300).regex(/^(https:\/\/\S*)?$/, 'must start with https://').default(''),
});
export type ReaderConfig = z.infer<typeof readerConfigSchema>;
export type Workspace = z.infer<typeof workspaceSchema>;

export const DEFAULT_READER_CONFIG: ReaderConfig = {
  enabled: false,
  workspaces: [
    { key: 'INR', id: 'd27fa953-9e8e-4957-a6be-930405ab80cf', enabled: true },
    { key: 'PKR', id: 'cd812f84-7279-4bb9-9d91-a47acf69f263', enabled: true },
  ],
  statuses: ['CLOSED'],
  backfillHours: 24,
  overlapHours: 12,
  sessionsPerRun: 10,
  readBotOnly: false,
  chatLinkPattern: '',
};

export async function getReaderConfig(db: D1Database): Promise<ReaderConfig> {
  const row = await db.prepare(`SELECT value_json FROM app_settings WHERE key = 'icx_reader'`).first<{ value_json: string }>();
  if (!row) return DEFAULT_READER_CONFIG;
  try {
    const parsed = readerConfigSchema.safeParse({ ...DEFAULT_READER_CONFIG, ...JSON.parse(row.value_json) });
    return parsed.success ? parsed.data : DEFAULT_READER_CONFIG;
  } catch {
    return DEFAULT_READER_CONFIG;
  }
}

/** Where "View chat" goes in ICX Genie (pattern from the reading settings; ICX Genie itself when none is set). */
export async function icxChatLink(db: D1Database, chatId: string, workspaceKey: string | null, agentCode: string, teamId: string | null): Promise<string> {
  const cfg = await getReaderConfig(db);
  const ws = cfg.workspaces.find((w) => w.key === workspaceKey)?.id ?? '';
  if (!ws) return ICX_WEB_ORIGIN;
  // The agent is an ICX user ID; bot-only chats have none, so member_id is left out then.
  const agent = /^[0-9a-f-]{20,}$/i.test(agentCode) ? agentCode : '';
  let url = (cfg.chatLinkPattern || DEFAULT_CHAT_LINK).replaceAll('{chatId}', encodeURIComponent(chatId)).replaceAll('{workspaceId}', encodeURIComponent(ws));
  url = agent ? url.replaceAll('{agentId}', encodeURIComponent(agent)) : url.replace(/[?&]member_id=\{agentId\}/, '').replaceAll('{agentId}', '');
  url = teamId ? url.replaceAll('{teamId}', encodeURIComponent(teamId)) : url.replace(/[?&]team_id=\{teamId\}/, '').replaceAll('{teamId}', '');
  return url;
}
