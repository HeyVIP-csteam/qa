/**
 * Online status and last activity of agents, read from ICX Genie's workspace members (the list on
 * its Team settings page: is_online, last_active). Kept on each agent; the trigger refreshes it
 * every 15 minutes (a few ICX requests).
 */
import type { Env } from '../env';
import { IcxClient, IcxError, type FetchFn } from './client';
import { getReaderConfig } from './config';
import { normId } from './extract';

const EVERY_MS = 15 * 60_000;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';

/**
 * "Active" = On duty in ICX Genie (is_onduty), as its team panel shows "On duty (2)". is_online only
 * means the page is open (bots and off-duty members are often online), so it is used only when the
 * answer has no on-duty field.
 */
/** Any other on-duty field: a boolean whose name has "duty", or a status such as "on_duty" / "off_duty". */
function dutyOf(o: Record<string, unknown>): boolean | undefined {
  for (const [k, v] of Object.entries(o)) {
    if (!/duty/i.test(k)) continue;
    if (typeof v === 'boolean') return /off/i.test(k) ? !v : v;
    if (typeof v === 'number' && (v === 0 || v === 1)) return /off/i.test(k) ? v === 0 : v === 1;
    if (typeof v === 'string') {
      const t = v.toLowerCase().replace(/[\s-]/g, '_');
      if (/^(on_?duty|onduty|on|active|available|online)$/.test(t)) return true;
      if (/^(off_?duty|offduty|off|inactive|away|offline|unavailable)$/.test(t)) return false;
    }
  }
  return undefined;
}

export function parseMember(m: unknown): { id: string; online: boolean | null; lastActive: string | null } | null {
  if (!isObj(m)) return null;
  const u = isObj(m.member) ? m.member : isObj(m.user) ? m.user : m;
  const id = normId(u.id ?? m.user_id ?? m.member_id);
  if (!id) return null;
  const on = u.is_onduty ?? m.is_onduty ?? u.is_on_duty ?? m.is_on_duty ?? dutyOf(u) ?? dutyOf(m) ?? u.is_online ?? m.is_online;
  const last = u.last_active ?? m.last_active ?? u.last_active_at ?? m.last_active_at;
  return { id, online: typeof on === 'boolean' ? on : null, lastActive: typeof last === 'string' && last ? last : null };
}

export async function syncPresence(env: Env, opts: { fetch?: FetchFn } = {}): Promise<{ updated: number; errors: string[] }> {
  const db = env.DB;
  const cfg = await getReaderConfig(db);
  const client = new IcxClient(db, env.PASSWORD_PEPPER, { fetch: opts.fetch, maxRequests: 12 });
  let path = (await db.prepare(`SELECT value FROM icx_state WHERE key = 'members_path'`).first<{ value: string }>())?.value;
  const stmts: D1PreparedStatement[] = [];
  const errors: string[] = [];
  let updated = 0;
  const seen = new Set<string>();
  const take = (raw: unknown) => {
    const m = parseMember(raw);
    if (!m || (m.online == null && !m.lastActive) || seen.has(m.id)) return;
    seen.add(m.id);
    updated++;
    stmts.push(db.prepare(`UPDATE agents SET icx_online = ?2, icx_last_active = COALESCE(?3, icx_last_active) WHERE agent_code = ?1`).bind(m.id, m.online == null ? null : m.online ? 1 : 0, m.lastActive));
  };
  for (const ws of cfg.workspaces.filter((w) => w.enabled)) {
    // 1. Team members (the request that already works for "Sync teams from ICX"), when they carry the status.
    try {
      for (const t of await client.teams(ws.id)) for (const m of isObj(t) && Array.isArray(t.members) ? t.members : []) take(m);
    } catch (e) {
      errors.push(`${ws.key} teams: ${(e as Error).message}`.slice(0, 200));
      if (e instanceof IcxError && (e.kind === 'login' || e.kind === 'config')) break;
    }
    // 2. Workspace members list (Team settings page).
    try {
      for (let offset = 0; offset < 500; offset += 100) {
        const r = await client.members(ws.id, offset, path ? path.replace('{ws}', encodeURIComponent(ws.id)) : undefined);
        path = r.path.replace(encodeURIComponent(ws.id), '{ws}');
        for (const raw of r.list) take(raw);
        if (r.list.length < 100) break;
      }
    } catch (e) {
      errors.push(`${ws.key} members: ${(e as Error).message}`.slice(0, 200));
      if (e instanceof IcxError && (e.kind === 'login' || e.kind === 'config')) break;
    }
  }
  // Nobody's status found: keep the old time so the page does not claim fresh data.
  if (updated === 0) errors.push('no member status found in the ICX answers');
  const now = new Date().toISOString();
  if (updated > 0) stmts.push(db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('presence_at', ?1)`).bind(now));
  // Tried now either way, so a failing source is not asked again every minute.
  stmts.push(db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('presence_tried_at', ?1)`).bind(now));
  if (path) stmts.push(db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('members_path', ?1)`).bind(path));
  stmts.push(
    errors.length
      ? db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('presence_error', ?1)`).bind(errors.join('; '))
      : db.prepare(`DELETE FROM icx_state WHERE key = 'presence_error'`),
  );
  for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90));
  return { updated, errors };
}

/** Trigger run: refresh online status when the last refresh is older than 15 minutes. */
export async function presenceIfDue(env: Env): Promise<void> {
  const at = (await env.DB.prepare(`SELECT value FROM icx_state WHERE key = 'presence_tried_at'`).first<{ value: string }>())?.value;
  if (at && Date.now() - Date.parse(at) < EVERY_MS) return;
  await syncPresence(env);
}
