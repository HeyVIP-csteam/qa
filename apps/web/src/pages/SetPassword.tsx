import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Alert, Button, Field, Input } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { MIN_PASSWORD_LENGTH, deriveKey, newSalt, passwordProblem } from '../lib/password';
import { AuthCard } from './Login';

/** /activate?token=… and /reset?token=… — set a password from a one-time link. */
export function SetPassword({ mode }: { mode: 'activate' | 'reset' }) {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [info, setInfo] = useState<{ email: string; name: string; iterations: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    api<{ email: string; name: string; iterations: number }>('/auth/token-info', { json: { token } }).then(setInfo, (e) =>
      setLoadError(errorMessage(e)),
    );
  }, [token]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const problem = passwordProblem(password, confirm);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      const salt = newSalt();
      const derivedKey = await deriveKey(password, salt, info!.iterations);
      await api('/auth/set-password', { json: { token, salt, iterations: info!.iterations, derivedKey } });
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const title = mode === 'activate' ? 'Activate your account' : 'Reset your password';
  if (loadError) {
    return (
      <AuthCard title={title}>
        <Alert>{loadError}</Alert>
        <Link to="/login" className="text-sm text-brand-600 hover:underline">
          Go to sign in
        </Link>
      </AuthCard>
    );
  }
  if (done) {
    return (
      <AuthCard title={title}>
        <Alert tone="success">Your password is set. You can now sign in as {info?.email}.</Alert>
        <Link to="/login">
          <Button variant="primary" className="w-full">
            Go to sign in
          </Button>
        </Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard title={title}>
      {!info ? (
        <p className="text-sm text-slate-500">Checking link…</p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm text-slate-600">
            {info.name} · <span className="font-medium">{info.email}</span>
          </p>
          <Field label="New password" hint={`At least ${MIN_PASSWORD_LENGTH} characters, with letters and numbers.`}>
            <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
          </Field>
          <Field label="Repeat new password">
            <Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </Field>
          {error && <Alert>{error}</Alert>}
          <Button type="submit" variant="primary" loading={busy} className="w-full">
            Set password
          </Button>
        </form>
      )}
    </AuthCard>
  );
}
