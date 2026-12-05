import { CheckCircle2, Database, Loader2, XCircle } from 'lucide-react';
import { useState } from 'react';

interface Status {
  applied: string[];
  pending: string[];
}

async function call<T>(path: string, token: string, method: 'GET' | 'POST' = 'GET'): Promise<T> {
  const res = await fetch(`/api/setup/${path}`, { method, headers: { 'x-setup-token': token } });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    const code = body.error ?? `HTTP ${res.status}`;
    throw new Error(
      code === 'SETUP_DISABLED'
        ? 'Setup is disabled. Add the SETUP_TOKEN secret (at least 16 characters) in Cloudflare and redeploy.'
        : code === 'INVALID_SETUP_TOKEN'
          ? 'Wrong setup token.'
          : code,
    );
  }
  return body;
}

/** Database initialisation / update from the browser. Reachable at /setup (not in the menu). */
export function Setup() {
  const [token, setToken] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await call<Status>('status', token));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const migrate = async () => {
    setBusy(true);
    setError(null);
    setLog([]);
    try {
      // One migration per request (free-plan limits); repeat until nothing is pending.
      for (let i = 0; i < 50; i++) {
        const r = await call<{ applied: string | null; pending: string[] }>('migrate', token, 'POST');
        if (!r.applied) break;
        setLog((l) => [...l, `Applied ${r.applied}`]);
        if (r.pending.length === 0) break;
      }
      setStatus(await call<Status>('status', token));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const upToDate = status !== null && status.pending.length === 0;

  return (
    <div className="max-w-2xl p-8">
      <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
        <Database className="size-5 text-brand-600" /> Database setup
      </h1>
      <p className="mt-2 text-sm text-slate-600">
        Creates or updates the database tables. Safe to run more than once: only missing updates are applied.
      </p>

      <div className="mt-6 space-y-4 rounded-lg border border-slate-200 bg-white p-5">
        <label className="block text-sm font-medium text-slate-700">
          Setup token
          <input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100"
            placeholder="The SETUP_TOKEN value you saved in Cloudflare"
          />
        </label>
        <div className="flex gap-3">
          <button
            onClick={check}
            disabled={busy || token.length === 0}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"
          >
            Check status
          </button>
          <button
            onClick={migrate}
            disabled={busy || token.length === 0}
            className="flex items-center gap-2 rounded-md bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {busy && <Loader2 className="size-4 animate-spin" />}
            Initialize / update database
          </button>
        </div>

        {error && (
          <p className="flex items-start gap-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
            <XCircle className="mt-0.5 size-4 shrink-0" /> {error}
          </p>
        )}
        {log.length > 0 && (
          <ul className="rounded-md bg-slate-50 px-3 py-2 font-mono text-xs text-slate-700">
            {log.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        )}
        {status && (
          <div className="text-sm">
            {upToDate ? (
              <p className="flex items-center gap-2 font-medium text-emerald-700">
                <CheckCircle2 className="size-4" /> Database is up to date ({status.applied.length} updates applied).
              </p>
            ) : (
              <p className="text-amber-800">
                {status.pending.length} update(s) waiting: {status.pending.join(', ')}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
