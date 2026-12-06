import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Input, PageHeader, formatDateTime } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';

interface Log {
  id: number;
  action: string;
  entityType: string;
  entityId: string | null;
  detail: unknown;
  ip: string | null;
  createdAt: string;
  actorName: string | null;
  actorEmail: string | null;
}

export function AuditLogs() {
  const [logs, setLogs] = useState<Log[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [action, setAction] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (before?: number) => {
      setBusy(true);
      try {
        const qs = new URLSearchParams({ limit: '50', ...(before ? { before: String(before) } : {}), ...(action ? { action } : {}) });
        const r = await api<{ logs: Log[]; nextBefore: number | null }>(`/admin/audit-logs?${qs}`);
        setLogs((l) => (before ? [...l, ...r.logs] : r.logs));
        setNext(r.nextBefore);
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setBusy(false);
      }
    },
    [action],
  );
  useEffect(() => void load(), [load]);

  return (
    <div className="space-y-6 p-8">
      <PageHeader title="Activity logs" description="Every sign-in, user change, permission change and review action. Entries can never be edited or deleted." />
      <div className="max-w-xs">
        <Input placeholder="Filter by action, e.g. auth. or user." value={action} onChange={(e) => setAction(e.target.value)} />
      </div>
      {error && <Alert>{error}</Alert>}
      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3 font-medium">Time</th>
              <th className="px-4 py-3 font-medium">Who</th>
              <th className="px-4 py-3 font-medium">Action</th>
              <th className="px-4 py-3 font-medium">Target</th>
              <th className="px-4 py-3 font-medium">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {logs.map((l) => (
              <tr key={l.id} className="align-top">
                <td className="whitespace-nowrap px-4 py-2.5 text-slate-500">{formatDateTime(l.createdAt)}</td>
                <td className="whitespace-nowrap px-4 py-2.5">{l.actorName ?? <span className="text-slate-400">System</span>}</td>
                <td className="px-4 py-2.5 font-mono text-xs">{l.action}</td>
                <td className="px-4 py-2.5 text-xs text-slate-500">
                  {l.entityType}
                  {l.entityId ? ` · ${l.entityId.slice(0, 18)}` : ''}
                </td>
                <td className="max-w-md truncate px-4 py-2.5 font-mono text-xs text-slate-500" title={JSON.stringify(l.detail)}>
                  {JSON.stringify(l.detail) === '{}' ? '' : JSON.stringify(l.detail)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {next && (
        <Button onClick={() => load(next)} loading={busy}>
          Load older entries
        </Button>
      )}
    </div>
  );
}
