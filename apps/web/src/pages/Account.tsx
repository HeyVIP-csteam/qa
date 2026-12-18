import { useState, type FormEvent } from 'react';
import { Alert, Button, Field, Input, PageHeader } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { ROLE_LABELS, useAuth } from '../lib/auth';
import { MIN_PASSWORD_LENGTH, PBKDF2_ITERATIONS, deriveKey, newSalt, passwordProblem } from '../lib/password';

export function Account() {
  const { user } = useAuth();
  const [f, setF] = useState({ current: '', next: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const problem = passwordProblem(f.next, f.confirm);
    if (problem) return setMsg({ tone: 'error', text: problem });
    setBusy(true);
    setMsg(null);
    try {
      const { salt, iterations } = await api<{ salt: string; iterations: number }>('/auth/salt', { json: { email: user!.email } });
      const currentDerivedKey = await deriveKey(f.current, salt, iterations);
      const s = newSalt();
      const derivedKey = await deriveKey(f.next, s, PBKDF2_ITERATIONS);
      await api('/auth/change-password', { json: { currentDerivedKey, salt: s, iterations: PBKDF2_ITERATIONS, derivedKey } });
      setF({ current: '', next: '', confirm: '' });
      setMsg({ tone: 'success', text: 'Password changed. You were signed out on all other devices.' });
    } catch (err) {
      setMsg({ tone: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-md space-y-6 p-8">
      <PageHeader title="My account" />
      <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm">
        <div className="font-medium">{user?.name}</div>
        <div className="text-slate-500">
          {user?.email} · {user && ROLE_LABELS[user.role]}
        </div>
      </div>
      <form onSubmit={submit} className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="text-base font-semibold text-slate-900">Change password</h2>
        <Field label="Current password">
          <Input type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} />
        </Field>
        <Field label="New password" hint={`At least ${MIN_PASSWORD_LENGTH} characters, with letters and numbers.`}>
          <Input type="password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} />
        </Field>
        <Field label="Repeat new password">
          <Input type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} />
        </Field>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Button type="submit" variant="primary" loading={busy}>
          Change password
        </Button>
      </form>
    </div>
  );
}
