import { Hono } from 'hono';
import { syncPresence } from '../icx/presence';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { currencyScope, mustUser, requireAuth, requirePermission, teamScope } from '../auth/middleware';
import { auditStatement } from '../lib/audit';
import { HttpError, body, nowIso } from '../lib/http';
import { IcxError } from '../icx/client';
import { syncTeams } from '../icx/teams';

/** Teams and agents (the customer-service staff being quality-checked). */
export const orgRoutes = new Hono<AppEnv>();
for (const p of ['/teams', '/teams/*', '/agents', '/agents/*', '/people']) orgRoutes.use(p, requireAuth);

const READERS = ['agents.manage', 'chats.view', 'dashboard.view', 'dashboard.view_summary_only', 'reports.view'] as const;

// ---------------------------------------------------------------- teams
orgRoutes.get('/teams', requirePermission(...READERS), async (c) => {
  const me = mustUser(c.get('user'));
  const scope = teamScope(me);
  const cur = currencyScope(me);
  const where: string[] = [];
  const args: unknown[] = [];
  if (!scope.all) {
    args.push(scope.teamId ?? '');
    where.push(`t.id = ?${args.length}`);
  }
  if (cur) {
    args.push(JSON.stringify(cur));
    where.push(`t.workspace IN (SELECT value FROM json_each(?${args.length}))`);
  }
  const { results } = await c.env.DB.prepare(
    `SELECT t.id, t.name, t.status, t.leader_user_id AS leaderUserId, u.name AS leaderName,
            t.icx_team_id AS icxTeamId, t.brand, t.workspace, t.team_type AS teamType,
            (SELECT COUNT(*) FROM agents a WHERE a.team_id = t.id AND a.status = 'active') AS activeAgents,
            (SELECT COUNT(*) FROM agents a WHERE a.team_id = t.id AND a.status = 'active' AND a.kind <> 'bot') AS agentCount,
            (SELECT COUNT(*) FROM agents a WHERE a.team_id = t.id AND a.status = 'active' AND a.kind <> 'bot' AND a.icx_online = 1) AS onlineNow
       FROM teams t LEFT JOIN users u ON u.id = t.leader_user_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY t.name`,
  )
    .bind(...args)
    .all();
  const presence = await c.env.DB.prepare(`SELECT key, value FROM icx_state WHERE key IN ('presence_at', 'presence_error')`).all<{ key: string; value: string }>();
  const p = Object.fromEntries(presence.results.map((r) => [r.key, r.value]));
  return c.json({ teams: results, presenceAt: p.presence_at ?? null, presenceError: p.presence_error ?? null });
});

const teamInput = z.object({
  name: z.string().trim().min(1).max(100),
  leaderUserId: z.string().min(1).max(64).nullable().optional(),
  status: z.enum(['active', 'inactive']).optional(),
  /** Internal (own staff) or Outsource (partner company); null = not set. */
  teamType: z.enum(['internal', 'outsource']).nullable().optional(),
});

async function assertLeader(db: D1Database, userId: string | null | undefined) {
  if (!userId) return;
  if (!(await db.prepare(`SELECT 1 FROM users WHERE id = ?1 AND status <> 'disabled'`).bind(userId).first())) {
    throw new HttpError(422, 'LEADER_NOT_FOUND');
  }
}

orgRoutes.post('/teams', requirePermission('agents.manage'), async (c) => {
  const input = await body(c, teamInput);
  await assertLeader(c.env.DB, input.leaderUserId);
  if (await c.env.DB.prepare(`SELECT 1 FROM teams WHERE name = ?1`).bind(input.name).first()) throw new HttpError(409, 'TEAM_NAME_IN_USE');
  const id = crypto.randomUUID();
  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO teams (id, name, leader_user_id, status, team_type) VALUES (?1, ?2, ?3, ?4, ?5)`).bind(
      id,
      input.name,
      input.leaderUserId ?? null,
      input.status ?? 'active',
      input.teamType ?? null,
    ),
    auditStatement(c, 'team.created', 'team', id, input),
  ]);
  return c.json({ id }, 201);
});

orgRoutes.patch('/teams/:id', requirePermission('agents.manage'), async (c) => {
  const id = c.req.param('id');
  const input = await body(c, teamInput.partial());
  const t = await c.env.DB.prepare(`SELECT name, leader_user_id, status, team_type FROM teams WHERE id = ?1`)
    .bind(id)
    .first<{ name: string; leader_user_id: string | null; status: string; team_type: string | null }>();
  if (!t) throw new HttpError(404, 'TEAM_NOT_FOUND');
  await assertLeader(c.env.DB, input.leaderUserId);
  if (input.name && input.name !== t.name && (await c.env.DB.prepare(`SELECT 1 FROM teams WHERE name = ?1`).bind(input.name).first())) {
    throw new HttpError(409, 'TEAM_NAME_IN_USE');
  }
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE teams SET name = ?2, leader_user_id = ?3, status = ?4, team_type = ?6, updated_at = ?5 WHERE id = ?1`).bind(
      id,
      input.name ?? t.name,
      input.leaderUserId === undefined ? t.leader_user_id : input.leaderUserId,
      input.status ?? t.status,
      nowIso(),
      input.teamType === undefined ? t.team_type : input.teamType,
    ),
    auditStatement(c, 'team.updated', 'team', id, { before: t, after: input }),
  ]);
  return c.json({ ok: true });
});

// Read the teams from ICX Genie and store them (only when this button is pressed).
orgRoutes.post('/teams/sync-icx', requirePermission('agents.manage'), async (c) => {
  try {
    const { result, statements } = await syncTeams(c.env);
    if (!result.workspaces.some((w) => w.ok)) {
      throw new HttpError(503, 'ICX_TEAMS_UNREADABLE', result.workspaces.map((w) => `${w.key}: ${w.error ?? 'failed'}`).join('; '));
    }
    await c.env.DB.batch([...statements, auditStatement(c, 'team.synced_from_icx', 'team', 'icx', { ...result })]);
    // On duty status is refreshed at the same time (also every 15 minutes by the trigger).
    const presence = await syncPresence(c.env).catch((e: Error) => ({ updated: 0, errors: [e.message] }));
    return c.json({ ...result, presence });
  } catch (e) {
    if (e instanceof IcxError) throw new HttpError(503, 'ICX_TEAMS_UNREADABLE', e.message);
    throw e;
  }
});

// Delete a team: its agents and users simply have no team afterwards.
orgRoutes.delete('/teams/:id', requirePermission('agents.manage'), async (c) => {
  const id = c.req.param('id');
  const t = await c.env.DB.prepare(`SELECT name, icx_team_id FROM teams WHERE id = ?1`).bind(id).first<{ name: string; icx_team_id: string | null }>();
  if (!t) throw new HttpError(404, 'TEAM_NOT_FOUND');
  // A Team Leader must belong to a team: move or change those users first.
  if (await c.env.DB.prepare(`SELECT 1 FROM users WHERE team_id = ?1 AND role = 'team_leader' AND status <> 'disabled'`).bind(id).first()) {
    throw new HttpError(409, 'TEAM_HAS_TEAM_LEADERS');
  }
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE agents SET team_id = NULL, updated_at = ?2 WHERE team_id = ?1`).bind(id, nowIso()),
    c.env.DB.prepare(`UPDATE users SET team_id = NULL WHERE team_id = ?1`).bind(id),
    // Past results keep this team's ID: reports show them under "Deleted team", not under another team.
    c.env.DB.prepare(`DELETE FROM teams WHERE id = ?1`).bind(id),
    auditStatement(c, 'team.deleted', 'team', id, t),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- agents
orgRoutes.get('/agents', requirePermission(...READERS), async (c) => {
  const user = mustUser(c.get('user'));
  const scope = teamScope(user);
  const q = z
    .object({
      q: z.string().trim().max(100).optional(),
      teamId: z.string().max(64).optional(),
      status: z.enum(['active', 'inactive']).optional(),
      kind: z.enum(['agent', 'bot']).optional(),
      /** Currency = ICX workspace of the agent's team (INR, PKR). */
      workspace: z.string().max(16).optional(),
    })
    .parse(c.req.query());

  const where: string[] = [];
  const args: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    args.push(v);
    where.push(sql.replace('?', `?${args.length}`));
  };
  if (!scope.all) add('a.team_id = ?', scope.teamId ?? '');
  const cur = currencyScope(user);
  // An agent's currencies: their team's, and those of every other ICX team they are in.
  const curOf = `(SELECT x.workspace FROM teams x WHERE x.id = a.team_id UNION SELECT x.workspace FROM agent_icx_teams m JOIN teams x ON x.id = m.team_id WHERE m.agent_id = a.id)`;
  if (cur) add(`EXISTS (SELECT 1 FROM ${curOf} c WHERE c.workspace IN (SELECT value FROM json_each(?)))`, JSON.stringify(cur));
  if (q.teamId) add('a.team_id = ?', q.teamId);
  if (q.status) add('a.status = ?', q.status);
  if (q.workspace) add(`EXISTS (SELECT 1 FROM ${curOf} c WHERE c.workspace = ?)`, q.workspace);
  if (q.kind) add('a.kind = ?', q.kind);
  if (q.q) {
    args.push(`%${q.q}%`);
    where.push(`(a.name LIKE ?${args.length} OR a.agent_code LIKE ?${args.length} OR a.email LIKE ?${args.length} OR a.real_name LIKE ?${args.length})`);
  }

  const { results } = await c.env.DB.prepare(
    `SELECT a.id, a.agent_code AS agentCode, a.name, a.real_name AS realName, a.agent_type AS agentType, a.email, a.kind, a.team_id AS teamId, t.name AS teamName, t.workspace,
            (SELECT group_concat(workspace, ' + ') FROM (SELECT c.workspace FROM ${curOf} c WHERE c.workspace IS NOT NULL ORDER BY c.workspace)) AS currencies,
            a.icx_online AS online, a.icx_last_active AS lastActive,
            a.supervisor_user_id AS supervisorUserId, s.name AS supervisorName, a.status
       FROM agents a
       LEFT JOIN teams t ON t.id = a.team_id
       LEFT JOIN users s ON s.id = a.supervisor_user_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY a.status, a.name
      LIMIT 1000`,
  )
    .bind(...args)
    .all();
  return c.json({ agents: results });
});

const agentInput = z.object({
  agentCode: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(100),
  /** Agent = a person whose chats are scored; Bot = kept out of QA scores and reports. */
  kind: z.enum(['agent', 'bot']).optional(),
  teamId: z.string().min(1).max(64).nullable().optional(),
  supervisorUserId: z.string().min(1).max(64).nullable().optional(),
  status: z.enum(['active', 'inactive']).optional(),
  /** Real name as in the team's own records (Google Sheet "CS Name"); empty = not set. */
  realName: z.string().trim().max(100).nullable().optional(),
  /** Internal (own staff) or Outsource (partner company); null = not set. */
  agentType: z.enum(['internal', 'outsource']).nullable().optional(),
});

async function assertTeam(db: D1Database, teamId: string | null | undefined) {
  if (teamId && !(await db.prepare(`SELECT 1 FROM teams WHERE id = ?1`).bind(teamId).first())) throw new HttpError(422, 'TEAM_NOT_FOUND');
}

orgRoutes.post('/agents', requirePermission('agents.manage'), async (c) => {
  const input = await body(c, agentInput);
  await assertTeam(c.env.DB, input.teamId);
  await assertLeader(c.env.DB, input.supervisorUserId);
  if (await c.env.DB.prepare(`SELECT 1 FROM agents WHERE agent_code = ?1`).bind(input.agentCode).first()) {
    throw new HttpError(409, 'AGENT_ID_IN_USE');
  }
  const id = crypto.randomUUID();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO agents (id, agent_code, name, team_id, supervisor_user_id, status, kind, real_name, agent_type) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    ).bind(id, input.agentCode, input.name, input.teamId ?? null, input.supervisorUserId ?? null, input.status ?? 'active', input.kind ?? 'agent', input.realName || null, input.agentType ?? null),
    auditStatement(c, 'agent.created', 'agent', id, input),
  ]);
  return c.json({ id }, 201);
});

orgRoutes.patch('/agents/:id', requirePermission('agents.manage'), async (c) => {
  const id = c.req.param('id');
  // The Agent ID from the source system links imported chats; it cannot be changed here.
  const input = await body(c, agentInput.omit({ agentCode: true }).partial());
  const a = await c.env.DB.prepare(`SELECT name, team_id, supervisor_user_id, status, kind, real_name, agent_type FROM agents WHERE id = ?1`)
    .bind(id)
    .first<{ name: string; team_id: string | null; supervisor_user_id: string | null; status: string; kind: string; real_name: string | null; agent_type: string | null }>();
  if (!a) throw new HttpError(404, 'AGENT_NOT_FOUND');
  await assertTeam(c.env.DB, input.teamId);
  await assertLeader(c.env.DB, input.supervisorUserId);
  const newTeamId = input.teamId === undefined ? a.team_id : input.teamId;
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE agents SET name = ?2, team_id = ?3, supervisor_user_id = ?4, status = ?5, updated_at = ?6, kind = ?7, real_name = ?8, agent_type = ?9,
              team_by_hand = CASE WHEN ?10 = 1 THEN 1 ELSE team_by_hand END WHERE id = ?1`,
    ).bind(
      id,
      input.name ?? a.name,
      newTeamId,
      input.supervisorUserId === undefined ? a.supervisor_user_id : input.supervisorUserId,
      input.status ?? a.status,
      nowIso(),
      input.kind ?? a.kind,
      input.realName === undefined ? a.real_name : input.realName || null,
      input.agentType === undefined ? a.agent_type : input.agentType,
      // Moved by hand: "Sync teams from ICX" keeps this team from now on.
      newTeamId !== a.team_id ? 1 : 0,
    ),
    // Past results stay with the team at the time; only results without a team get the new one.
    c.env.DB.prepare(`UPDATE chat_sessions SET team_id = ?2 WHERE agent_id = ?1 AND team_id IS NULL`).bind(id, newTeamId),
    c.env.DB.prepare(`UPDATE daily_stats SET team_id = ?2 WHERE agent_id = ?1 AND team_id IS NULL`).bind(id, newTeamId),
    ...(newTeamId !== a.team_id
      ? [
          c.env.DB.prepare(`INSERT INTO agent_team_history (id, agent_id, from_team_id, to_team_id, source, changed_by) VALUES (?1, ?2, ?3, ?4, 'manual', ?5)`).bind(
            crypto.randomUUID(),
            id,
            a.team_id,
            newTeamId,
            mustUser(c.get('user')).id,
          ),
        ]
      : []),
    auditStatement(c, 'agent.updated', 'agent', id, { before: a, after: input }),
  ]);
  return c.json({ ok: true });
});

// Delete an agent. Only an agent with no chats in the system: chats (and their QA results) need
// their agent, so delete those chats first in Chat Monitoring, or set the agent inactive.
orgRoutes.delete('/agents/:id', requirePermission('agents.manage'), async (c) => {
  const id = c.req.param('id');
  const a = await c.env.DB.prepare(`SELECT agent_code, name FROM agents WHERE id = ?1`).bind(id).first<{ agent_code: string; name: string }>();
  if (!a) throw new HttpError(404, 'AGENT_NOT_FOUND');
  const chats = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM chat_sessions WHERE agent_id = ?1`).bind(id).first<{ n: number }>();
  if ((chats?.n ?? 0) > 0) throw new HttpError(409, 'AGENT_HAS_CHATS', `${chats!.n}`);
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM daily_stats WHERE agent_id = ?1`).bind(id),
    c.env.DB.prepare(`DELETE FROM agents WHERE id = ?1`).bind(id),
    auditStatement(c, 'agent.deleted', 'agent', id, a),
  ]);
  return c.json({ ok: true });
});

// When the agent moved between teams (by hand or by "Sync teams from ICX").
orgRoutes.get('/agents/:id/team-history', requirePermission(...READERS), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT h.changed_at AS changedAt, h.source, f.name AS fromTeam, t.name AS toTeam, u.name AS changedBy
       FROM agent_team_history h LEFT JOIN teams f ON f.id = h.from_team_id LEFT JOIN teams t ON t.id = h.to_team_id
       LEFT JOIN users u ON u.id = h.changed_by
      WHERE h.agent_id = ?1 ORDER BY h.changed_at DESC LIMIT 50`,
  )
    .bind(c.req.param('id'))
    .all();
  return c.json({ history: results });
});

// Lightweight user list for pickers (team leader / supervisor). Names only.
orgRoutes.get('/people', requirePermission('agents.manage', 'users.manage'), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, name, role, team_id AS teamId FROM users WHERE status = 'active' ORDER BY name`,
  ).all();
  return c.json({ people: results });
});
