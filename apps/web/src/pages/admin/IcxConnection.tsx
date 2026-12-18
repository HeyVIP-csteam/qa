import { confirmDialog } from '../../components/Feedback';
import { businessDay } from '@icx/shared';
import { AlertTriangle, Check, CheckCircle2, Circle, Copy, KeyRound, Pencil, PlayCircle, Plus, RefreshCw, RotateCcw, Stethoscope, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import workerCode from '../../../../cron/worker.js?raw';
import { Alert, Badge, Button, Field, Input, Modal, PageHeader, formatDateTime } from '../../components/ui';
import { cn } from '../../lib/cn';
import { startReadingAll } from '../../components/ReadingPopup';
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
    playerFields?: Record<string, string>;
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
  rate_paused: 'Paused: ICX asked us to slow down (too many requests). Reading resumes by itself in a few minutes.',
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
  useEffect(() => {
    const done = () => {
      setSyncing(false);
      void load();
    };
    window.addEventListener('icx-read-done', done);
    return () => window.removeEventListener('icx-read-done', done);
  }, [load]);

  if (!cfg || !status) return <div className="p-8 text-sm text-slate-500">{error ?? 'Loading…'}</div>;

  const today = status.days.find((d) => d.date === businessDay());
  const alive = triggerAlive(cfg.lastTriggerAt);
  const steps: { done: boolean; label: string; hint: string }[] = [
    { done: !!cfg.account, label: 'Genie account', hint: 'A dedicated ICX Genie account for the QA system.' },
    { done: !!cfg.lastTestOkAt, label: 'Connection test', hint: cfg.lastTestOkAt ? `Passed ${formatDateTime(cfg.lastTestOkAt)}.` : 'Sign in and read one finished chat.' },
    { done: cfg.triggerConfigured && alive, label: 'Every-minute trigger', hint: cfg.triggerConfigured ? (alive ? 'Running.' : 'Key created; waiting for the first call from the trigger Worker.') : 'Create the key and the small trigger Worker.' },
    { done: cfg.config.enabled, label: 'Reading switched on', hint: 'Turn on under Reading settings.' },
  ];

  // Sync now: the reading pop-up reads run after run until nothing is waiting.
  function runNow() {
    setSyncing(true);
    startReadingAll();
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
    <div className="space-y-6 p-4 sm:p-6 xl:p-8">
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
        <h2 className="text-base font-semibold text-slate-900">{title}</h2>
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
                if (!(await confirmDialog({ title: 'Remove the Genie account?', message: 'Reading stops until a new one is saved.', confirmLabel: 'Remove', danger: true }))) return;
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
        <Button variant={cfg.triggerConfigured ? 'secondary' : 'primary'} onClick={async () => (!cfg.triggerConfigured || (await confirmDialog({ title: 'Create a new key?', message: 'The old key stops working; update the Worker secret.', confirmLabel: 'Create key' }))) && onCreate()}>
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
      window.dispatchEvent(new Event('icx-config-changed')); // the top bar shows Auto reading on / off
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

        <WorkspacesEditor workspaces={c.workspaces} onChange={(workspaces) => setC({ ...c, workspaces })} />

        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Chat status to read" hint="ICX status value(s) of finished chats. The connection test lists the values ICX uses.">
            <Input value={statuses} onChange={(e) => setStatuses(e.target.value)} />
          </Field>
          <Field label="Read chats from the last (hours)" hint="Every run looks back this far, so chats that close late are not missed. Raise it to read older chats.">
            <Input
              type="number"
              min={1}
              max={72}
              value={c.overlapHours}
              onChange={(e) => {
                const h = Math.max(1, Math.min(72, Number(e.target.value) || 1));
                setC({ ...c, overlapHours: h, backfillHours: h });
              }}
            />
          </Field>
          <Field label="Chats per run" hint="Per minute when reading automatically. 4 = up to ~5,700 chats a day. Sync now reads 8 per run.">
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
        <BotChatsCleanup />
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
              if (!(await confirmDialog({ title: 'Scan the ICX chat list again?', message: 'From the newest chats. Chats already stored are not stored twice.', confirmLabel: 'Scan again' }))) return;
              await api('/icx/rescan', { method: 'POST' });
              await onChanged();
            }}
          >
            <RefreshCw className="size-4" /> Rescan
          </Button>
        </>
      }
    >
      <ProblemList errors={status.errors} />
    </Card>
  );
}

/** One row per chat and problem: the same chat is often reported again each day. */
type ProblemRow = { key: string; kind: string; workspace: string | null; sessionId: string | null; reason: string; last: string; first: string; times: number };

function groupProblems(errors: StatusResponse['errors']): ProblemRow[] {
  const map = new Map<string, ProblemRow>();
  for (const e of errors) {
    const key = `${e.kind}|${e.sessionId ?? ''}|${e.reason}`;
    const r = map.get(key);
    if (!r) map.set(key, { key, kind: e.kind, workspace: e.workspace, sessionId: e.sessionId, reason: e.reason, last: e.at, first: e.at, times: 1 });
    else {
      r.times++;
      if (e.at > r.last) r.last = e.at;
      if (e.at < r.first) r.first = e.at;
    }
  }
  // Real failures first, then the newest.
  return [...map.values()].sort((x, y) => Number(x.kind === 'conflict') - Number(y.kind === 'conflict') || (x.last < y.last ? 1 : -1));
}

const PROBLEM_PAGE = 8;

function ProblemList({ errors }: { errors: StatusResponse['errors'] }) {
  const [filter, setFilter] = useState<'all' | 'failed' | 'conflict'>('all');
  const [showAll, setShowAll] = useState(false);
  if (errors.length === 0)
    return (
      <div className="flex items-center gap-2 text-sm text-slate-600">
        <CheckCircle2 className="size-4 text-emerald-600" /> No problems in the last 30 days.
      </div>
    );
  const rows = groupProblems(errors);
  const conflicts = rows.filter((r) => r.kind === 'conflict').length;
  const failed = rows.length - conflicts;
  const shown = rows.filter((r) => filter === 'all' || (filter === 'conflict' ? r.kind === 'conflict' : r.kind !== 'conflict'));
  const visible = showAll ? shown : shown.slice(0, PROBLEM_PAGE);
  const tabs = [
    { key: 'all' as const, label: `All (${rows.length})` },
    { key: 'failed' as const, label: `Errors (${failed})` },
    { key: 'conflict' as const, label: `Kept original (${conflicts})` },
  ];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-slate-200 p-0.5" role="tablist" aria-label="Problem type">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={filter === t.key}
              onClick={() => {
                setFilter(t.key);
                setShowAll(false);
              }}
              className={cn('rounded-md px-3 py-1.5 text-sm font-medium transition-colors', filter === t.key ? 'bg-brand-50 text-brand-700' : 'text-slate-600 hover:text-slate-900')}
            >
              {t.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-slate-500">Last 30 days · the same chat is shown once, with how many times it happened.</p>
      </div>
      {conflicts > 0 && filter !== 'failed' && (
        <p className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs leading-relaxed text-slate-600">
          <b className="font-semibold text-slate-800">Kept original</b> is not an error: ICX changed a chat that someone had already reviewed, so the reviewed version was kept. Nothing needs to be done.
        </p>
      )}
      {shown.length === 0 ? (
        <p className="py-4 text-center text-sm text-slate-500">Nothing of this type.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th className="px-4 py-2.5">Last seen</th>
                <th className="px-4 py-2.5">Type</th>
                <th className="px-4 py-2.5">Workspace</th>
                <th className="px-4 py-2.5">ICX chat</th>
                <th className="px-4 py-2.5 text-right">Times</th>
                <th className="px-4 py-2.5">Details</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <tr key={r.key}>
                  <td className="whitespace-nowrap px-4 py-3 text-slate-600">{formatDateTime(r.last)}</td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <Badge tone={r.kind === 'conflict' ? 'slate' : 'red'}>{r.kind === 'conflict' ? 'Kept original' : r.kind.charAt(0).toUpperCase() + r.kind.slice(1)}</Badge>
                  </td>
                  <td className="px-4 py-3">{r.workspace ?? '—'}</td>
                  <td className="whitespace-nowrap px-4 py-3">{r.sessionId ? <ChatId id={r.sessionId} /> : '—'}</td>
                  <td className="px-4 py-3 text-right tabular-nums" title={r.times > 1 ? `First ${formatDateTime(r.first)}` : undefined}>
                    {r.times}
                  </td>
                  <td className="min-w-64 px-4 py-3 text-slate-700">{r.kind === 'conflict' ? 'ICX has a newer version; the reviewed one is kept.' : r.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {shown.length > PROBLEM_PAGE && (
        <div className="flex justify-center">
          <Button variant="ghost" onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Show fewer' : `Show all ${shown.length}`}
          </Button>
        </div>
      )}
    </div>
  );
}

/** A long chat id: the first part, with the full id on hover and a copy button. */
function ChatId({ id }: { id: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      title={`${id} (copy)`}
      onClick={() => {
        void navigator.clipboard.writeText(id);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
      className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2 py-0.5 font-mono text-xs text-slate-700 hover:bg-slate-50"
    >
      {id.slice(0, 8)}…{done ? <Check className="size-3 text-emerald-600" /> : <Copy className="size-3 text-slate-400" />}
    </button>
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
                      {w.playerFields && (
                        <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-2">
                          <p className="font-semibold text-slate-700">Player fields (find the DI User ID here)</p>
                          {Object.keys(w.playerFields).length ? (
                            <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-slate-700">
                              {Object.entries(w.playerFields).map(([k, v]) => (
                                <li key={k}>
                                  {k}: <b>{v}</b>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="text-[11px] text-slate-600">ICX sent no player fields with this chat.</p>
                          )}
                        </div>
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

type Ws = { key: string; id: string; enabled: boolean };
const WS_KEY = /^[A-Z0-9_-]{1,16}$/;
const WS_ID = /^[0-9a-fA-F-]{8,64}$/;

/**
 * Workspaces to read: a bordered table where each row can be edited, switched on or off, or
 * deleted, and new workspaces added. Changes are kept with "Save settings".
 */
function WorkspacesEditor({ workspaces, onChange }: { workspaces: Ws[]; onChange: (w: Ws[]) => void }) {
  const [editing, setEditing] = useState<number | null>(null);
  const [form, setForm] = useState<Ws>({ key: '', id: '', enabled: true });
  const [err, setErr] = useState<string | null>(null);

  function start(i: number) {
    setEditing(i);
    setForm(i < workspaces.length ? workspaces[i]! : { key: '', id: '', enabled: true });
    setErr(null);
  }
  function cancel() {
    setEditing(null);
    setErr(null);
  }
  function commit() {
    const key = form.key.trim().toUpperCase();
    const id = form.id.trim();
    if (!WS_KEY.test(key)) return setErr('Name: up to 16 letters, digits, - or _ (for example INR).');
    if (!WS_ID.test(id)) return setErr('ICX workspace ID: copy it from the ICX address bar (…/workspaces/<ID>/…).');
    if (workspaces.some((w, j) => j !== editing && w.key === key)) return setErr(`A workspace named ${key} is already in the list.`);
    if (workspaces.some((w, j) => j !== editing && w.id.toLowerCase() === id.toLowerCase())) return setErr('This workspace ID is already in the list.');
    const next = { key, id, enabled: form.enabled };
    onChange(editing! < workspaces.length ? workspaces.map((w, j) => (j === editing ? next : w)) : [...workspaces, next]);
    cancel();
  }
  async function remove(i: number) {
    if (workspaces.length <= 1) return setErr('Keep at least one workspace.');
    if (!(await confirmDialog({ title: `Remove the workspace ${workspaces[i]!.key}?`, message: 'Chats already read stay. Press Save settings to keep the change.', confirmLabel: 'Remove', danger: true }))) return;
    onChange(workspaces.filter((_, j) => j !== i));
    cancel();
  }

  const rows = editing !== null && editing >= workspaces.length ? [...workspaces, form] : workspaces;
  const cell = 'border-b border-slate-200 px-4 py-2.5 align-middle';
  return (
    <div>
      <div className="mb-2 flex items-end justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-slate-900">Workspaces</div>
          <div className="text-xs text-slate-500">The ICX workspaces (currencies) whose chats are read. Changes are kept when you press Save settings.</div>
        </div>
        <Button type="button" onClick={() => start(workspaces.length)} disabled={editing !== null || workspaces.length >= 10}>
          <Plus className="size-4" /> Add workspace
        </Button>
      </div>
      <div className="overflow-hidden rounded-xl border border-slate-200">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-600">
            <tr>
              <th className="w-24 border-b border-slate-200 px-4 py-2.5 font-semibold">Read</th>
              <th className="w-48 border-b border-slate-200 px-4 py-2.5 font-semibold">Name</th>
              <th className="border-b border-slate-200 px-4 py-2.5 font-semibold">ICX workspace ID</th>
              <th className="w-32 border-b border-slate-200 px-4 py-2.5 text-right font-semibold">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((w, i) =>
              editing === i ? (
                <tr key={i} className="bg-brand-50/40">
                  <td className={cell}>
                    <Toggle checked={form.enabled} onChange={(v) => setForm({ ...form, enabled: v })} label="Read this workspace" />
                  </td>
                  <td className={cell}>
                    <Input autoFocus value={form.key} placeholder="INR" onChange={(e) => setForm({ ...form, key: e.target.value.toUpperCase() })} aria-label="Workspace name" />
                  </td>
                  <td className={cell}>
                    <Input className="font-mono text-xs" value={form.id} placeholder="d27fa953-9e8e-4957-a6be-930405ab80cf" onChange={(e) => setForm({ ...form, id: e.target.value })} aria-label="ICX workspace ID" />
                  </td>
                  <td className={cn(cell, 'text-right whitespace-nowrap')}>
                    <button type="button" onClick={commit} className="mr-1 inline-flex size-8 items-center justify-center rounded-lg bg-brand-600 text-white hover:bg-brand-700" aria-label="Done" title="Done">
                      <Check className="size-4" />
                    </button>
                    <button type="button" onClick={cancel} className="inline-flex size-8 items-center justify-center rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-100" aria-label="Cancel" title="Cancel">
                      <X className="size-4" />
                    </button>
                  </td>
                </tr>
              ) : (
                <tr key={i} className="hover:bg-slate-50">
                  <td className={cell}>
                    <Toggle
                      checked={w.enabled}
                      onChange={(v) => onChange(workspaces.map((x, j) => (j === i ? { ...x, enabled: v } : x)))}
                      label={`Read ${w.key}`}
                      disabled={editing !== null}
                    />
                  </td>
                  <td className={cell}>
                    <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-sm font-semibold text-slate-800">{w.key}</span>
                    {!w.enabled && <span className="ml-2 text-xs text-slate-400">not read</span>}
                  </td>
                  <td className={cn(cell, 'font-mono text-xs text-slate-600')}>{w.id}</td>
                  <td className={cn(cell, 'text-right whitespace-nowrap')}>
                    <button type="button" disabled={editing !== null} onClick={() => start(i)} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40" aria-label={`Edit ${w.key}`} title="Edit">
                      <Pencil className="size-4" />
                    </button>
                    <button type="button" disabled={editing !== null} onClick={() => void remove(i)} className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-40" aria-label={`Delete ${w.key}`} title="Delete">
                      <Trash2 className="size-4" />
                    </button>
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
      {err && <p className="mt-2 text-sm text-red-600">{err}</p>}
    </div>
  );
}

function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn('relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50', checked ? 'bg-brand-600' : 'bg-slate-300')}
    >
      <span className={cn('inline-block size-4 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-4.5' : 'translate-x-0.5')} />
    </button>
  );
}

/** Stored bot-only chats and a one-click, background delete of all of them. */
function BotChatsCleanup() {
  const [info, setInfo] = useState<{ count: number; deleting: boolean; deleted: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<{ count: number; deleting: boolean; deleted: number }>('/icx/bot-chats').then(setInfo, (e) => setErr(errorMessage(e))), []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!info?.deleting) return;
    const t = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(t);
  }, [info?.deleting, load]);
  if (!info) return err ? <Alert>{err}</Alert> : null;
  return (
    <div className="ml-7 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
      <p className="text-slate-700">
        Bot-only chats stored now: <b>{info.count.toLocaleString()}</b>
        {info.deleting && <span className="text-amber-700"> · deleting in the background ({info.deleted.toLocaleString()} deleted so far)</span>}
      </p>
      <p className="mt-1 text-xs text-slate-500">
        Deleting frees database space. Chats with agents and chats a person reviewed are never touched. It runs in the background, a little each minute, while the daily
        free allowance has room. Untick "Read bot-only chats" and save first, or new ones keep coming in.
      </p>
      {err && <Alert>{err}</Alert>}
      <Button
        className="mt-2"
        variant="danger"
        type="button"
        loading={busy}
        disabled={info.deleting || info.count === 0}
        onClick={async () => {
          if (
            !(await confirmDialog({
              title: `Delete ${info.count.toLocaleString()} bot-only chats?`,
              message: 'This cannot be undone. Only chats that never reached an agent are deleted; they stay in ICX Genie and can be read again by turning "Read bot-only chats" on.',
              danger: true,
            }))
          )
            return;
          setBusy(true);
          setErr(null);
          try {
            await api('/icx/bot-chats/delete', { method: 'POST' });
            await load();
          } catch (e) {
            setErr(errorMessage(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {info.deleting ? 'Deleting…' : 'Delete all bot-only chats'}
      </Button>
    </div>
  );
}
