import { useState, type FormEvent } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { Alert, Button, Field, Input } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';

export function AuthCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen place-items-center bg-slate-50 p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center justify-center gap-2">
          <div className="grid size-8 place-items-center rounded-md bg-brand-600 text-xs font-bold text-white">QA</div>
          <span className="text-base font-semibold tracking-tight">ICX QA Intelligence</span>
        </div>
        <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
          <h1 className="text-lg font-semibold">{title}</h1>
          {children}
        </div>
      </div>
    </div>
  );
}

export function Login() {
  const { user, signIn } = useAuth();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forgot, setForgot] = useState(false);
  const [forgotSent, setForgotSent] = useState(false);

  if (user) return <Navigate to={params.get('next') || '/dashboard'} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (forgot) {
        await api('/auth/forgot', { json: { email } });
        setForgotSent(true);
      } else {
        await signIn(email, password); // PBKDF2 in the browser takes ~0.5 s
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard title={forgot ? 'Forgot password' : 'Sign in'}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="E-mail">
          <Input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        </Field>
        {!forgot && (
          <Field label="Password">
            <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
        )}
        {error && <Alert>{error}</Alert>}
        {forgotSent && (
          <Alert tone="success">
            Request received. An administrator will send you a reset link through your company channel.
          </Alert>
        )}
        <Button type="submit" variant="primary" loading={busy} className="w-full">
          {forgot ? 'Request a reset link' : 'Sign in'}
        </Button>
      </form>
      <button
        type="button"
        className="text-sm text-brand-600 hover:underline"
        onClick={() => {
          setForgot(!forgot);
          setForgotSent(false);
          setError(null);
        }}
      >
        {forgot ? 'Back to sign in' : 'Forgot password?'}
      </button>
    </AuthCard>
  );
}
