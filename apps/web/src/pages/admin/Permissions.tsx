import type { Permission, Role } from '@icx/shared';
import { useEffect, useState } from 'react';
import { Alert, Button, PageHeader } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { ROLE_LABELS } from '../../lib/auth';

const PERMISSION_LABELS: Record<Permission, string> = {
  'dashboard.view': 'View dashboard',
  'dashboard.view_summary_only': 'View dashboard (summary only)',
  'chats.view': 'Read chat conversations',
  'chats.translate': 'Use translation',
  'imports.create': 'Import chat data (not used)',
  'qa.reevaluate': 'Re-run QA detection',
  'qa.review': 'Review QA findings',
  'qa.override_session': 'Override a session result',
  'sop.manage_documents': 'Upload / delete SOP documents',
  'sop.manage_rules': 'Write SOP rules (drafts)',
  'sop.approve_rules': 'Approve SOP rules (puts them into effect)',
  'reports.view': 'View reports',
  'reports.export': 'Export reports',
  'agents.manage': 'Manage agents and teams',
  'users.manage': 'Manage users',
  'permissions.manage': 'Change role permissions',
  'audit.view': 'View activity logs',
  'usage.view': 'View free-tier usage',
  'settings.usage_limits': 'Change usage limits',
  'settings.qa_thresholds': 'Change QA thresholds',
  'integrations.manage': 'Manage the ICX connection (Genie account, reading)',
};
const LOCKED: Partial<Record<Role, Permission[]>> = { super_admin: ['users.manage', 'permissions.manage'] };

export function Permissions() {
  const [roles, setRoles] = useState<Role[]>([]);
  const [perms, setPerms] = useState<Permission[]>([]);
  const [matrix, setMatrix] = useState<Record<string, Permission[]>>({});
  const [saved, setSaved] = useState<Record<string, Permission[]>>({});
  const [busy, setBusy] = useState<Role | null>(null);
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);

  useEffect(() => {
    api<{ roles: Role[]; permissions: Permission[]; matrix: Record<string, Permission[]> }>('/admin/permissions').then(
      (r) => {
        setRoles(r.roles);
        setPerms(r.permissions);
        setMatrix(r.matrix);
        setSaved(r.matrix);
      },
      (e) => setMsg({ tone: 'error', text: errorMessage(e) }),
    );
  }, []);

  const toggle = (role: Role, p: Permission) =>
    setMatrix((m) => ({ ...m, [role]: m[role]!.includes(p) ? m[role]!.filter((x) => x !== p) : [...m[role]!, p] }));
  const dirty = (role: Role) => [...(matrix[role] ?? [])].sort().join() !== [...(saved[role] ?? [])].sort().join();

  const save = async (role: Role) => {
    setBusy(role);
    setMsg(null);
    try {
      await api(`/admin/permissions/${role}`, { method: 'PUT', json: { permissions: matrix[role] } });
      setSaved((s) => ({ ...s, [role]: matrix[role]! }));
      setMsg({ tone: 'success', text: `${ROLE_LABELS[role]} permissions saved. They apply on each user's next action.` });
    } catch (e) {
      setMsg({ tone: 'error', text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6 p-8">
      <PageHeader title="Role permissions" description="What each role can do. Changes are recorded in the activity log." />
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-xs text-slate-500">
            <tr>
              <th className="px-4 py-3 text-left font-medium uppercase tracking-wide">Permission</th>
              {roles.map((r) => (
                <th key={r} className="px-3 py-3 text-center font-medium">
                  {ROLE_LABELS[r]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {perms.map((p) => (
              <tr key={p}>
                <td className="px-4 py-2.5">
                  {PERMISSION_LABELS[p]} <span className="ml-1 font-mono text-xs text-slate-400">{p}</span>
                </td>
                {roles.map((r) => {
                  const locked = LOCKED[r]?.includes(p);
                  return (
                    <td key={r} className="px-3 py-2.5 text-center">
                      <input
                        type="checkbox"
                        aria-label={`${ROLE_LABELS[r]}: ${PERMISSION_LABELS[p]}`}
                        className="size-4 accent-brand-600"
                        checked={matrix[r]?.includes(p) ?? false}
                        disabled={locked}
                        onChange={() => toggle(r, p)}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-slate-50">
            <tr>
              <td className="px-4 py-3 text-xs text-slate-500">Team Leaders always see only their own team's data.</td>
              {roles.map((r) => (
                <td key={r} className="px-3 py-3 text-center">
                  <Button variant={dirty(r) ? 'primary' : 'secondary'} disabled={!dirty(r)} loading={busy === r} onClick={() => save(r)}>
                    Save
                  </Button>
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
