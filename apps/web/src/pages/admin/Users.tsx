import { ASSIGNABLE_ROLES, type Role } from '@icx/shared';
import { KeyRound, Pencil, UserCheck, UserPlus, UserX } from 'lucide-react';
import { confirmDialog } from '../../components/Feedback';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, Badge, Button, CopyLink, Field, Input, Modal, PageHeader, Select, formatDateTime } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import { ROLE_LABELS, useAuth } from '../../lib/auth';

interface UserRow {
  id: string;
  email: string;
  name: string;
  role: Role;
  teamId: string | null;
  teamName: string | null;
  status: 'pending' | 'active' | 'disabled';
  lastLoginAt: string | null;
  locked: number;
  /** Currencies the account may see; null = all. */
  currencies: string[] | null;
}
interface Team {
  id: string;
  name: string;
}
interface ResetRequest {
  id: string;
  email: string;
  createdAt: string;
  userId: string | null;
  name: string | null;
}

/** Square bordered action button of the Users table. */
const ACTION_BTN = 'grid size-8 place-items-center rounded-md border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900';

const STATUS_TONE = { pending: 'amber', active: 'green', disabled: 'slate' } as const;

export function Users() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [currencyChoices, setCurrencyChoices] = useState<string[]>([]);
  const [requests, setRequests] = useState<ResetRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<UserRow | 'new' | null>(null);
  const [link, setLink] = useState<{ title: string; link: string; note: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [u, t, r] = await Promise.all([
        api<{ users: UserRow[]; currencyChoices?: string[] }>('/admin/users'),
        api<{ teams: Team[] }>('/teams'),
        api<{ requests: ResetRequest[] }>('/admin/reset-requests'),
      ]);
      setUsers(u.users);
      setCurrencyChoices(u.currencyChoices ?? []);
      setTeams(t.teams);
      setRequests(r.requests);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const roleOptions: readonly Role[] = ASSIGNABLE_ROLES;

  const sendLink = async (u: { id: string; name: string }) => {
    try {
      const r = await api<{ purpose: string; link: string }>(`/admin/users/${u.id}/reset-link`, { method: 'POST' });
      setLink({
        title: r.purpose === 'activate' ? `Activation link for ${u.name}` : `Password reset link for ${u.name}`,
        link: r.link,
        note:
          r.purpose === 'activate'
            ? 'Send this link to the user through your company channel. Valid for 7 days, one use.'
            : 'Send this link to the user through your company channel. Valid for 24 hours, one use. Their current sessions end when it is used.',
      });
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <div className="space-y-6 p-4 sm:p-6 xl:p-8">
      <PageHeader
        title="Users & Roles"
        description="Create accounts, assign roles and teams, and send activation or password reset links."
        actions={
          <Button variant="primary" onClick={() => setEditing('new')}>
            <UserPlus className="size-4" /> Add user
          </Button>
        }
      />
      {error && <Alert>{error}</Alert>}

      {requests.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
          <h2 className="text-base font-semibold text-amber-900">Password reset requests</h2>
          <ul className="mt-2 divide-y divide-amber-200">
            {requests.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-4 py-2 text-sm">
                <span>
                  {r.name ?? r.email} <span className="text-amber-800">· {r.email} · {formatDateTime(r.createdAt)}</span>
                </span>
                <span className="flex gap-2">
                  {r.userId && (
                    <Button onClick={() => sendLink({ id: r.userId!, name: r.name ?? r.email })}>
                      <KeyRound className="size-4" /> Create reset link
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    onClick={async () => {
                      await api(`/admin/reset-requests/${r.id}/dismiss`, { method: 'POST' });
                      await load();
                    }}
                  >
                    Dismiss
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500">
            <tr>
              <th className="px-4 py-3 font-medium">Name</th>
              <th className="px-4 py-3 font-medium">Email</th>
              <th className="px-4 py-3 font-medium">Role</th>
              <th className="px-4 py-3 font-medium">Team</th>
              <th className="px-4 py-3 font-medium">Currency</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">Last sign-in</th>
              <th className="w-40 px-4 py-3 text-center font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {users.map((u) => {
              const protectedRow = u.role === 'super_admin' && me?.role !== 'super_admin';
              return (
                <tr key={u.id} className={u.status === 'disabled' ? 'text-slate-400' : ''}>
                  <td className="px-4 py-3 font-medium">{u.name}</td>
                  <td className="px-4 py-3 text-slate-600">{u.email}</td>
                  <td className="px-4 py-3">{ROLE_LABELS[u.role]}</td>
                  <td className="px-4 py-3">{u.teamName ?? '—'}</td>
                  <td className="px-4 py-3">
                    {u.role === 'super_admin' || !u.currencies ? (
                      <span className="text-slate-500">All</span>
                    ) : (
                      <span className="inline-flex gap-1">
                        {u.currencies.map((c) => (
                          <Badge key={c} tone="blue">
                            {c}
                          </Badge>
                        ))}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone={STATUS_TONE[u.status]}>{u.status === 'disabled' ? 'inactive' : u.status}</Badge> {u.locked ? <Badge tone="red">locked</Badge> : null}
                  </td>
                  <td className="px-4 py-3 text-slate-500">{formatDateTime(u.lastLoginAt)}</td>
                  <td className="px-4 py-3">
                    {/* Three fixed places (active / inactive, link, edit), so the buttons line up on every row. */}
                    {!protectedRow && (
                      <div className="grid grid-cols-3 justify-items-center gap-2">
                        {u.id !== me?.id && u.role !== 'super_admin' && u.status !== 'pending' ? (
                          <button
                            type="button"
                            className={cn(ACTION_BTN, u.status === 'disabled' ? 'border-emerald-200 text-emerald-600 hover:bg-emerald-50' : 'border-red-200 text-red-600 hover:bg-red-50')}
                            title={u.status === 'disabled' ? 'Make active: the account can sign in again' : 'Make inactive: signs the user out and blocks sign-in (nothing is deleted)'}
                            aria-label={u.status === 'disabled' ? 'Make active' : 'Make inactive'}
                            onClick={async () => {
                              const toActive = u.status === 'disabled';
                              const ok = await confirmDialog(
                                toActive
                                  ? { title: `Make ${u.name} active?`, message: 'The account can sign in again with its password.', confirmLabel: 'Make active' }
                                  : {
                                      title: `Make ${u.name} inactive?`,
                                      message: 'The user is signed out at once and cannot sign in until made active again. Their reviews and history stay.',
                                      confirmLabel: 'Make inactive',
                                      danger: true,
                                    },
                              );
                              if (!ok) return;
                              try {
                                await api(`/admin/users/${u.id}`, { method: 'PATCH', json: { status: toActive ? 'active' : 'disabled' } });
                                await load();
                              } catch (e) {
                                setError(errorMessage(e));
                              }
                            }}
                          >
                            {u.status === 'disabled' ? <UserCheck className="size-4" /> : <UserX className="size-4" />}
                          </button>
                        ) : (
                          <span className="size-8" aria-hidden />
                        )}
                        {u.status !== 'disabled' ? (
                          <button type="button" className={ACTION_BTN} onClick={() => sendLink(u)} title={u.status === 'pending' ? 'New activation link' : 'Password reset link'} aria-label="Send a link">
                            <KeyRound className="size-4" />
                          </button>
                        ) : (
                          <span className="size-8" aria-hidden />
                        )}
                        <button type="button" className={ACTION_BTN} onClick={() => setEditing(u)} title="Edit" aria-label="Edit">
                          <Pencil className="size-4" />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {editing && (
        <UserForm
          user={editing === 'new' ? null : editing}
          isSelf={editing !== 'new' && editing.id === me?.id}
          roles={roleOptions}
          teams={teams}
          currencyChoices={currencyChoices}
          onClose={() => setEditing(null)}
          onSaved={async (activationLink, name) => {
            setEditing(null);
            if (activationLink) {
              setLink({
                title: `Activation link for ${name}`,
                link: activationLink,
                note: 'Send this link to the new user through your company channel. Valid for 7 days, one use.',
              });
            }
            await load();
          }}
        />
      )}
      {link && (
        <Modal title={link.title} onClose={() => setLink(null)} wide>
          <CopyLink link={link.link} note={link.note} />
        </Modal>
      )}
    </div>
  );
}

function UserForm({
  user,
  isSelf,
  roles,
  teams,
  currencyChoices,
  onClose,
  onSaved,
}: {
  user: UserRow | null;
  isSelf: boolean;
  roles: readonly Role[];
  teams: Team[];
  currencyChoices: string[];
  onClose: () => void;
  onSaved: (activationLink: string | null, name: string) => void;
}) {
  const [form, setForm] = useState({
    email: user?.email ?? '',
    name: user?.name ?? '',
    role: (user?.role ?? 'admin') as Role,
    teamId: user?.teamId ?? '',
    status: user?.status ?? 'pending',
  });
  // New accounts start with no currency chosen; existing ones show what they can see (all when not limited).
  const [currencies, setCurrencies] = useState<string[]>(user ? (user.currencies ?? currencyChoices) : []);
  const [currenciesTouched, setCurrenciesTouched] = useState(false);
  const isOwner = user?.role === 'super_admin';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isOwner && currencies.length === 0) {
      setError('Choose at least one currency this account may see.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (user) {
        await api(`/admin/users/${user.id}`, {
          method: 'PATCH',
          json: {
            name: form.name,
            // The role is only sent when it changes (the Owner's role and retired roles are never re-sent).
            ...(form.role !== user.role ? { role: form.role } : {}),
            teamId: form.teamId || null,
            ...(user.status !== 'pending' ? { status: form.status } : {}),
            ...(currenciesTouched && !isOwner ? { currencies } : {}),
          },
        });
        onSaved(null, form.name);
      } else {
        const r = await api<{ activationLink: string }>('/admin/users', {
          json: { email: form.email, name: form.name, role: form.role, teamId: form.teamId || null, currencies },
        });
        onSaved(r.activationLink, form.name);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={user ? `Edit ${user.name}` : 'Add user'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="E-mail">
          <Input type="email" required disabled={Boolean(user)} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        </Field>
        <Field label="Name">
          <Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        <Field label="Role" hint={isSelf ? 'You cannot change your own role.' : user?.role === 'super_admin' ? 'There is only one Owner.' : 'Admin: all QA work. Team Leader: only their own team.'}>
          <Select disabled={isSelf || user?.role === 'super_admin'} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
            {(user && !roles.includes(user.role) ? [user.role, ...roles] : roles).map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Team" hint={form.role === 'team_leader' ? 'Required: Team Leaders only see their own team.' : 'Optional.'}>
          <Select value={form.teamId} onChange={(e) => setForm({ ...form, teamId: e.target.value })}>
            <option value="">No team</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Currency"
          hint={isOwner ? 'The Owner always sees every currency.' : 'Chats, agents, teams and reports of other currencies are hidden from this account. Tick both to give both.'}
        >
          {isOwner ? (
            <p className="text-sm text-slate-600">All currencies</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {currencyChoices.map((c) => {
                const on = currencies.includes(c);
                return (
                  <label
                    key={c}
                    className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${on ? 'border-brand-500 bg-brand-50 text-brand-800' : 'border-slate-300 text-slate-700'}`}
                  >
                    <input
                      type="checkbox"
                      className="size-4"
                      checked={on}
                      onChange={(e) => {
                        setCurrenciesTouched(true);
                        setCurrencies((cur) => (e.target.checked ? [...cur, c] : cur.filter((x) => x !== c)));
                      }}
                    />
                    {c}
                  </label>
                );
              })}
            </div>
          )}
        </Field>
        {user && user.status !== 'pending' && !isSelf && (
          <Field label="Status">
            <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as UserRow['status'] })}>
              <option value="active">Active</option>
              <option value="disabled">Inactive (signs the user out, blocks sign-in)</option>
            </Select>
          </Field>
        )}
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            {user ? 'Save' : 'Create and get activation link'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
