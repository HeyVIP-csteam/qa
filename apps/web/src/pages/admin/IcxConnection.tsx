import { AlertTriangle, Check, CheckCircle2, Circle, Copy, KeyRound, PlayCircle, RefreshCw, RotateCcw, Stethoscope } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import workerCode from '../../../../cron/worker.js?raw';
import { Alert, Badge, Button, Field, Input, Modal, PageHeader, formatDateTime } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { fmtInt } from '../../lib/charts';
import { channelLabel } from '../monitoring/shared';

interface Workspace {
  key: string;
  id: string;
  enabled: boolean;
}
interface ReaderConfig {
  enabled: boolean;
  workspaces: Workspace[];
  statuses: string[];
  backfillHours: number;
  overlapHours: number;
  sessionsPerRun: number;
  readBotOnly: boolean;
  chatLinkPattern: string;
}
interface ConfigResponse {
  config: ReaderConfig;
  account: { email: string; hasPassword: boolean } | null;
  accountUnreadable: boolean;
  triggerConfigured: boolean;
  lastTriggerAt: string | null;
  lastTestOkAt: string | null;
  loginBlockedUntil: string | null;
  serverConfigured: boolean;
}
interface Day {
  date: string;
  runs: number;
  listed: number;
  queued: number;
  stored: number;
  duplicates: number;
  conflicts: number;
  failed: number;
  icxRequests: number;
  lastRunAt: string | null;
}
interface StatusResponse {
  queue: { pending: number; done: number; failed: number };
  storedTotal: number;
  days: Day[];
  workspaces: { workspaceId: string; highWaterMs: number | null; scanOffset: number; lastListAt: string | null; lastOkAt: string | null; lastError: string | null; lastErrorAt: string | null }[];
  errors: { id: number; sessionId: string | null; workspace: string | null; kind: string; reason: string; at: string }[];
  failed: { sessionId: string; workspace: string; attempts: number; lastError: string | null; updatedAt: string }[];
}
interface RunResult {
  ran: boolean;
  reason?: string;
  workspace?: string;
  listed: number;
  queued: number;
  stored: number;
  duplicates: number;
  conflicts: number;
  failed: number;
  unresolvedSenders: number;
  skipped?: number;
  icxRequests: number;
  errors: string[];
}
interface ProbeResult {
  login: { ok: boolean; error?: string };
  icxRequests: number;
  workspaces: {
    key: string;
    ok: boolean;
    error?: string;
    statusCounts: Record<string, number>;
    matching: number;
    sessionFields: string[];
    sample?: {
      sessionId: string;
      channel: string;
      brand: string;
      agent: string;
      agentId: string;
      botOnly?: boolean;
      historyPages: number;
      messageFields: string[];
      messagesCarrySessionId: boolean;
      filteredOut: number;
      messageCount: number;
      senders: Record<string, number>;
      unresolvedSenders: number;
      preview: { time: string; sender: string; rule: string; name: string; text: string; fields: Record<string, string> }[];
    };
    sessionSummary?: Record<string, string>;
    detailSummary?: Record<string, string>;
  }[];
}

/** key=value list; the long, always-present fields last. */
const fmtFields = (f: Record<string, string>) =>
  Object.entries(f)
    .sort(([a], [b]) => Number(/^(id|created_at|updated_at|customer_id|session_id)$/.test(a)) - Number(/^(id|created_at|updated_at|customer_id|session_id)$/.test(b)))
    .map(([k, v]) => `${k}=${v}`)
    .join('  ');

const REASONS: Record<string, string> = {
  disabled: 'Reading is switched off.',
  locked: 'Another run is in progress. Try again in a minute.',
  no_account: 'Set the Genie account first.',
  usage_paused: "Paused: today's free database write allowance is nearly used. It resumes after the daily reset (08:00 Taipei).",
  not_configured: 'The server secrets PASSWORD_PEPPER / CUSTOMER_ID_SALT are missing in Cloudflare.',
};

/** A trigger call within the last 3 minutes means the scheduled Worker is running. */
const triggerAlive = (iso: string | null) => !!iso && Date.now() - Date.parse(iso) < 3 * 60_000;

export function IcxConnection() {
  const [cfg, setCfg] = useState<ConfigResponse | null>(null);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [lastRun, setLastRun] = useState<RunResult | null>(null);
  const [triggerKey, setTriggerKey] = useState<string | null>(null);
  const [showTriggerHelp, setShowTriggerHelp] = useState(false);

  const load = useCallback(async () => {
    try {
      const [c, s] = await Promise.all([api<ConfigResponse>('/icx/config'), api<StatusResponse>('/icx/status')]);
      setCfg(c);
      setStatus(s);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  if (!cfg || !status) return <div className="p-8 text-sm text-slate-500">{error ?? 'Loading…'}</div>;

  const today = status.days.find((d) => d.date === new Date().toISOString().slice(0, 10));
  const alive = triggerAlive(cfg.lastTriggerAt);
  const steps: { done: boolean; label: string; hint: string }[] = [
    { done: !!cfg.account, label: 'Genie account', hint: 'A dedicated ICX Genie account for the QA system.' },
    { done: !!cfg.lastTestOkAt, label: 'Connection test', hint: cfg.lastTestOkAt ? `Passed ${formatDateTime(cfg.lastTestOkAt)}.` : 'Sign in and read one finished chat.' },
    { done: cfg.triggerConfigured && alive, label: 'Every-minute trigger', hint: cfg.triggerConfigured ? (alive ? 'Running.' : 'Key created; waiting for the first call from the trigger Worker.') : 'Create the key and the small trigger Worker.' },
    { done: cfg.config.enabled, label: 'Reading switched on', hint: 'Turn on under Reading settings.' },
  ];

  async function runNow() {
    setSyncing(true);
    try {
      const r = await api<RunResult>('/icx/sync', { method: 'POST' });
      setLastRun(r);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSyncing(false);
    }
  }

  async function test() {
    setTesting(true);
    setProbe(null);
    try {
      setProbe(await api<ProbeResult>('/icx/test', { method: 'POST' }));
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="space-y-8 p-8">
      <PageHeader
        title="ICX Connection"
        description="The QA system signs in to ICX Genie with its own account and reads finished chats every minute. It only reads; it never sends anything to customers."
        actions={
          <>
            <Button onClick={test} loading={testing} disabled={!cfg.account}>
              <Stethoscope className="size-4" /> Test connection
            </Button>
            <Button variant="primary" onClick={runNow} loading={syncing} disabled={!cfg.account}>
              <PlayCircle className="size-4" /> Sync now
            </Button>
          </>
        }
      />
      {error && <Alert>{error}</Alert>}
      {!cfg.serverConfigured && <Alert>The server secrets PASSWORD_PEPPER and CUSTOMER_ID_SALT must be set in Cloudflare before ICX can be connected.</Alert>}
      {cfg.accountUnreadable && <Alert>The stored Genie account can no longer be decrypted (the PASSWORD_PEPPER secret changed). Enter it again.</Alert>}
      {cfg.loginBlockedUntil && (
        <Alert>
          The last sign-in to ICX failed, so automatic sign-in is paused until {formatDateTime(cfg.loginBlockedUntil)} to avoid locking the Genie account.
          Check the account below, then use Test connection.
        </Alert>
      )}

      {/* Setup checklist */}
      <section className="grid gap-3 md:grid-cols-4">
        {steps.map((s, i) => (
          <div key={s.label} className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-sm font-medium">
              {s.done ? <CheckCircle2 className="size-4 text-emerald-600" aria-hidden /> : <Circle className="size-4 text-slate-300" aria-hidden />}
              <span>
                {i + 1}. {s.label}
              </span>
              <span className="sr-only">{s.done ? '(done)' : '(to do)'}</span>
            </div>
            <p className="mt-1 text-xs text-slate-500">{s.hint}</p>
          </div>
        ))}
      </section>

      {/* Figures */}
      <section className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {(
          [
            ['ICX chats stored', status.storedTotal],
            ['Stored today', today?.stored ?? 0],
            ['Waiting to be read', status.queue.pending],
            ['Could not be read', status.queue.failed],
            ['ICX requests today', today?.icxRequests ?? 0],
          ] as const
        ).map(([label, v]) => (
          <div key={label} className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">{label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{fmtInt(v)}</div>
          </div>
        ))}
      </section>
      <p className="-mt-5 text-xs text-slate-500">Last run: {formatDateTime(today?.lastRunAt ?? status.days[0]?.lastRunAt ?? null)} · Last trigger call: {formatDateTime(cfg.lastTriggerAt)}</p>

      {lastRun && <RunSummary r={lastRun} onClose={() => setLastRun(null)} />}
      {probe && <ProbeView probe={probe} statuses={cfg.config.statuses} onClose={() => setProbe(null)} />}

      <div className="grid gap-6 lg:grid-cols-2">
        <AccountCard cfg={cfg} onSaved={load} />
        <TriggerCard
          cfg={cfg}
          alive={alive}
          onCreate={async () => {
            try {
              const r = await api<{ key: string }>('/icx/trigger-key', { method: 'POST' });
              setTriggerKey(r.key);
              setShowTriggerHelp(true);
              await load();
            } catch (e) {
              setError(errorMessage(e));
            }
          }}
          onHelp={() => setShowTriggerHelp(true)}
        />
      </div>

      <SettingsCard config={cfg.config} onSaved={load} />

      <ProblemsCard status={status} onChanged={load} />

      {showTriggerHelp && (
        <Modal
          title="Set up the every-minute trigger"
          wide
          onClose={() => {
            setShowTriggerHelp(false);
            setTriggerKey(null);
          }}
        >
          <TriggerHelp triggerKey={triggerKey} />
        </Modal>
      )}
    </div>
  );
}

function Card({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white">
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        <div className="flex gap-2">{actions}</div>
      </div>
      <div className="space-y-4 p-5">{children}</div>
    </section>
  );
}

function AccountCard({ cfg, onSaved }: { cfg: ConfigResponse; onSaved: () => Promise<void> }) {
  const [email, setEmail] = useState(cfg.account?.email ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api('/icx/account', { method: 'PUT', json: { email, password } });
      setPassword('');
      setMsg({ tone: 'success', text: 'Saved. Use Test connection to check it.' });
      await onSaved();
    } catch (err) {
      setMsg({ tone: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Genie account">
      <div className="flex gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p>
          Use an account that is <b>only</b> for the QA system. Signing in with the same account anywhere else (browser, busy-message or
          auto-close scripts) cancels the other session. Viewing chats in the INR / PKR workspaces is all it needs.
        </p>
      </div>
      <form onSubmit={save} className="space-y-3">
        <Field label="E-mail">
          <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
        </Field>
        <Field label="Password" hint={cfg.account?.hasPassword ? 'A password is stored (encrypted). Enter it again to change the account.' : undefined}>
          <Input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </Field>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <div className="flex gap-2">
          <Button variant="primary" type="submit" loading={busy}>
            Save account
          </Button>
          {cfg.account && (
            <Button
              type="button"
              variant="danger"
              onClick={async () => {
                if (!confirm('Remove the Genie account? Reading stops until a new one is saved.')) return;
                await api('/icx/account', { method: 'DELETE' });
                setEmail('');
                await onSaved();
              }}
            >
              Remove
            </Button>
          )}
        </div>
      </form>
    </Card>
  );
}

function TriggerCard({ cfg, alive, onCreate, onHelp }: { cfg: ConfigResponse; alive: boolean; onCreate: () => void; onHelp: () => void }) {
  return (
    <Card title="Every-minute trigger">
      <p className="text-sm text-slate-600">
        Cloudflare Pages cannot run on a schedule, so a small free Worker calls the QA system once a minute: it reads a few finished ICX chats,
        then checks a few chats against the approved SOP rules (2,880 requests a day; the free plan allows 100,000).
      </p>
      <div className="flex items-center gap-2 text-sm">
        {cfg.triggerConfigured ? alive ? <Badge tone="green">running</Badge> : <Badge tone="amber">waiting for first call</Badge> : <Badge>not set up</Badge>}
        <span className="text-slate-500">Last call: {formatDateTime(cfg.lastTriggerAt)}</span>
      </div>
      <div className="flex gap-2">
        <Button variant={cfg.triggerConfigured ? 'secondary' : 'primary'} onClick={() => (!cfg.triggerConfigured || confirm('Create a new key? The old key stops working; update the Worker secret.')) && onCreate()}>
          <KeyRound className="size-4" /> {cfg.triggerConfigured ? 'Replace trigger key' : 'Create trigger key'}
        </Button>
        <Button variant="ghost" onClick={onHelp}>
          Set-up steps
        </Button>
      </div>
    </Card>
  );
}

function CopyBlock({ text, label, mono = true }: { text: string; label: string; mono?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="overflow-hidden rounded-md bg-slate-900">
      <div className="flex items-center justify-between border-b border-slate-700 px-3 py-1.5">
        <span className="text-xs text-slate-400">{label}</span>
        <button
          className="inline-flex items-center gap-1 rounded border border-slate-600 px-2 py-0.5 text-xs text-slate-200 hover:bg-slate-700"
          onClick={async () => {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          aria-label={`Copy ${label}`}
        >
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />} {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className={`max-h-72 overflow-auto p-4 text-xs leading-relaxed text-slate-100 ${mono ? 'font-mono' : ''}`}>{text}</pre>
    </div>
  );
}

function TriggerHelp({ triggerKey }: { triggerKey: string | null }) {
  const target = window.location.origin;
  return (
    <div className="space-y-4 text-sm">
      {triggerKey ? (
        <>
          <Alert tone="info">This key is shown only once. Copy it now; it goes into the Worker in step 4.</Alert>
          <CopyBlock text={triggerKey} label="Trigger key" />
        </>
      ) : (
        <p className="text-slate-500">The trigger key is shown only when it is created. If you lost it, use Replace trigger key.</p>
      )}
      <ol className="list-decimal space-y-2 pl-5 text-slate-700">
        <li>
          Cloudflare dashboard → <b>Workers & Pages</b> → <b>Create</b> → <b>Workers</b> → <b>Start with Hello World</b>. Name it{' '}
          <code className="rounded bg-slate-100 px-1">csteam-qa-trigger</code> and deploy.
        </li>
        <li>
          <b>Edit code</b>: replace everything with the code below, then <b>Deploy</b>.
        </li>
        <li>
          <b>Settings → Variables and Secrets</b>: add Text variable <code className="rounded bg-slate-100 px-1">TARGET_URL</code> ={' '}
          <code className="rounded bg-slate-100 px-1">{target}</code>
        </li>
        <li>
          Same place: add <b>Secret</b> <code className="rounded bg-slate-100 px-1">TRIGGER_KEY</code> = the trigger key.
        </li>
        <li>
          <b>Settings → Triggers → Cron Triggers → Add</b>: <code className="rounded bg-slate-100 px-1">* * * * *</code> (every minute).
        </li>
        <li>Within two minutes this page shows the trigger as running.</li>
      </ol>
      <CopyBlock text={workerCode} label="worker.js" />
    </div>
  );
}

function SettingsCard({ config, onSaved }: { config: ReaderConfig; onSaved: () => Promise<void> }) {
  const [c, setC] = useState(config);
  const [statuses, setStatuses] = useState(config.statuses.join(', '));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  useEffect(() => {
    setC(config);
    setStatuses(config.statuses.join(', '));
  }, [config]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const body = { ...c, statuses: statuses.split(/[,\s]+/).map((s) => s.trim().toUpperCase()).filter(Boolean) };
      await api('/icx/config', { method: 'PUT', json: body });
      setMsg({ tone: 'success', text: 'Saved.' });
      await onSaved();
    } catch (err) {
      setMsg({ tone: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }
  const num = (k: 'backfillHours' | 'overlapHours' | 'sessionsPerRun') => (e: React.ChangeEvent<HTMLInputElement>) => setC({ ...c, [k]: Number(e.target.value) });

  return (
    <Card title="Reading settings">
      <form onSubmit={save} className="space-y-5">
        <label className="flex items-center gap-3 text-sm">
          <input type="checkbox" className="size-4 accent-brand-600" checked={c.enabled} onChange={(e) => setC({ ...c, enabled: e.target.checked })} />
          <span>
            <b>Read ICX chats automatically</b>
            <span className="block text-xs text-slate-500">Off = nothing is read except when you press Sync now.</span>
          </span>
        </label>

        <div>
          <div className="mb-1.5 text-sm font-medium">Workspaces</div>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 font-medium">Read</th>
                <th className="py-1 font-medium">Name</th>
                <th className="py-1 font-medium">ICX workspace ID</th>
              </tr>
            </thead>
            <tbody>
              {c.workspaces.map((w, i) => (
                <tr key={i}>
                  <td className="py-1 pr-3">
                    <input
                      type="checkbox"
                      className="size-4 accent-brand-600"
                      aria-label={`Read ${w.key}`}
                      checked={w.enabled}
                      onChange={(e) => setC({ ...c, workspaces: c.workspaces.map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x)) })}
                    />
                  </td>
                  <td className="py-1 pr-3 font-medium">{w.key}</td>
                  <td className="py-1 font-mono text-xs text-slate-500">{w.id}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="grid gap-4 md:grid-cols-4">
          <Field label="Chat status to read" hint="ICX status value(s) of finished chats. The connection test lists the values ICX uses.">
            <Input value={statuses} onChange={(e) => setStatuses(e.target.value)} />
          </Field>
          <Field label="First read: hours back" hint="How far back the very first scan goes.">
            <Input type="number" min={1} max={720} value={c.backfillHours} onChange={num('backfillHours')} />
          </Field>
          <Field label="Re-check window (hours)" hint="Catches chats that close some hours after their last message.">
            <Input type="number" min={1} max={72} value={c.overlapHours} onChange={num('overlapHours')} />
          </Field>
          <Field label="Chats per run" hint="Per minute. 4 = up to ~5,700 chats a day.">
            <Input type="number" min={1} max={10} value={c.sessionsPerRun} onChange={num('sessionsPerRun')} />
          </Field>
        </div>
        <Field
          label="Chat link in ICX Genie (for “View chat”)"
          hint="Empty: the standard ICX Genie help-desk link is used. Only change it if ICX Genie changes its addresses: {chatId}, {workspaceId}, {agentId} and {teamId} are filled in, written with curly brackets { }."
        >
          <Input value={c.chatLinkPattern ?? ''} onChange={(e) => setC({ ...c, chatLinkPattern: e.target.value })} placeholder="https://cs002.icxglobal.ai/workspaces/{workspaceId}/help-desk?t=live-chat&member_id={agentId}&session_id={chatId}" />
        </Field>
        <label className="flex items-center gap-3 text-sm">
          <input type="checkbox" className="size-4 accent-brand-600" checked={!!c.readBotOnly} onChange={(e) => setC({ ...c, readBotOnly: e.target.checked })} />
          <span>
            <b>Read bot-only chats</b>
            <span className="block text-xs text-slate-500">
              Chats that never reached an agent (only bot / workflow menus). On = stored under "Workflow bot (no agent)": you can read them in Monitoring, but they are not scored and not counted in agent reports. Off = passed over.
            </span>
          </span>
        </label>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Button variant="primary" type="submit" loading={busy}>
          Save settings
        </Button>
      </form>
    </Card>
  );
}

function ProblemsCard({ status, onChanged }: { status: StatusResponse; onChanged: () => Promise<void> }) {
  return (
    <Card
      title="Problems"
      actions={
        <>
          <Button
            variant="ghost"
            disabled={status.queue.failed === 0}
            onClick={async () => {
              await api('/icx/queue/retry-failed', { method: 'POST' });
              await onChanged();
            }}
          >
            <RotateCcw className="size-4" /> Retry failed ({status.queue.failed})
          </Button>
          <Button
            variant="ghost"
            onClick={async () => {
              if (!confirm('Scan the ICX chat list again from the newest chats? Chats already stored are not stored twice.')) return;
              await api('/icx/rescan', { method: 'POST' });
              await onChanged();
            }}
          >
            <RefreshCw className="size-4" /> Rescan
          </Button>
        </>
      }
    >
      {status.errors.length === 0 ? (
        <p className="text-sm text-slate-500">No problems in the last 30 days.</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500">
            <tr>
              <th className="py-1.5 pr-3 font-medium">Time</th>
              <th className="py-1.5 pr-3 font-medium">Type</th>
              <th className="py-1.5 pr-3 font-medium">Workspace</th>
              <th className="py-1.5 pr-3 font-medium">ICX chat</th>
              <th className="py-1.5 font-medium">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {status.errors.map((e) => (
              <tr key={e.id}>
                <td className="whitespace-nowrap py-1.5 pr-3 text-slate-500">{formatDateTime(e.at)}</td>
                <td className="py-1.5 pr-3">
                  <Badge tone={e.kind === 'conflict' ? 'amber' : 'red'}>{e.kind}</Badge>
                </td>
                <td className="py-1.5 pr-3">{e.workspace ?? '—'}</td>
                <td className="py-1.5 pr-3 font-mono text-xs">{e.sessionId ?? '—'}</td>
                <td className="py-1.5 text-slate-700">{e.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function RunSummary({ r, onClose }: { r: RunResult; onClose: () => void }) {
  if (!r.ran) return <Alert tone="info">{REASONS[r.reason ?? ''] ?? r.reason}</Alert>;
  return (
    <div role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
      <div className="flex justify-between">
        <b>Sync finished{r.workspace ? ` (${r.workspace})` : ''}</b>
        <button className="text-xs text-slate-500 hover:underline" onClick={onClose}>
          Close
        </button>
      </div>
      <p className="mt-1 text-slate-600">
        Listed {r.listed} · newly queued {r.queued} · stored {r.stored} · already stored {r.duplicates}
        {r.conflicts ? ` · conflicts ${r.conflicts}` : ''}
        {r.failed ? ` · failed ${r.failed}` : ''} · ICX requests {r.icxRequests}
        {r.skipped ? ` · ${r.skipped} bot-only chat(s) passed over` : ''}
        {r.unresolvedSenders ? ` · ${r.unresolvedSenders} message(s) with an unrecognised sender` : ''}
      </p>
      {r.errors.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-red-700">
          {r.errors.map((e, i) => (
            <li key={i}>{e}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ProbeView({ probe, statuses, onClose }: { probe: ProbeResult; statuses: string[]; onClose: () => void }) {
  return (
    <Card
      title="Connection test result"
      actions={
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      }
    >
      {probe.login.ok ? <Alert tone="success">Signed in to ICX Genie.</Alert> : <Alert>Sign-in failed: {probe.login.error}</Alert>}
      {probe.workspaces.map((w) => {
        const seen = Object.keys(w.statusCounts);
        const missing = statuses.filter((s) => !seen.includes(s));
        return (
          <div key={w.key} className="space-y-3 rounded-md border border-slate-200 p-4">
            <div className="flex items-center gap-2">
              <b>{w.key}</b>
              {w.ok ? <Badge tone="green">readable</Badge> : <Badge tone="red">error</Badge>}
            </div>
            {w.error && <Alert>{w.error}</Alert>}
            {w.ok && (
              <>
                <p className="text-slate-700">
                  Status values in the 20 newest chats:{' '}
                  {seen.length ? seen.map((s) => `${s} (${w.statusCounts[s]})`).join(', ') : 'none (no chats)'}.{' '}
                  Chats matching "{statuses.join(', ')}": {w.matching}.
                </p>
                {w.matching === 0 && missing.length > 0 && seen.length > 0 && (
                  <Alert tone="info">
                    No chat with status {missing.join(', ')} found among the newest chats. If finished chats use another value in ICX (one of {seen.join(', ')}), change
                    "Chat status to read" below.
                  </Alert>
                )}
                {w.sample && (
                  <div className="space-y-2">
                    <p className="text-slate-700">
                      Sample chat <span className="font-mono text-xs">{w.sample.sessionId}</span> · {channelLabel(w.sample.channel) || 'unknown channel'} · brand{' '}
                      {w.sample.brand || '—'} · agent <b>{w.sample.agent}</b> · {w.sample.messageCount} messages ({w.sample.historyPages} page(s))
                      {w.sample.filteredOut ? ` · ${w.sample.filteredOut} message(s) of other chats left out` : ''}
                    </p>
                    {w.sample.botOnly && (
                      <p className="text-amber-800">
                        This chat never reached an agent (bot / workflow only). It is stored under "Workflow bot (no agent)", shown in Monitoring, but not scored and not
                        counted in agent reports. Untick "Read bot-only chats" below to pass such chats over.
                      </p>
                    )}
                    <p className="text-slate-700">
                      Senders: {Object.entries(w.sample.senders).map(([k, v]) => `${k} ${v}`).join(' · ')}
                      {w.sample.unresolvedSenders > 0 && <span className="text-amber-800"> · {w.sample.unresolvedSenders} not recognised (shown as "Unknown sender")</span>}
                    </p>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead className="text-left text-slate-500">
                          <tr>
                            <th className="py-1 pr-3 font-medium">Time</th>
                            <th className="py-1 pr-3 font-medium">Sender</th>
                            <th className="py-1 pr-3 font-medium">Rule</th>
                            <th className="py-1 font-medium">Message</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {w.sample.preview.map((p, i) => (
                            <tr key={i}>
                              <td className="whitespace-nowrap py-1 pr-3 text-slate-500">{formatDateTime(p.time)}</td>
                              <td className="whitespace-nowrap py-1 pr-3">
                                {p.sender} · {p.name}
                              </td>
                              <td className="py-1 pr-3 font-mono text-slate-500">{p.rule}</td>
                              <td className="py-1 text-slate-700">{p.text}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <details className="text-xs text-slate-500">
                      <summary className="cursor-pointer">Field names and values returned by ICX (for troubleshooting)</summary>
                      <p className="mt-1">
                        <b>Chat:</b> {w.sessionFields.join(', ')}
                      </p>
                      <p className="mt-1">
                        <b>Message:</b> {w.sample.messageFields.join(', ')} · messages carry a chat ID: {w.sample.messagesCarrySessionId ? 'yes' : 'no'}
                      </p>
                      {w.sessionSummary && (
                        <>
                          <p className="mt-2 font-semibold text-slate-700">Chat field values (no message text)</p>
                          <p className="font-mono text-[11px] leading-relaxed text-slate-600">{fmtFields(w.sessionSummary)}</p>
                        </>
                      )}
                      {w.detailSummary && (
                        <>
                          <p className="mt-2 font-semibold text-slate-700">Chat detail field values</p>
                          <p className="font-mono text-[11px] leading-relaxed text-slate-600">{fmtFields(w.detailSummary)}</p>
                        </>
                      )}
                      <p className="mt-2 font-semibold text-slate-700">Message field values, newest messages (no message text)</p>
                      <ol className="space-y-1">
                        {w.sample.preview.map((p, i) => (
                          <li key={i} className="font-mono text-[11px] leading-relaxed text-slate-600">
                            <b className="text-slate-800">{p.sender}</b> · {fmtFields(p.fields)}
                          </li>
                        ))}
                      </ol>
                    </details>
                  </div>
                )}
              </>
            )}
          </div>
        );
      })}
      <p className="text-xs text-slate-500">ICX requests used by this test: {probe.icxRequests}. Nothing was stored.</p>
    </Card>
  );
}
