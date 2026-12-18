import { CheckCircle2, Database, ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Alert, Button, CopyLink, Field, Input } from '../components/ui';
import { AuthCard } from './Login';

interface Status {
  applied: string[];
  pending: string[];
  hasSuperAdmin: boolean;
}

async function call<T>(path: string, token: string, init: { method?: 'GET' | 'POST'; json?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api/setup/${path}`, {
    method: init.method ?? (init.json ? 'POST' : 'GET'),
    headers: { 'x-setup-token': token, 'content-type': 'application/json' },
    ...(init.json ? { body: JSON.stringify(init.json) } : {}),
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    const code = body.error ?? `HTTP ${res.status}`;
    throw new Error(
      {
        SETUP_DISABLED: 'Setup is disabled. Add the SETUP_TOKEN secret (at least 16 characters) in Cloudflare and redeploy.',
        INVALID_SETUP_TOKEN: 'Wrong setup token.',
        SUPER_ADMIN_EXISTS: 'The Owner account already exists. Sign in and manage users from Users & Roles.',
        EMAIL_IN_USE: 'This e-mail already belongs to another user.',
        DATABASE_NOT_INITIALIZED: 'Initialize the database first.',
        VALIDATION_FAILED: 'Enter a valid e-mail and name.',
      }[code] ?? code,
    );
  }
  return body;
}

/** /setup — database initialisation and the Owner account, protected by the SETUP_TOKEN secret. */
export function Setup() {
  const [token, setToken] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [admin, setAdmin] = useState({ email: '', name: '' });
  const [activation, setActivation] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const check = () => run(async () => setStatus(await call<Status>('status', token)));

  const migrate = () =>
    run(async () => {
      setLog([]);
      for (let i = 0; i < 50; i++) {
        const r = await call<{ applied: string | null; pending: string[] }>('migrate', token, { method: 'POST' });
        if (!r.applied) break;
        setLog((l) => [...l, `Applied ${r.applied}`]);
        if (r.pending.length === 0) break;
      }
      setStatus(await call<Status>('status', token));
    });

  const createAdmin = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await call<{ activationLink: string }>('bootstrap-admin', token, { json: admin });
      setActivation(r.activationLink);
    });
  };

  const dbReady = status !== null && status.pending.length === 0;

  return (
    <AuthCard title="System setup">
      <p className="text-sm text-slate-600">For the person deploying the system. Everything here is safe to run more than once.</p>
      <Field label="Setup token">
        <Input
          type="password"
          autoComplete="off"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="The SETUP_TOKEN value saved in Cloudflare"
        />
      </Field>
      <div className="flex gap-2">
        <Button onClick={check} disabled={busy || !token}>
          Check status
        </Button>
        <Button variant="primary" onClick={migrate} loading={busy} disabled={!token}>
          <Database className="size-4" /> Initialize / update database
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
      {log.length > 0 && (
        <ul className="rounded-md bg-slate-50 px-3 py-2 font-mono text-xs text-slate-700">
          {log.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
      {status && (
        <p className={dbReady ? 'flex items-center gap-2 text-sm font-medium text-emerald-700' : 'text-sm text-amber-800'}>
          {dbReady ? (
            <>
              <CheckCircle2 className="size-4" /> Database is up to date ({status.applied.length} updates applied).
            </>
          ) : (
            `${status.pending.length} database update(s) waiting: ${status.pending.join(', ')}`
          )}
        </p>
      )}

      {dbReady && !status.hasSuperAdmin && (
        <form onSubmit={createAdmin} className="space-y-3 border-t border-slate-200 pt-4">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <ShieldCheck className="size-4 text-brand-600" /> Create the Owner account
          </h2>
          {activation ? (
            <CopyLink
              link={activation}
              note="Open this link to set the Owner password (valid for 7 days, one use). Then sign in and invite everyone else from Users & Roles."
            />
          ) : (
            <>
              <Field label="Name">
                <Input value={admin.name} onChange={(e) => setAdmin({ ...admin, name: e.target.value })} required />
              </Field>
              <Field label="E-mail">
                <Input type="email" value={admin.email} onChange={(e) => setAdmin({ ...admin, email: e.target.value })} required />
              </Field>
              <Button type="submit" variant="primary" loading={busy}>
                Create Owner
              </Button>
            </>
          )}
        </form>
      )}
      {dbReady && status.hasSuperAdmin && (
        <Alert tone="info">
          The Owner account exists. <a href="/login" className="font-medium underline">Sign in</a> to manage users.
        </Alert>
      )}
    </AuthCard>
  );
}
