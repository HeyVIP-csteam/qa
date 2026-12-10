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

export function parseMember(m: unknown): { id: string; online: boolean | null; lastActive: string | null } | null {
  if (!isObj(m)) return null;
  const u = isObj(m.member) ? m.member : isObj(m.user) ? m.user : m;
  const id = normId(u.id ?? m.user_id ?? m.member_id);
  if (!id) return null;
  const on = u.is_online ?? m.is_online;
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
  for (const ws of cfg.workspaces.filter((w) => w.enabled)) {
    try {
      for (let offset = 0; offset < 500; offset += 100) {
        const r = await client.members(ws.id, offset, path ? path.replace('{ws}', encodeURIComponent(ws.id)) : undefined);
        path = r.path.replace(encodeURIComponent(ws.id), '{ws}');
        for (const raw of r.list) {
          const m = parseMember(raw);
          if (!m || (m.online == null && !m.lastActive)) continue;
          updated++;
          stmts.push(db.prepare(`UPDATE agents SET icx_online = ?2, icx_last_active = COALESCE(?3, icx_last_active) WHERE agent_code = ?1`).bind(m.id, m.online == null ? null : m.online ? 1 : 0, m.lastActive));
        }
        if (r.list.length < 100) break;
      }
    } catch (e) {
      errors.push(`${ws.key}: ${(e as Error).message}`.slice(0, 200));
      if (e instanceof IcxError && (e.kind === 'login' || e.kind === 'config')) break;
    }
  }
  const now = new Date().toISOString();
  stmts.push(db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('presence_at', ?1)`).bind(now));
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
  const at = (await env.DB.prepare(`SELECT value FROM icx_state WHERE key = 'presence_at'`).first<{ value: string }>())?.value;
  if (at && Date.now() - Date.parse(at) < EVERY_MS) return;
  await syncPresence(env);
}
