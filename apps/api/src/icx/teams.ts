/**
 * "Sync teams from ICX": reads the active teams of each enabled workspace (one request per
 * workspace), stores them as teams, and puts each known agent into their ICX team, matched by ID.
 * Runs only when someone presses the button; nothing reads teams automatically.
 *
 * - Teams are matched by their ICX team ID; a team added by hand with the same name is linked.
 * - Every member of an ICX team becomes an agent (added if new), so agents appear before their first chat.
 * - An agent in several ICX teams goes to the team with most of their chats (ties: team name).
 * - Agent names are updated to the ICX names.
 */
import { looksLikeBot } from '@icx/shared';
import type { Env } from '../env';
import { IcxClient, type FetchFn } from './client';
import { getReaderConfig } from './config';
import { normId } from './extract';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export interface IcxTeam {
  id: string;
  name: string;
  brand: string;
  members: { id: string; name: string; email: string }[];
}

/** One team from the ICX response: {id, name, brand: {name}, members: [{id, member: {id, name}}]}. */
export function parseTeam(t: unknown): IcxTeam | null {
  if (!isObj(t)) return null;
  const id = normId(t.id);
  const name = String(t.name ?? '').trim();
  if (!id || !name) return null;
  const brand = isObj(t.brand) ? String(t.brand.name ?? '').trim() : '';
  const members: IcxTeam['members'] = [];
  for (const m of Array.isArray(t.members) ? t.members : []) {
    if (!isObj(m)) continue;
    const u = isObj(m.member) ? m.member : isObj(m.user) ? m.user : null;
    const uid = normId(u ? u.id : (m.member_id ?? m.user_id));
    if (uid) members.push({ id: uid, name: u ? String(u.name ?? '').trim() : '', email: u ? String(u.email ?? '').trim().slice(0, 200) : '' });
  }
  return { id, name: name.slice(0, 100), brand: brand.slice(0, 100), members };
}

export interface TeamSyncResult {
  teamsCreated: number;
  teamsUpdated: number;
  agentsAdded: number;
  agentsAssigned: number;
  agentsRenamed: number;
  agentsInSeveralTeams: number;
  workspaces: { key: string; ok: boolean; teams: number; error?: string }[];
}

export async function syncTeams(env: Env, opts: { fetch?: FetchFn } = {}): Promise<{ result: TeamSyncResult; statements: D1PreparedStatement[] }> {
  const db = env.DB;
  const cfg = await getReaderConfig(db);
  const client = new IcxClient(db, env.PASSWORD_PEPPER, { fetch: opts.fetch, maxRequests: 12, ignoreLoginBackoff: true });
  const result: TeamSyncResult = { teamsCreated: 0, teamsUpdated: 0, agentsAdded: 0, agentsAssigned: 0, agentsRenamed: 0, agentsInSeveralTeams: 0, workspaces: [] };

  const read: { ws: string; team: IcxTeam }[] = [];
  for (const ws of cfg.workspaces.filter((w) => w.enabled)) {
    try {
      const list = (await client.teams(ws.id)).map(parseTeam).filter((t): t is IcxTeam => !!t);
      for (const team of list) read.push({ ws: ws.key, team });
      result.workspaces.push({ key: ws.key, ok: true, teams: list.length });
    } catch (e) {
      result.workspaces.push({ key: ws.key, ok: false, teams: 0, error: (e as Error).message.slice(0, 200) });
    }
  }

  const { results: existing } = await db
    .prepare(`SELECT id, name, icx_team_id AS icxTeamId FROM teams`)
    .all<{ id: string; name: string; icxTeamId: string | null }>();
  const byIcx = new Map(existing.filter((t) => t.icxTeamId).map((t) => [t.icxTeamId!, t]));
  const names = new Set(existing.map((t) => t.name));
  const statements: D1PreparedStatement[] = [];
  const now = new Date().toISOString();
  const teamIdOf = new Map<string, string>(); // ICX team id -> our team id
  const teamNameOf = new Map<string, string>();

  for (const { ws, team } of read) {
    const known = byIcx.get(team.id);
    if (known) {
      let name = team.name;
      if (name !== known.name && names.has(name)) name = `${team.name} (${ws})`;
      if (name !== known.name) {
        names.delete(known.name);
        names.add(name);
      }
      statements.push(
        db.prepare(`UPDATE teams SET name = ?2, brand = ?3, workspace = ?4, updated_at = ?5 WHERE id = ?1`).bind(known.id, name, team.brand || null, ws, now),
      );
      teamIdOf.set(team.id, known.id);
      teamNameOf.set(team.id, name);
      result.teamsUpdated++;
      continue;
    }
    // A team added by hand with the same name (and no ICX link yet) becomes this ICX team.
    const byHand = existing.find((t) => !t.icxTeamId && t.name === team.name);
    if (byHand) {
      statements.push(
        db.prepare(`UPDATE teams SET icx_team_id = ?2, brand = ?3, workspace = ?4, updated_at = ?5 WHERE id = ?1`).bind(byHand.id, team.id, team.brand || null, ws, now),
      );
      byHand.icxTeamId = team.id;
      teamIdOf.set(team.id, byHand.id);
      teamNameOf.set(team.id, byHand.name);
      result.teamsUpdated++;
      continue;
    }
    let name = team.name;
    if (names.has(name)) name = `${team.name} (${ws})`;
    if (names.has(name)) name = `${team.name} (${ws} ${team.id.slice(0, 4)})`;
    names.add(name);
    const id = crypto.randomUUID();
    statements.push(
      db.prepare(`INSERT INTO teams (id, name, status, icx_team_id, brand, workspace) VALUES (?1, ?2, 'active', ?3, ?4, ?5)`).bind(id, name, team.id, team.brand || null, ws),
    );
    teamIdOf.set(team.id, id);
    teamNameOf.set(team.id, name);
    result.teamsCreated++;
  }

  // Agents by their ICX ID; team members who are not agents yet are added.
  const { results: agents } = await db
    .prepare(`SELECT id, agent_code AS code, name, team_id AS teamId, email, team_by_hand AS byHand FROM agents`)
    .all<{ id: string; code: string; name: string; teamId: string | null; email: string | null; byHand: number }>();
  const agentByCode = new Map(agents.map((a) => [a.code, a]));
  const teamsOfAgent = new Map<string, { icxTeamId: string; name: string; email: string }[]>();
  for (const { team } of read) {
    for (const m of team.members) {
      const list = teamsOfAgent.get(m.id) ?? [];
      if (!list.some((x) => x.icxTeamId === team.id)) list.push({ icxTeamId: team.id, name: m.name, email: m.email });
      teamsOfAgent.set(m.id, list);
    }
  }

  for (const [code, list] of teamsOfAgent) {
    const agent = agentByCode.get(code);
    if (!agent) {
      // New agent: no chats yet, so a member of several teams goes to the first team by name.
      const pick = [...list].sort((a, b) => (teamNameOf.get(a.icxTeamId) ?? '').localeCompare(teamNameOf.get(b.icxTeamId) ?? ''))[0]!;
      if (list.length > 1) result.agentsInSeveralTeams++;
      const name = (pick.name || code).slice(0, 100);
      statements.push(
        db
          .prepare(`INSERT OR IGNORE INTO agents (id, agent_code, name, team_id, status, email, kind) VALUES (?1, ?2, ?3, ?4, 'active', ?5, ?6)`)
          .bind(crypto.randomUUID(), code.slice(0, 64), name, teamIdOf.get(pick.icxTeamId)!, pick.email || null, looksLikeBot(code, name) ? 'bot' : 'agent'),
      );
      result.agentsAdded++;
      continue;
    }
    let pick = list[0]!;
    if (list.length > 1) {
      result.agentsInSeveralTeams++;
      const { results: counts } = await db
        .prepare(`SELECT icx_team_id AS t, COUNT(*) AS n FROM chat_sessions WHERE agent_id = ?1 AND icx_team_id IS NOT NULL GROUP BY icx_team_id`)
        .bind(agent.id)
        .all<{ t: string; n: number }>();
      const chats = new Map(counts.map((r) => [r.t, r.n]));
      pick = [...list].sort((a, b) => (chats.get(b.icxTeamId) ?? 0) - (chats.get(a.icxTeamId) ?? 0) || (teamNameOf.get(a.icxTeamId) ?? '').localeCompare(teamNameOf.get(b.icxTeamId) ?? ''))[0]!;
    }
    // Moved to a team by hand in the QA system: that choice stays.
    const teamId = agent.byHand && agent.teamId ? agent.teamId : teamIdOf.get(pick.icxTeamId)!;
    const name = (pick.name || agent.name).slice(0, 100);
    if (teamId !== agent.teamId) result.agentsAssigned++;
    if (name !== agent.name) result.agentsRenamed++;
    const email = list.find((x) => x.email)?.email || agent.email || null;
    if (teamId !== agent.teamId) {
      statements.push(
        db
          .prepare(`INSERT INTO agent_team_history (id, agent_id, from_team_id, to_team_id, source) VALUES (?1, ?2, ?3, ?4, 'icx')`)
          .bind(crypto.randomUUID(), agent.id, agent.teamId, teamId),
      );
    }
    if (teamId !== agent.teamId || name !== agent.name || email !== agent.email) {
      statements.push(db.prepare(`UPDATE agents SET team_id = ?2, name = ?3, email = ?4, updated_at = ?5 WHERE id = ?1`).bind(agent.id, teamId, name, email, now));
    }

  }

  // Every ICX team of every agent (all currencies), for the Agents page.
  if (read.length && result.workspaces.every((w) => w.ok)) {
    statements.push(db.prepare(`DELETE FROM agent_icx_teams`));
    for (const [code, list] of teamsOfAgent)
      for (const x of list) {
        const tid = teamIdOf.get(x.icxTeamId);
        if (tid) statements.push(db.prepare(`INSERT OR IGNORE INTO agent_icx_teams (agent_id, team_id) SELECT id, ?2 FROM agents WHERE agent_code = ?1`).bind(code.slice(0, 64), tid));
      }
  }

  // Results stay with the team the agent was in at the time. Only results that had no team yet
  // (agent not in any team when the chat was checked) are given the agent's team now.
  statements.push(
    db.prepare(`UPDATE chat_sessions SET team_id = (SELECT a.team_id FROM agents a WHERE a.id = chat_sessions.agent_id) WHERE team_id IS NULL`),
    db.prepare(`UPDATE daily_stats SET team_id = (SELECT a.team_id FROM agents a WHERE a.id = daily_stats.agent_id) WHERE team_id IS NULL`),
  );
  return { result, statements };
}
