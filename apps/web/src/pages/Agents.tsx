import { confirmDialog } from '../components/Feedback';
import { Pencil, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, Badge, Button, Field, Input, Modal, PageHeader, Select, FilterField, FilterPanel, formatDateTime } from '../components/ui';
import { cn } from '../lib/cn';
import { ApiError, api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';

interface Agent {
  id: string;
  agentCode: string;
  name: string;
  email: string | null;
  kind: 'agent' | 'bot';
  teamId: string | null;
  teamName: string | null;
  supervisorUserId: string | null;
  supervisorName: string | null;
  status: 'active' | 'inactive';
}
interface Team {
  id: string;
  name: string;
  status: 'active' | 'inactive';
  leaderUserId: string | null;
  leaderName: string | null;
  activeAgents: number;
  icxTeamId: string | null;
  brand: string | null;
  workspace: string | null;
}
interface TeamSyncResult {
  teamsCreated: number;
  teamsUpdated: number;
  agentsAdded: number;
  agentsAssigned: number;
  agentsRenamed: number;
  agentsInSeveralTeams: number;
  workspaces: { key: string; ok: boolean; teams: number; error?: string }[];
}
interface Person {
  id: string;
  name: string;
  role: string;
}

export function Agents() {
  const { can } = useAuth();
  const manage = can('agents.manage');
  const [agents, setAgents] = useState<Agent[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [filters, setFilters] = useState({ q: '', workspace: '', teamId: '', status: '', kind: '' });
  const [draft, setDraft] = useState({ q: '', workspace: '', teamId: '', status: '', kind: '' });
  // Drop-downs apply at once; the name / ID box applies with Search or Enter.
  const apply = (next: typeof draft) => {
    setDraft(next);
    setFilters(next);
  };
  const [error, setError] = useState<string | null>(null);
  const [editAgent, setEditAgent] = useState<Agent | 'new' | null>(null);
  const [editTeam, setEditTeam] = useState<Team | 'new' | null>(null);
  const [syncing, setSyncing] = useState(false);
  const currencies = [...new Set(teams.map((t) => t.workspace).filter((w): w is string => !!w))].sort();
  // Team cards follow the Currency and Team filters too.
  const shownTeams = teams.filter((t) => (!filters.workspace || t.workspace === filters.workspace) && (!filters.teamId || t.id === filters.teamId));
  const [notice, setNotice] = useState<string | null>(null);

  async function syncFromIcx(): Promise<boolean> {
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<TeamSyncResult>('/teams/sync-icx', { method: 'POST' });
      const read = r.workspaces.map((w) => (w.ok ? `${w.key}: ${w.teams} team${w.teams === 1 ? '' : 's'}` : `${w.key}: not read (${w.error ?? 'error'})`)).join(' · ');
      setNotice(
        `Teams read from ICX (${read}). ${r.teamsCreated} new, ${r.teamsUpdated} updated; ${r.agentsAdded} agent${r.agentsAdded === 1 ? '' : 's'} added, ${r.agentsAssigned} agent${r.agentsAssigned === 1 ? '' : 's'} put into a team, ${r.agentsRenamed} renamed.` +
          (r.agentsInSeveralTeams ? ` ${r.agentsInSeveralTeams} agent${r.agentsInSeveralTeams === 1 ? ' is' : 's are'} in several ICX teams: each went to the team with most of their chats (or the first team by name if they have no chats yet).` : ''),
      );
      await load();
      return true;
    } catch (e) {
      setError(errorMessage(e) + (e instanceof ApiError && typeof e.detail === 'string' ? ` (${e.detail})` : ''));
      return false;
    } finally {
      setSyncing(false);
    }
  }

  async function deleteTeam(t: Team) {
    if (
      !(await confirmDialog({
        title: `Delete the team ${t.name}?`,
        message: `Its agents stay, without a team. Past results keep this team.${t.icxTeamId ? ' "Sync teams from ICX" adds it again while it exists in ICX.' : ''}`,
        danger: true,
      }))
    )
      return;
    try {
      await api(`/teams/${t.id}`, { method: 'DELETE' });
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function setKind(a: Agent, kind: Agent['kind']) {
    try {
      await api(`/agents/${a.id}`, { method: 'PATCH', json: { kind } });
      setAgents((list) => list.map((x) => (x.id === a.id ? { ...x, kind } : x)));
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function deleteAgent(a: Agent) {
    if (!(await confirmDialog({ title: `Delete the agent ${a.name}?`, message: `Agent ID ${a.agentCode}. Only agents without chats can be deleted.`, danger: true }))) return;
    try {
      await api(`/agents/${a.id}`, { method: 'DELETE' });
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v));
      const [a, t] = await Promise.all([api<{ agents: Agent[] }>(`/agents?${qs}`), api<{ teams: Team[] }>('/teams')]);
      setAgents(a.agents);
      setTeams(t.teams);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [filters]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (manage) api<{ people: Person[] }>('/people').then((r) => setPeople(r.people), () => undefined);
  }, [manage]);

  return (
    <div className="space-y-8 p-8">
      <PageHeader
        title="Agents & Teams"
        description="The customer-service agents whose chats are quality-checked. Each agent’s QA results are in QA Reports → Agent performance."
        actions={
          manage && (
            <>
              <Button onClick={() => syncFromIcx()} doneLabel="Synced" title="Read the teams and their members from ICX Genie and save them">
                <RefreshCw className="size-4" /> Sync teams from ICX
              </Button>
              <Button onClick={() => setEditTeam('new')}>
                <Plus className="size-4" /> Add team
              </Button>
              <Button variant="primary" onClick={() => setEditAgent('new')}>
                <Plus className="size-4" /> Add agent
              </Button>
            </>
          )
        }
      />
      {error && <Alert>{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}

      <FilterPanel onSearch={() => setFilters(draft)}>
          <FilterField label="Agent name or email">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
              <Input placeholder="Name, email or Agent ID" className="pl-8" value={draft.q} onChange={(e) => setDraft({ ...draft, q: e.target.value })} />
            </div>
          </FilterField>
          {currencies.length > 0 && (
            <FilterField label="Currency">
              <Select value={draft.workspace} onChange={(e) => apply({ ...draft, workspace: e.target.value, teamId: '' })}>
                <option value="">All currencies</option>
                {currencies.map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </Select>
            </FilterField>
          )}
          {teams.length > 1 && (
            <FilterField label="Team">
              <Select value={draft.teamId} onChange={(e) => apply({ ...draft, teamId: e.target.value })}>
                <option value="">All teams</option>
                {teams.filter((t) => !draft.workspace || t.workspace === draft.workspace).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </FilterField>
          )}
          <FilterField label="Type">
            <Select value={draft.kind} onChange={(e) => apply({ ...draft, kind: e.target.value })}>
              <option value="">Agents and bots</option>
              <option value="agent">Agents</option>
              <option value="bot">Bots</option>
            </Select>
          </FilterField>
          <FilterField label="Status">
            <Select value={draft.status} onChange={(e) => apply({ ...draft, status: e.target.value })}>
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
          </FilterField>
      </FilterPanel>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-700">Teams</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {shownTeams.map((t) => (
            <div key={t.id} className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate font-semibold text-slate-900">{t.name}</div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    {[t.brand && `Brand: ${t.brand}`, t.workspace].filter(Boolean).join(' · ') || 'Added by hand'}
                  </div>
                  <div className="text-xs text-slate-500">Leader: {t.leaderName ?? '—'}</div>
                </div>
                {manage && (
                  <div className="flex shrink-0">
                    <button className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" onClick={() => setEditTeam(t)} aria-label={`Edit ${t.name}`} title="Edit">
                      <Pencil className="size-4" />
                    </button>
                    <button className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" onClick={() => void deleteTeam(t)} aria-label={`Delete ${t.name}`} title="Delete">
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                )}
              </div>
              <div className="mt-3 flex items-center gap-2 text-sm">
                <span className="text-2xl font-semibold">{t.activeAgents}</span>
                <span className="text-slate-500">active agents</span>
                {t.icxTeamId && <Badge tone="blue">From ICX</Badge>}
                {t.status === 'inactive' && <Badge>inactive</Badge>}
              </div>
            </div>
          ))}
          {teams.length === 0 && <p className="text-sm text-slate-500">No teams yet. {manage && 'Press "Sync teams from ICX" to read them from ICX Genie.'}</p>}
        </div>
      </section>

      <section className="space-y-3">
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">Email</th>
                <th className="px-4 py-3 font-medium">Type</th>
                <th className="px-4 py-3 font-medium">Team</th>
                <th className="px-4 py-3 font-medium">Supervisor</th>
                <th className="px-4 py-3 font-medium">Status</th>
                {manage && <th className="px-4 py-3" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {agents.map((a) => (
                <tr key={a.id} className={a.status === 'inactive' ? 'text-slate-400' : ''}>
                  <td className="px-4 py-2.5 font-medium" title={`Agent ID: ${a.agentCode}`}>
                    {a.name}
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{a.email ?? '—'}</td>
                  <td className="px-4 py-2.5">
                    {manage ? (
                      <select
                        value={a.kind}
                        onChange={(e) => void setKind(a, e.target.value as Agent['kind'])}
                        aria-label={`Type of ${a.name}`}
                        className={cn(
                          'h-7 cursor-pointer rounded-md border px-2 text-xs font-semibold',
                          a.kind === 'bot' ? 'border-violet-200 bg-violet-50 text-violet-700' : 'border-slate-200 bg-white text-slate-700',
                        )}
                      >
                        <option value="agent">Agent</option>
                        <option value="bot">Bot</option>
                      </select>
                    ) : a.kind === 'bot' ? (
                      <Badge>Bot</Badge>
                    ) : (
                      'Agent'
                    )}
                  </td>
                  <td className="px-4 py-2.5">{a.teamName ?? '—'}</td>
                  <td className="px-4 py-2.5">{a.supervisorName ?? '—'}</td>
                  <td className="px-4 py-2.5">
                    <Badge tone={a.status === 'active' ? 'green' : 'slate'}>{a.status}</Badge>
                  </td>
                  {manage && (
                    <td className="px-4 py-2.5 text-right">
                      <div className="flex justify-end">
                        <Button variant="ghost" onClick={() => setEditAgent(a)} title="Edit" aria-label={`Edit ${a.name}`}>
                          <Pencil className="size-4" />
                        </Button>
                        <Button variant="ghost" className="hover:text-red-600" onClick={() => void deleteAgent(a)} title="Delete" aria-label={`Delete ${a.name}`}>
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
              {agents.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    No agents found. Agents are also created automatically when chats are imported.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {editAgent && (
        <AgentForm
          agent={editAgent === 'new' ? null : editAgent}
          teams={teams}
          people={people}
          onClose={() => setEditAgent(null)}
          onSaved={() => {
            setEditAgent(null);
            void load();
          }}
        />
      )}
      {editTeam && (
        <TeamForm
          team={editTeam === 'new' ? null : editTeam}
          people={people}
          onClose={() => setEditTeam(null)}
          onSaved={() => {
            setEditTeam(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

function AgentForm({ agent, teams, people, onClose, onSaved }: { agent: Agent | null; teams: Team[]; people: Person[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    agentCode: agent?.agentCode ?? '',
    name: agent?.name ?? '',
    teamId: agent?.teamId ?? '',
    supervisorUserId: agent?.supervisorUserId ?? '',
    status: agent?.status ?? 'active',
    kind: agent?.kind ?? 'agent',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const payload = { name: f.name, kind: f.kind, teamId: f.teamId || null, supervisorUserId: f.supervisorUserId || null, status: f.status };
      if (agent) await api(`/agents/${agent.id}`, { method: 'PATCH', json: payload });
      else await api('/agents', { json: { ...payload, agentCode: f.agentCode } });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={agent ? `Edit ${agent.name}` : 'Add agent'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Agent ID" hint={agent ? 'The Agent ID links imported chats and cannot be changed.' : 'Exactly as it appears in your chat system.'}>
          <Input required disabled={Boolean(agent)} value={f.agentCode} onChange={(e) => setF({ ...f, agentCode: e.target.value })} />
        </Field>
        <Field label="Name">
          <Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label="Type" hint="Bot: kept out of QA scores and reports; its chats can still be opened.">
          <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as Agent['kind'] })}>
            <option value="agent">Agent</option>
            <option value="bot">Bot</option>
          </Select>
        </Field>
        <Field label="Team" hint={agent ? 'Past results stay with the team the agent was in at the time.' : undefined}>
          <Select value={f.teamId} onChange={(e) => setF({ ...f, teamId: e.target.value })}>
            <option value="">No team</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Supervisor">
          <Select value={f.supervisorUserId} onChange={(e) => setF({ ...f, supervisorUserId: e.target.value })}>
            <option value="">None</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Status">
          <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as Agent['status'] })}>
            <option value="active">Active</option>
            <option value="inactive">Inactive (kept for history)</option>
          </Select>
        </Field>
        {agent && <TeamHistory agentId={agent.id} />}
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function TeamHistory({ agentId }: { agentId: string }) {
  const [rows, setRows] = useState<{ changedAt: string; source: string; fromTeam: string | null; toTeam: string | null; changedBy: string | null }[] | null>(null);
  useEffect(() => {
    api<{ history: NonNullable<typeof rows> }>(`/agents/${agentId}/team-history`).then(
      (r) => setRows(r.history),
      () => setRows([]),
    );
  }, [agentId]);
  if (!rows) return null;
  return (
    <div>
      <div className="mb-1.5 text-sm font-medium">Team history</div>
      {rows.length === 0 ? (
        <p className="text-xs text-slate-500">No team changes yet.</p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-xs">
          {rows.map((h, i) => (
            <li key={i} className="flex items-center justify-between gap-3 px-3 py-2">
              <span>
                <span className="text-slate-500">{h.fromTeam ?? 'No team'}</span> → <span className="font-semibold text-slate-800">{h.toTeam ?? 'No team'}</span>
              </span>
              <span className="text-right text-slate-500">
                {formatDateTime(h.changedAt)} · {h.source === 'icx' ? 'Sync from ICX' : (h.changedBy ?? 'by hand')}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TeamForm({ team, people, onClose, onSaved }: { team: Team | null; people: Person[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: team?.name ?? '', leaderUserId: team?.leaderUserId ?? '', status: team?.status ?? 'active' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const payload = { name: f.name, leaderUserId: f.leaderUserId || null, status: f.status };
      if (team) await api(`/teams/${team.id}`, { method: 'PATCH', json: payload });
      else await api('/teams', { json: payload });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={team ? `Edit ${team.name}` : 'Add team'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Team name">
          <Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label="Team leader" hint="Give the person the Team Leader role and this team in Users & Roles so they can sign in and see it.">
          <Select value={f.leaderUserId} onChange={(e) => setF({ ...f, leaderUserId: e.target.value })}>
            <option value="">None</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Status">
          <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as Team['status'] })}>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </Select>
        </Field>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}
