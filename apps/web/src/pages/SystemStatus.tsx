import { CheckCircle2, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type HealthResponse } from '../lib/api';

function Row({ label, ok, value }: { label: string; ok: boolean; value: string }) {
  const Icon = ok ? CheckCircle2 : XCircle;
  return (
    <div className="flex items-center justify-between border-b border-slate-100 py-3 last:border-0">
      <span className="text-sm text-slate-600">{label}</span>
      <span className="flex items-center gap-2 text-sm font-medium">
        <Icon className={ok ? 'size-4 text-emerald-600' : 'size-4 text-red-600'} />
        {value}
      </span>
    </div>
  );
}

export function SystemStatus() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<HealthResponse>('/health').then(setHealth, (e: Error) => setError(e.message));
  }, []);

  return (
    <div className="max-w-xl p-8">
      <h1 className="text-2xl font-semibold tracking-tight text-slate-900">System status</h1>
      <div className="mt-6 rounded-xl border border-slate-200 bg-white px-5">
        {error && <Row label="API" ok={false} value={`Unreachable (${error})`} />}
        {!health && !error && <p className="py-4 text-sm text-slate-500">Checking…</p>}
        {health && (
          <>
            <Row label="API" ok={health.status === 'ok'} value={`v${health.version} · ${health.env}`} />
            <Row label="Database (D1)" ok={health.db === 'ok'} value={health.db === 'ok' ? 'Connected' : 'Error'} />
            <Row label="Cloudflare plan" ok={health.plan === 'workers-free'} value="Workers Free" />
            <Row label="Sign-in secrets" ok={health.auth === 'configured'} value={health.auth === 'configured' ? 'Configured' : 'PASSWORD_PEPPER missing'} />
            <Row
              label="Translation (Workers AI)"
              ok={health.translation === 'configured'}
              value={health.translation === 'configured' ? 'Configured' : 'Not configured'}
            />
          </>
        )}
      </div>
    </div>
  );
}
