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
  /** Real name as in the team's own records (Google Sheet "CS Name"). */
  realName: string | null;
  email: string | null;
  kind: 'agent' | 'bot';
  teamId: string | null;
  teamName: string | null;
  supervisorUserId: string | null;
  supervisorName: string | null;
  status: 'active' | 'inactive';
  workspace?: string | null;
  /** From ICX Genie (refreshed every 15 minutes). */
  online?: number | null;
  lastActive?: string | null;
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
  teamType: 'internal' | 'outsource' | null;
  /** Active agents (no bots), and how many of them are online in ICX now. */
  agentCount?: number;
  onlineNow?: number;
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
  const [presenceAt, setPresenceAt] = useState<string | null>(null);
  const [presenceError, setPresenceError] = useState<string | null>(null);
  // Currency whose teams are shown in the popup (clicking a currency card).
  const [teamsOf, setTeamsOf] = useState<string | null>(null);
  const currencies = [...new Set(teams.map((t) => t.workspace).filter((w): w is string => !!w))].sort();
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

  async function setTeamType(t: Team, teamType: Team['teamType']) {
    setTeams((all) => all.map((x) => (x.id === t.id ? { ...x, teamType } : x)));
    try {
      await api(`/teams/${t.id}`, { method: 'PATCH', json: { teamType } });
    } catch (e) {
      setTeams((all) => all.map((x) => (x.id === t.id ? { ...x, teamType: t.teamType } : x)));
      setError(errorMessage(e));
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
      const [a, t] = await Promise.all([api<{ agents: Agent[] }>(`/agents?${qs}`), api<{ teams: Team[]; presenceAt?: string | null; presenceError?: string | null }>('/teams')]);
      setPresenceAt(t.presenceAt ?? null);
      setPresenceError(t.presenceError ?? null);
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

      {/* One card per currency: agents, teams and how many agents are online in ICX now. A click shows its teams. */}
      <section className="space-y-2">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {[...currencies, ...(teams.some((t) => !t.workspace) ? [''] : [])].map((w) => {
            const list = teams.filter((t) => (t.workspace ?? '') === w);
            const agentsN = list.reduce((n, t) => n + (t.agentCount ?? t.activeAgents), 0);
            const online = list.reduce((n, t) => n + (t.onlineNow ?? 0), 0);
            const selected = filters.workspace === w && w !== '';
            return (
              <button
                key={w || 'none'}
                type="button"
                onClick={() => {
                  if (w) apply({ ...draft, workspace: w, teamId: '' });
                  setTeamsOf(w);
                }}
                className={cn('rounded-xl border bg-white p-4 text-left transition hover:border-brand-300', selected ? 'border-brand-500 ring-1 ring-brand-500' : 'border-slate-200')}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900">{w || 'No currency'}</span>
                  <span className="text-xs text-brand-700">View teams ›</span>
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2">
                  <div>
                    <div className="text-xs text-slate-500">Agents</div>
                    <div className="text-2xl font-semibold tabular-nums text-slate-900">{agentsN}</div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">Teams</div>
                    <div className="text-2xl font-semibold tabular-nums text-slate-900">{list.length}</div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">On duty now</div>
                    <div className="text-2xl font-semibold tabular-nums text-emerald-600">{presenceAt ? online : '—'}</div>
                  </div>
                </div>
              </button>
            );
          })}
          {teams.length === 0 && <p className="text-sm text-slate-500">No teams yet. {manage && 'Press "Sync teams from ICX" to read them from ICX Genie.'}</p>}
        </div>
        <p className="text-xs text-slate-500">
          Agents: active agents, bots not counted. On duty now: "On duty" in ICX Genie
          {presenceAt ? `, as of ${formatDateTime(presenceAt)} (refreshed every 15 minutes and with "Sync teams from ICX").` : ' (not read yet: refreshed every 15 minutes and with "Sync teams from ICX").'}
        </p>
        {presenceError && <p className="text-xs text-amber-700">On duty status could not be read fully: {presenceError}</p>}
      </section>

      {teamsOf !== null && (
        <Modal title={`${teamsOf || 'No currency'} · ${teams.filter((t) => (t.workspace ?? '') === teamsOf).length} teams`} onClose={() => setTeamsOf(null)} wide>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">Team</th>
                <th className="px-3 py-2 font-medium">Brand</th>
                <th className="px-3 py-2 font-medium">Type</th>
                <th className="px-3 py-2 text-right font-medium">Agents</th>
                <th className="px-3 py-2 text-right font-medium">On duty now</th>
                <th className="px-3 py-2 font-medium">Leader</th>
                {manage && <th className="px-3 py-2" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {teams
                .filter((t) => (t.workspace ?? '') === teamsOf)
                .map((t) => (
                  <tr key={t.id}>
                    <td className="px-3 py-2 font-medium">
                      <button
                        type="button"
                        className="text-left text-brand-700 hover:underline"
                        title="Show this team's agents"
                        onClick={() => {
                          apply({ ...draft, workspace: t.workspace ?? draft.workspace, teamId: t.id });
                          setTeamsOf(null);
                        }}
                      >
                        {t.name}
                      </button>{' '}
                      {t.icxTeamId && <Badge tone="blue">From ICX</Badge>} {t.status === 'inactive' && <Badge>inactive</Badge>}
                    </td>
                    <td className="px-3 py-2 text-slate-600">{t.brand ?? '—'}</td>
                    <td className="px-3 py-2">
                      {manage ? (
                        <select
                          className="h-8 rounded-md border border-slate-300 bg-white px-1.5 text-sm"
                          aria-label={`Internal or Outsource: ${t.name}`}
                          value={t.teamType ?? ''}
                          onChange={(e) => void setTeamType(t, (e.target.value || null) as Team['teamType'])}
                        >
                          <option value="">Not set</option>
                          <option value="internal">Internal</option>
                          <option value="outsource">Outsource</option>
                        </select>
                      ) : (
                        <span className="text-slate-600">{t.teamType === 'internal' ? 'Internal' : t.teamType === 'outsource' ? 'Outsource' : '—'}</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{t.agentCount ?? t.activeAgents}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-emerald-600">{presenceAt ? (t.onlineNow ?? 0) : '—'}</td>
                    <td className="px-3 py-2 text-slate-600">{t.leaderName ?? '—'}</td>
                    {manage && (
                      <td className="px-3 py-2 text-right">
                        <button className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" onClick={() => setEditTeam(t)} aria-label={`Edit ${t.name}`} title="Edit">
                          <Pencil className="size-4" />
                        </button>
                        <button className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" onClick={() => void deleteTeam(t)} aria-label={`Delete ${t.name}`} title="Delete">
                          <Trash2 className="size-4" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
            </tbody>
          </table>
        </Modal>
      )}

      <section className="space-y-3">
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium" title="The agent's real name as in your own records (Google Sheet CS Name)">Real name</th>
                <th className="px-4 py-3 font-medium">Email</th>
                <th className="px-4 py-3 font-medium">Type</th>
                <th className="px-4 py-3 font-medium">Currency</th>
                <th className="px-4 py-3 font-medium">Team</th>
                <th className="px-4 py-3 font-medium" title="Set per team: mistakes of Internal and Outsource teams go to different groups and Sheets">Internal / Outsource</th>
                <th className="px-4 py-3 font-medium">Supervisor</th>
                <th className="px-4 py-3 font-medium">Last active</th>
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
                  <td className="px-4 py-2">
                    <span className={a.realName ? 'text-slate-800' : 'text-slate-400'}>{a.realName || '—'}</span>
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
                  <td className="px-4 py-2.5">{a.workspace ?? '—'}</td>
                  <td className="px-4 py-2.5">{a.teamName ?? '—'}</td>
                  <td className="px-4 py-2">
                    {(() => {
                      const team = teams.find((t) => t.id === a.teamId);
                      if (!team || a.kind === 'bot') return <span className="text-slate-400">—</span>;
                      return manage ? (
                        <select
                          className={cn(
                            'h-8 rounded-md border px-1.5 text-sm',
                            team.teamType ? 'border-slate-300 bg-white text-slate-800' : 'border-amber-300 bg-amber-50 text-amber-800',
                          )}
                          value={team.teamType ?? ''}
                          onChange={(e) => void setTeamType(team, (e.target.value || null) as Team['teamType'])}
                          aria-label={`Internal or Outsource: team ${team.name}`}
                          title={`Set for the whole team ${team.name}`}
                        >
                          <option value="">Not set</option>
                          <option value="internal">Internal</option>
                          <option value="outsource">Outsource</option>
                        </select>
                      ) : team.teamType ? (
                        <Badge tone={team.teamType === 'internal' ? 'blue' : 'slate'}>{team.teamType === 'internal' ? 'Internal' : 'Outsource'}</Badge>
                      ) : (
                        <span className="text-amber-700">Not set</span>
                      );
                    })()}
                  </td>
                  <td className="px-4 py-2.5">{a.supervisorName ?? '—'}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    {a.kind === 'bot' ? '—' : a.online === 1 ? <span className="font-medium text-emerald-600">● On duty</span> : lastActiveText(a.lastActive)}
                  </td>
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
                  <td colSpan={11} className="px-4 py-8 text-center text-slate-500">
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

/** "12 min ago", "3 h ago", or the date and time for older activity. */
function lastActiveText(iso: string | null | undefined): string {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  const min = Math.round((Date.now() - t) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
  return formatDateTime(iso);
}

function AgentForm({ agent, teams, people, onClose, onSaved }: { agent: Agent | null; teams: Team[]; people: Person[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    agentCode: agent?.agentCode ?? '',
    name: agent?.name ?? '',
    realName: agent?.realName ?? '',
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
      const payload = { name: f.name, realName: f.realName.trim() || null, kind: f.kind, teamId: f.teamId || null, supervisorUserId: f.supervisorUserId || null, status: f.status };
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
        <Field label="Real name" hint="As in your own records (Google Sheet “CS Name”). Used in mistake notifications, the Sheet and QA reports; empty = the name above.">
          <Input value={f.realName} maxLength={100} onChange={(e) => setF({ ...f, realName: e.target.value })} placeholder="e.g. Mittana Siva" />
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
