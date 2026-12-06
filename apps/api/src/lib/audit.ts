import type { Context } from 'hono';
import type { AppEnv } from '../env';

/** Append an activity-log entry. audit_logs is append-only (enforced by database triggers). */
export function auditStatement(
  c: Context<AppEnv>,
  action: string,
  entityType: string,
  entityId: string | null,
  detail: Record<string, unknown> = {},
  actorId?: string | null,
): D1PreparedStatement {
  const actor = actorId !== undefined ? actorId : (c.get('user')?.id ?? null);
  return c.env.DB.prepare(
    `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, detail_json, ip) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
  ).bind(actor, action, entityType, entityId, JSON.stringify(detail), c.req.header('cf-connecting-ip') ?? null);
}

export async function audit(
  c: Context<AppEnv>,
  action: string,
  entityType: string,
  entityId: string | null,
  detail: Record<string, unknown> = {},
  actorId?: string | null,
): Promise<void> {
  await auditStatement(c, action, entityType, entityId, detail, actorId).run();
}
