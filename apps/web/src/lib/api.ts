export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly detail?: unknown,
  ) {
    super(code);
  }
}

/** Human-readable messages for API error codes shown in the UI. */
const MESSAGES: Record<string, string> = {
  INVALID_CREDENTIALS: 'Incorrect e-mail or password.',
  ACCOUNT_LOCKED: 'Too many failed attempts. This account is locked for 15 minutes.',
  AUTH_NOT_CONFIGURED: 'Sign-in is not configured yet: the PASSWORD_PEPPER secret is missing in Cloudflare.',
  TOKEN_INVALID_OR_EXPIRED: 'This link is invalid, already used or expired. Ask an administrator for a new one.',
  EMAIL_IN_USE: 'A user with this e-mail already exists.',
  SUPER_ADMIN_ONLY: 'Only the Owner can do this.',
  SUPER_ADMIN_EXISTS: 'The Owner account already exists. Sign in and manage users from Users & Roles.',
  LAST_SUPER_ADMIN: 'The Owner account cannot be removed.',
  CANNOT_CHANGE_OWN_ROLE_OR_STATUS: 'You cannot change your own role or disable yourself.',
  TEAM_REQUIRED_FOR_TEAM_LEADER: 'A Team Leader must belong to a team.',
  TEAM_NOT_FOUND: 'That team does not exist.',
  TEAM_NAME_IN_USE: 'A team with this name already exists.',
  AGENT_ID_IN_USE: 'An agent with this Agent ID already exists.',
  AGENT_HAS_CHATS: 'This agent has chats in the system, so it cannot be deleted. Delete those chats in Chat Monitoring first, or set the agent to inactive.',
  TEAM_HAS_TEAM_LEADERS: 'A Team Leader user belongs to this team. Move that user to another team (Users & Roles) first.',
  ICX_TEAMS_UNREADABLE: 'Could not read the teams from ICX. Check the Genie account on the ICX Connection page.',
  USER_NOT_ACTIVATED: 'This user has not activated the account yet. Send a new activation link instead.',
  SUPER_ADMIN_PERMISSIONS_LOCKED: 'The Owner must keep "users.manage" and "permissions.manage".',
  DATABASE_NOT_INITIALIZED: 'Initialize the database first.',
  TRANSLATION_PAUSED: 'The daily AI allowance is used up, so AI features are paused until tomorrow (no charges). See Free-tier Usage.',
  AI_REVIEW_FAILED: 'The AI review could not run.',
  CURRENCY_REQUIRED: 'Choose at least one currency this account may see.',
  CURRENCY_UNKNOWN: 'That currency is not set up in ICX Connection.',
  CURRENCY_NOT_ALLOWED: 'You can only give currencies that you can see yourself.',
  MEDIA_NOT_IN_CHAT: 'This picture or voice message is not in this chat.',
  MEDIA_UNREADABLE: 'The file could not be downloaded from ICX.',
  MEDIA_TOO_LARGE: 'The voice message is too large to transcribe (up to 8 MB).',
  MEDIA_READ_FAILED: 'The AI could not read this file.',
  PERIOD_INVALID: 'Choose an end time after the start time, at most 7 days later.',
  INTERNAL_ERROR: 'Something went wrong on the server. Try again in a moment; if it keeps happening, tell an administrator.',
  DATABASE_UPDATE_FAILED: 'The system could not update its database by itself after the new version. Open /setup and run the update there; the reason is shown below.',
  FORBIDDEN: 'You do not have permission to do this.',
  VALIDATION_FAILED: 'Please check the highlighted fields.',
  SOP_CODE_IN_USE: 'Another SOP already uses this code.',
  SOP_RULE_EXISTS: 'This rule sentence is already in the SOP.',
  SOP_NOT_FOUND: 'This SOP does not exist (or was deleted).',
  SOP_NO_TEXT: 'No text was found in this file. If it is a scanned PDF, upload the Word or text version instead.',
  SOP_TOO_LARGE: 'This document has too much text (over 2 million characters). Split it into several SOPs.',
  EXCERPT_NOT_IN_SOP: 'That sentence is not in this SOP version. Rules can only quote the SOP.',
  RULE_INCOMPLETE: 'Choose how to check this rule before approving it.',
  RULE_NOT_DRAFT: 'Only a saved rule waiting for approval can be approved.',
  GENERAL_RULE_SEVERITY_CAP: 'Checks that are not in the SOP can be at most Minor.',
  USAGE_LIMIT_REACHED: 'The free storage / operation limit is nearly used, so uploads are paused. See Free-tier Usage.',
  FILE_TOO_LARGE: 'The file is larger than 20 MB.',
  NO_RULES_IN_EFFECT: 'No SOP rules are in effect yet. Approve at least one rule first.',
  CHAT_FINDINGS_REVIEWED: 'A person already reviewed findings of this chat, so its result is kept.',
  REPORT_RANGE_INVALID: 'Choose a period of at most one year, with the start before the end.',
  ROLE_NOT_ASSIGNABLE: 'Choose Admin or Team Leader. The Owner role cannot be given to anyone.',
  CHAT_NOT_FOUND: 'This chat does not exist or is outside your team.',
  FINDING_NOT_FOUND: 'This finding no longer exists.',
  ICX_ACCOUNT_NOT_SET: 'Save the Genie account first.',
  DUPLICATE_WORKSPACE: 'Each workspace can be listed only once.',
  SERVER_NOT_CONFIGURED: 'The PASSWORD_PEPPER secret is missing in Cloudflare.',
  TELEGRAM_TOKEN_INVALID: 'Telegram did not accept this bot token.',
  TELEGRAM_NOT_SET: 'Set the bot token and the group ID first.',
  TELEGRAM_FAILED: 'Telegram refused it.',
  GOOGLE_KEY_INVALID: 'This is not a Google service-account key file.',
  SHEET_LINK_INVALID: 'Paste the Google Sheet link (https://docs.google.com/spreadsheets/d/…).',
  TARGET_NOT_FOUND: 'This destination does not exist.',
};

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    const text = MESSAGES[e.code] ?? `${e.code} (${e.status})`;
    return ['INTERNAL_ERROR', 'DATABASE_UPDATE_FAILED', 'MEDIA_UNREADABLE', 'MEDIA_READ_FAILED', 'AI_REVIEW_FAILED', 'TELEGRAM_TOKEN_INVALID', 'TELEGRAM_FAILED', 'GOOGLE_KEY_INVALID'].includes(e.code) && typeof e.detail === 'string' ? `${text} (${e.detail})` : text;
  }
  return e instanceof Error ? e.message : String(e);
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  return request<T>(path, json, rest);
}

async function request<T>(path: string, json: unknown, rest: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    ...rest,
    ...(json !== undefined ? { method: rest.method ?? 'POST', body: JSON.stringify(json) } : {}),
    headers: { 'content-type': 'application/json', ...(rest.headers ?? {}) },
  });
  if (!res.ok) {
    let code = 'REQUEST_FAILED';
    let detail: unknown;
    try {
      const b = (await res.json()) as { error?: string; detail?: unknown };
      code = b.error ?? code;
      detail = b.detail;
    } catch {
      // non-JSON error body
    }
    if (res.status === 401 && code === 'UNAUTHENTICATED') window.dispatchEvent(new Event('icx:signed-out'));
    throw new ApiError(res.status, code, detail);
  }
  return (await res.json()) as T;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  version: string;
  env: string;
  plan: string;
  db: 'ok' | 'error';
  translation: 'configured' | 'not_configured';
  auth: 'configured' | 'not_configured';
  time: string;
}

export interface UsageAlert {
  metric: string;
  label: string;
  state: 'warn' | 'paused';
  percent: number;
  resetsAt: string;
}
