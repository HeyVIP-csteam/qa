import { Bell, Check, Copy, FileKey2, MessageSquareText, Pencil, Plus, RefreshCw, Send, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Alert, Badge, Button, Field, Input, Modal, PageHeader } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';

/**
 * Notifications: where a confirmed mistake is posted. Telegram (one group per currency and agent type, a topic
 * per brand) and, for Internal agents, the Google Sheet. Rejecting it later marks the message WITHDRAWN
 * and removes the Sheet row; a new severity or screenshot link edits both.
 */

interface Target {
  id: string;
  workspace: string;
  teamType: 'internal' | 'outsource';
  tgChatId: string | null;
  sheetId: string | null;
  sheetEnabled: boolean;
  tags: string | null;
  /** The group's own message; null = the default message. */
  template: string | null;
  /** Google Sheet of each year. */
  sheets: { year: number; sheetId: string }[];
  topics: { brand: string; threadId: string }[];
}
type TgSettings = Record<string, string>;
interface TgAction {
  action: string;
  byName: string | null;
  byUsername: string | null;
  reason: string | null;
  at: string;
}
interface Data {
  enabled: boolean;
  tg: { settings: TgSettings; defaults: TgSettings; connected: boolean };
  telegram: { set: boolean; bot: string | null };
  google: { set: boolean; email: string | null };
  template: string;
  defaultTemplate: string;
  placeholders: { key: string; text: string }[];
  targets: Target[];
  brands: Record<string, string[]>;
  subjects: string[];
  rules: {
    code: string;
    title: string;
    subject: string | null;
    suggested: string;
  }[];
  recent: {
    findingId: string;
    chatId: string;
    seq: number;
    state: string;
    note: string | null;
    updatedAt: string;
    agent: string;
    brand: string | null;
    date: string;
    ruleTitle: string;
    telegram: boolean;
    sheet: boolean;
    targetId: string | null;
    tgState: 'waiting' | 'confirmed' | 'withdrawn' | null;
    tgBy: string | null;
    tgUsername: string | null;
    tgAt: number | null;
    tgReason: string | null;
    actions: TgAction[];
  }[];
}

const typeLabel = (t: Target['teamType']) => (t === 'internal' ? 'Internal' : 'Outsource');
const card = 'rounded-xl border border-slate-200 bg-white p-5 space-y-4';

type SectionKey = 'switch' | 'telegram' | 'google' | 'INR:internal' | 'INR:outsource' | 'PKR:internal' | 'PKR:outsource' | 'message' | 'buttons' | 'subjects' | 'log';

export function Notifications() {
  const [d, setD] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const sel = (params.get('s') as SectionKey | null) ?? 'switch';
  const load = useCallback(async () => {
    try {
      setD(await api<Data>('/notify'));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  if (!d) return <div className="p-8">{error ? <Alert>{error}</Alert> : <p className="text-sm text-slate-500">Loading…</p>}</div>;

  const setEnabled = async (enabled: boolean) => {
    await api('/notify/enabled', { method: 'PUT', json: { enabled } });
    await load();
  };
  const target = (id: string) => d.targets.find((t) => t.id === id);
  const targetStatus = (t: Target | undefined) => {
    if (!t) return { text: '—', ok: false };
    const tg = !!t.tgChatId;
    const sheetOn = t.sheetEnabled && t.sheets.length > 0;
    // A team type without a Telegram group is fine when its mistakes go to the Sheet.
    if (!tg && sheetOn) return { text: 'Sheet only (no Telegram group)', ok: true };
    const sheet = !t.sheetEnabled || t.sheets.length > 0;
    return {
      text: [tg ? 'Group set' : 'No group', t.sheetEnabled ? (t.sheets.length ? `Sheet ${t.sheets.map((x) => x.year).join(', ')}` : 'No Sheet') : 'Sheet off'].filter(Boolean).join(' · '),
      ok: tg && sheet,
    };
  };
  const setRules = d.rules.filter((r) => r.subject).length;
  const failed = d.recent.filter((r) => r.state === 'failed').length;
  const items: { key: SectionKey; title: string; text: string; ok?: boolean; group?: string }[] = [
    { key: 'switch', title: 'On / off', text: d.enabled ? 'On: sending' : 'Off: nothing is sent', ok: d.enabled },
    { key: 'telegram', title: 'Telegram bot', text: d.telegram.set ? `@${d.telegram.bot}` : 'Not set', ok: d.telegram.set, group: 'Accounts' },
    { key: 'google', title: 'Google Sheet access', text: d.google.set ? 'Key saved' : 'Not set', ok: d.google.set },
    ...(['INR:internal', 'INR:outsource', 'PKR:internal', 'PKR:outsource'] as const).map((id, i) => {
      const t = target(id);
      const st = targetStatus(t);
      return { key: id, title: t ? `${t.workspace} · ${typeLabel(t.teamType)}` : id, text: st.text, ok: st.ok, group: i === 0 ? 'Destinations' : undefined };
    }),
    { key: 'message', title: 'Telegram message', text: `${d.targets.filter((t) => t.template).length} of ${d.targets.length} groups have their own`, ok: true, group: 'Content' },
    {
      key: 'buttons',
      title: 'Telegram buttons',
      text: !d.tg.connected ? 'Not connected' : d.tg.settings.tg_buttons === '1' ? 'Confirm / Withdraw on' : 'Buttons off',
      ok: d.tg.connected || d.tg.settings.tg_buttons !== '1',
    },
    { key: 'subjects', title: 'Sheet subject of each rule', text: `${setRules} of ${d.rules.length} set; others suggested`, ok: true },
    { key: 'log', title: 'Latest notifications', text: failed ? `${failed} failed` : `${d.recent.length} recent`, ok: !failed, group: 'Activity' },
  ];
  const current = items.find((x) => x.key === sel) ?? items[0]!;
  const go = (key: SectionKey) => setParams({ s: key }, { replace: true });

  return (
    <div className="flex h-full min-h-0">
      <nav className="w-64 shrink-0 space-y-1.5 overflow-y-auto border-r border-slate-200 bg-white p-3" aria-label="Notification settings">
        <div className="px-2 pb-1 text-xs font-semibold text-slate-500">Notifications</div>
        {items.map((it) => (
          <div key={it.key}>
            {it.group && <div className="px-2 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{it.group}</div>}
            <button
              type="button"
              onClick={() => go(it.key)}
              aria-current={it.key === current.key ? 'page' : undefined}
              className={cn(
                'block w-full rounded-lg border px-3 py-2 text-left transition-colors',
                it.key === current.key
                  ? 'border-brand-500 bg-brand-50 text-brand-700'
                  : 'border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50',
              )}
            >
              <div className="flex items-center justify-between gap-2 text-sm font-medium">
                {it.title}
                <span className={cn('size-2 shrink-0 rounded-full', it.ok ? 'bg-emerald-500' : 'bg-amber-400')} aria-hidden />
              </div>
              <div className="text-xs text-slate-500">{it.text}</div>
            </button>
          </div>
        ))}
      </nav>

      <div className="min-w-0 flex-1 overflow-y-auto p-8">
        <div className="max-w-3xl space-y-5">
          <PageHeader title={current.title} description={DESCRIPTIONS[current.key]} />
          {error && <Alert>{error}</Alert>}
          {current.key === 'switch' && (
            <section className={cn(card, 'space-y-4')}>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <Bell className="size-4" /> Send notifications
                  </div>
                  <p className="text-xs text-slate-500">
                    {d.enabled
                      ? 'On: every Confirm, Reject and severity change is sent.'
                      : 'Off: nothing is sent. Set the items on the left, send a test, then switch on.'}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={d.enabled}
                  aria-label="Send notifications"
                  onClick={() => void setEnabled(!d.enabled).catch((e) => setError(errorMessage(e)))}
                  className={cn('relative h-7 w-12 shrink-0 rounded-full transition-colors', d.enabled ? 'bg-emerald-500' : 'bg-slate-300')}
                >
                  <span className={cn('absolute top-0.5 size-6 rounded-full bg-white shadow transition-all', d.enabled ? 'left-[22px]' : 'left-0.5')} />
                </button>
              </div>
              <ol className="space-y-1.5 text-sm">
                {items.slice(1, 7).map((it, i) => (
                  <li key={it.key} className="flex items-center gap-2">
                    <span
                      className={cn(
                        'flex size-5 items-center justify-center rounded-full text-[11px] font-semibold',
                        it.ok ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700',
                      )}
                    >
                      {it.ok ? <Check className="size-3" /> : i + 1}
                    </span>
                    <button type="button" className="text-brand-700 hover:underline" onClick={() => go(it.key)}>
                      {it.title}
                    </button>
                    <span className="text-xs text-slate-500">{it.text}</span>
                  </li>
                ))}
              </ol>
              <p className="text-xs text-slate-500">
                Each agent&apos;s Internal / Outsource type and real name are set (Edit) in{' '}
                <Link className="text-brand-700 hover:underline" to="/agents">
                  Agents &amp; Teams
                </Link>
                .
              </p>
            </section>
          )}
          {current.key === 'telegram' && <TelegramCard d={d} onChanged={load} />}
          {current.key === 'google' && <GoogleCard d={d} onChanged={load} />}
          {target(current.key) && (
            <TargetCard
              key={current.key}
              t={target(current.key)!}
              brands={d.brands[target(current.key)!.workspace] ?? []}
              googleEmail={d.google.email}
              onChanged={load}
            />
          )}
          {current.key === 'message' && <TemplateCard d={d} onChanged={load} />}
          {current.key === 'buttons' && <ButtonsCard d={d} onChanged={load} />}
          {current.key === 'subjects' && <SubjectsCard d={d} onChanged={load} />}
          {current.key === 'log' && <RecentCard d={d} onChanged={load} />}
        </div>
      </div>
    </div>
  );
}

const DESCRIPTIONS: Record<SectionKey, string> = {
  switch:
    'When a reviewer confirms a mistake it is posted to the Telegram group of the agent’s currency and type (brand topic) and, for Internal agents, written to the Google Sheet. Rejected later: the message is marked WITHDRAWN and the row removed.',
  telegram: 'The bot that posts the mistakes.',
  google: 'A Google service account (a robot account) writes the Sheet rows.',
  'INR:internal': 'Where mistakes of INR Internal agents go.',
  'INR:outsource': 'Where mistakes of INR Outsource agents go.',
  'PKR:internal': 'Where mistakes of PKR Internal agents go.',
  'PKR:outsource': 'Where mistakes of PKR Outsource agents go.',
  message: 'The message each group gets. Edit one group, or the default that the others use.',
  buttons:
    'Second check in the group: Confirm / Withdraw under each mistake. After a press the buttons go away; only the QA system can change it afterwards.',
  subjects: 'The Subject column of the Sheet for each rule.',
  log: 'What was sent, and anything that failed.',
};

function TelegramCard({ d, onChanged }: { d: Data; onChanged: () => Promise<void> }) {
  const [token, setToken] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [found, setFound] = useState<{
    webhook: boolean;
    chats: {
      chatId: string;
      title: string;
      forum: boolean;
      topics: { threadId: string; name: string }[];
    }[];
  } | null>(null);
  return (
    <section className={card}>
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">Telegram bot</h2>
        {d.telegram.set ? <Badge tone="green">@{d.telegram.bot}</Badge> : <Badge tone="amber">Not set</Badge>}
      </div>
      <Field
        label={d.telegram.set ? 'Replace the bot token' : 'Bot token'}
        hint="From @BotFather. Add the bot to the four groups (as admin, so it can post in topics). The token is stored encrypted."
      >
        <Input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="123456789:AA…" />
      </Field>
      {err && <Alert>{err}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          disabled={!token.trim()}
          doneLabel="Saved"
          onClick={async () => {
            try {
              await api('/notify/telegram', {
                method: 'PUT',
                json: { token: token.trim() },
              });
              setToken('');
              setErr(null);
              await onChanged();
            } catch (e) {
              setErr(errorMessage(e));
              return false;
            }
          }}
        >
          Save
        </Button>
        {d.telegram.set && (
          <>
            <Button
              onClick={async () => {
                try {
                  setFound(await api('/notify/telegram/discover', { method: 'POST' }));
                  setErr(null);
                } catch (e) {
                  setErr(errorMessage(e));
                  return false;
                }
              }}
            >
              <RefreshCw className="size-4" /> Find groups and topics
            </Button>
            <Button
              variant="ghost"
              onClick={async () => {
                await api('/notify/telegram', { method: 'DELETE' });
                await onChanged();
              }}
            >
              <Trash2 className="size-4" /> Remove
            </Button>
          </>
        )}
      </div>
      {found && (
        <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
          {found.webhook ? (
            <p>
              This bot is used by another system (it has a webhook), so it cannot list its groups here. Type the group IDs yourself, or use a bot only for QA.
            </p>
          ) : found.chats.length === 0 ? (
            <p>No groups seen yet. Add the bot to the groups, write a message in each brand topic, then press again.</p>
          ) : (
            <ul className="space-y-2">
              {found.chats.map((c) => (
                <li key={c.chatId}>
                  <div className="font-medium">
                    {c.title} · <CopyText text={c.chatId} />
                  </div>
                  {c.topics.length > 0 && (
                    <ul className="ml-3 mt-1 space-y-0.5">
                      {c.topics.map((t) => (
                        <li key={t.threadId}>
                          Topic {t.name || '(name not seen)'} · <CopyText text={t.threadId} />
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function CopyText({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1 rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-800 ring-1 ring-slate-200 hover:bg-slate-100"
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
      title="Copy"
    >
      {text} {done ? <Check className="size-3 text-emerald-600" /> : <Copy className="size-3" />}
    </button>
  );
}

function GoogleCard({ d, onChanged }: { d: Data; onChanged: () => Promise<void> }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <section className={card}>
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">Google Sheet access</h2>
        {d.google.set ? <Badge tone="green">Key saved</Badge> : <Badge tone="amber">Not set</Badge>}
      </div>
      {d.google.email && (
        <div className="space-y-1 text-xs text-slate-600">
          <p>Share each Google Sheet with this address as Editor:</p>
          <CopyText text={d.google.email} />
        </div>
      )}
      <Field
        label={d.google.set ? 'Replace the key file' : 'Service-account key (.json)'}
        hint="Google Cloud Console → IAM → Service accounts → Create (no roles needed) → Keys → Add key → JSON. Turn on the Google Sheets API for that project. Free; stored encrypted."
      >
        <label className="flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 text-sm text-slate-600 hover:bg-slate-50">
          <FileKey2 className="size-4" /> {busy ? 'Saving…' : 'Choose the .json file'}
          <input
            type="file"
            accept=".json,application/json"
            className="sr-only"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              setBusy(true);
              try {
                await api('/notify/google', {
                  method: 'PUT',
                  json: { key: await file.text() },
                });
                setErr(null);
                await onChanged();
              } catch (x) {
                setErr(errorMessage(x));
              } finally {
                setBusy(false);
              }
            }}
          />
        </label>
      </Field>
      {err && <Alert>{err}</Alert>}
      {d.google.set && (
        <Button
          variant="ghost"
          onClick={async () => {
            await api('/notify/google', { method: 'DELETE' });
            await onChanged();
          }}
        >
          <Trash2 className="size-4" /> Remove
        </Button>
      )}
    </section>
  );
}

function TargetCard({ t, brands, googleEmail, onChanged }: { t: Target; brands: string[]; googleEmail: string | null; onChanged: () => Promise<void> }) {
  const [chat, setChat] = useState(t.tgChatId ?? '');
  const [sheets, setSheets] = useState<{ year: string; link: string }[]>(
    t.sheets.length
      ? t.sheets.map((x) => ({ year: String(x.year), link: `https://docs.google.com/spreadsheets/d/${x.sheetId}` }))
      : [{ year: String(new Date().getFullYear()), link: '' }],
  );
  const [sheetOn, setSheetOn] = useState(t.sheetEnabled);
  const [tags, setTags] = useState(t.tags ?? '');
  const known = [...new Set([...brands, ...t.topics.map((x) => x.brand)])];
  const [topics, setTopics] = useState<Record<string, string>>(Object.fromEntries(t.topics.map((x) => [x.brand, x.threadId])));
  const [extra, setExtra] = useState('');
  const [list, setList] = useState(known);
  const [err, setErr] = useState<string | null>(null);
  const [test, setTest] = useState<{
    telegram: string[];
    sheet: string[];
    ok: boolean;
  } | null>(null);

  const save = async () => {
    try {
      await api(`/notify/targets/${encodeURIComponent(t.id)}`, {
        method: 'PUT',
        json: {
          tgChatId: chat.trim(),
          tags: tags.trim(),
          sheets: sheets.filter((x) => x.link.trim() && /^\d{4}$/.test(x.year.trim())).map((x) => ({ year: Number(x.year), sheet: x.link.trim() })),
          sheetEnabled: sheetOn,
          topics: Object.entries(topics)
            .filter(([, v]) => v.trim())
            .map(([brand, threadId]) => ({ brand, threadId: threadId.trim() })),
        },
      });
      setErr(null);
      await onChanged();
    } catch (e) {
      setErr(errorMessage(e));
      return false;
    }
  };
  const runTest = async (all: boolean) => {
    try {
      setTest(
        await api(`/notify/targets/${encodeURIComponent(t.id)}/test`, {
          method: 'POST',
          json: { topics: all },
        }),
      );
    } catch (e) {
      setErr(errorMessage(e));
      return false;
    }
  };

  return (
    <section className={card}>
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-900">
          {t.workspace} · {typeLabel(t.teamType)}
        </h3>
        <div className="flex gap-1">
          {t.tgChatId ? <Badge tone="green">Telegram</Badge> : <Badge>No group</Badge>}
          {t.sheetEnabled && (t.sheetId ? <Badge tone="green">Sheet</Badge> : <Badge tone="amber">No Sheet</Badge>)}
        </div>
      </div>
      <Field label="Telegram group ID" hint="Starts with -100… (Find groups and topics shows it). Leave empty if these agents have no group: its mistakes then only go to the Sheet.">
        <Input value={chat} onChange={(e) => setChat(e.target.value)} placeholder="-1001234567890" />
      </Field>
      <Field label="People to tag" hint="Put in the message where {tags} is (Telegram message), e.g. @ivenlim4577 @abdullahpkr202. Different for each group.">
        <Input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="@name1 @name2" />
      </Field>
      <div className="space-y-1.5">
        <div className="text-sm font-medium text-slate-800">Topic of each brand</div>
        {list.length === 0 && <p className="text-xs text-slate-500">No brands seen in the last 30 days. Add one below.</p>}
        <div className="space-y-1">
          {list.map((b) => (
            <div key={b} className="flex items-center gap-2">
              <span className="w-36 truncate text-sm text-slate-700" title={b}>
                {b}
              </span>
              <Input
                className="h-8"
                inputMode="numeric"
                value={topics[b] ?? ''}
                onChange={(e) =>
                  setTopics({
                    ...topics,
                    [b]: e.target.value.replace(/\D/g, ''),
                  })
                }
                placeholder="Topic ID (empty = General)"
                aria-label={`Topic ID of ${b}`}
              />
            </div>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <Input className="h-8" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="Another brand name" />
          <Button
            variant="ghost"
            disabled={!extra.trim()}
            onClick={() => {
              if (!list.includes(extra.trim())) setList([...list, extra.trim()]);
              setExtra('');
            }}
          >
            <Plus className="size-4" /> Add
          </Button>
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={sheetOn} onChange={(e) => setSheetOn(e.target.checked)} /> Write to the Google Sheet
      </label>
      <Field
        label="Google Sheet of each year"
        hint={`A chat goes to the Sheet of its year, in the tab of its month (Jan … Dec), on the first empty row under the last record. Rows typed by people are never changed.${googleEmail ? ` Share each Sheet with ${googleEmail} as Editor.` : ''}${sheetOn ? '' : ' Writing is off: nothing is written until you tick it.'}`}
      >
        <div className="space-y-1.5">
          {sheets.map((x, i) => (
            <div key={i} className="flex items-center gap-2">
              <Input className="h-8 w-20" inputMode="numeric" value={x.year} aria-label="Year" onChange={(e) => setSheets(sheets.map((y, j) => (j === i ? { ...y, year: e.target.value.replace(/\D/g, '').slice(0, 4) } : y)))} />
              <Input className="h-8" value={x.link} aria-label={`Sheet link ${x.year}`} placeholder="https://docs.google.com/spreadsheets/d/…" onChange={(e) => setSheets(sheets.map((y, j) => (j === i ? { ...y, link: e.target.value } : y)))} />
              <button type="button" className="text-slate-400 hover:text-red-600" aria-label={`Remove ${x.year}`} onClick={() => setSheets(sheets.filter((_, j) => j !== i))}>
                <Trash2 className="size-4" />
              </button>
            </div>
          ))}
          <Button
            variant="ghost"
            onClick={() => {
              const next = sheets.length ? Math.max(...sheets.map((x) => Number(x.year) || 0)) + 1 : new Date().getFullYear();
              setSheets([...sheets, { year: String(next), link: '' }]);
            }}
          >
            <Plus className="size-4" /> Add a year
          </Button>
        </div>
      </Field>
      {err && <Alert>{err}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" doneLabel="Saved" onClick={save}>
          Save
        </Button>
        <Button onClick={() => runTest(false)} disabled={!t.tgChatId && t.sheets.length === 0}>
          <Send className="size-4" /> Send test
        </Button>
        {t.topics.length > 0 && <Button onClick={() => runTest(true)}>Test every topic</Button>}
      </div>
      {test && (
        <div className={cn('rounded-lg p-3 text-xs', test.ok ? 'bg-emerald-50 text-emerald-900' : 'bg-red-50 text-red-900')}>
          {[...test.telegram.map((x) => `Telegram: ${x}`), ...test.sheet.map((x) => `Sheet: ${x}`)].map((x, i) => (
            <p key={i}>{x}</p>
          ))}
        </div>
      )}
    </section>
  );
}

/** Telegram HTML shown roughly as Telegram shows it (only its own tags; everything else as text). */
function previewHtml(template: string, placeholders: { key: string }[], tags: string | null = null) {
  const example: Record<string, string> = {
    tags: tags ?? '',
    severity: 'Minor',
    date: '17-12-2026',
    agent: 'Example Agent',
    icx_name: 'Example',
    team: 'CX',
    team_type: 'Internal',
    currency: 'INR',
    brand: 'Crickex',
    subject: 'Late Reply',
    rule: 'Later replies within 3 minutes',
    rule_code: 'SOP-F1-008',
    remark: 'Reply took 4 min 10 s; the limit is 3 min.',
    chat_link: 'https://cs002.icxglobal.ai/…',
    qa_link: 'https://csteam-qa.pages.dev/monitoring/…',
    screenshot: 'https://prnt.sc/example',
    pic: 'Reviewer',
  };
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const known = new Set(placeholders.map((p) => p.key));
  return esc(template)
    .replace(/&lt;(\/?)(b|i|u|s|code)&gt;/g, '<$1$2>')
    .replace(/\{([a-z_]+)\}/g, (m, k: string) => (known.has(k) ? esc(example[k] ?? '') : m));
}

/** One card per group (and the default message): what each group's Telegram message looks like. */
function TemplateCard({ d, onChanged }: { d: Data; onChanged: () => Promise<void> }) {
  const [editing, setEditing] = useState<Target | 'default' | null>(null);
  const [note, setNote] = useState<{ id: string; text: string; ok: boolean } | null>(null);
  const sendExample = async (t: Target) => {
    try {
      await api('/notify/template/preview', { method: 'POST', json: { template: t.template || d.template, targetId: t.id } });
      setNote({ id: t.id, text: 'Example sent to the group.', ok: true });
    } catch (e) {
      setNote({ id: t.id, text: errorMessage(e), ok: false });
      return false;
    }
  };
  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        {d.targets.map((t) => {
          const own = !!t.template;
          return (
            <article key={t.id} className="flex flex-col rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-start justify-between gap-2">
                <div className={cn('flex size-9 items-center justify-center rounded-lg', t.teamType === 'internal' ? 'bg-blue-50 text-blue-700' : 'bg-orange-50 text-orange-700')}>
                  <MessageSquareText className="size-5" />
                </div>
                {t.tgChatId ? <Badge tone="green">Group set</Badge> : <Badge tone="amber">No group</Badge>}
              </div>
              <h3 className="mt-3 text-sm font-semibold text-slate-900">
                {t.workspace} · {typeLabel(t.teamType)}
              </h3>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                <span className={cn('rounded-full px-2 py-0.5 font-medium', own ? 'bg-violet-50 text-violet-700' : 'bg-slate-100 text-slate-600')}>
                  {own ? 'Own message' : 'Default message'}
                </span>
                {t.tags && <span className="truncate text-slate-500">{t.tags}</span>}
              </div>
              <div className="relative mt-3 max-h-48 flex-1 overflow-hidden rounded-lg bg-slate-50 p-3 text-xs text-slate-800">
                <div className="whitespace-pre-wrap" dangerouslySetInnerHTML={{ __html: previewHtml(t.template || d.template, d.placeholders, t.tags) }} />
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-slate-50" />
              </div>
              {note?.id === t.id && <p className={cn('mt-2 text-xs', note.ok ? 'text-emerald-700' : 'text-red-700')}>{note.text}</p>}
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Button onClick={() => sendExample(t)} disabled={!t.tgChatId} doneLabel="Sent" className="justify-center">
                  <Send className="size-4" /> Send example
                </Button>
                <Button onClick={() => setEditing(t)} className="justify-center">
                  <Pencil className="size-4" /> Edit message
                </Button>
              </div>
            </article>
          );
        })}
      </div>
      <article className="flex items-center justify-between gap-4 rounded-xl border border-dashed border-slate-300 bg-white p-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Default message</h3>
          <p className="text-xs text-slate-500">Used by every group that has no message of its own.</p>
        </div>
        <Button onClick={() => setEditing('default')}>
          <Pencil className="size-4" /> Edit default
        </Button>
      </article>
      {editing && (
        <MessageEditor
          d={d}
          target={editing === 'default' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await onChanged();
          }}
        />
      )}
    </div>
  );
}

function MessageEditor({ d, target, onClose, onSaved }: { d: Data; target: Target | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [t, setT] = useState(target ? target.template || d.template : d.template);
  const [err, setErr] = useState<string | null>(null);
  const save = async (value: string) => {
    try {
      if (target) await api(`/notify/targets/${encodeURIComponent(target.id)}`, { method: 'PUT', json: { template: value } });
      else await api('/notify/template', { method: 'PUT', json: { template: value } });
      await onSaved();
    } catch (e) {
      setErr(errorMessage(e));
      return false;
    }
  };
  return (
    <Modal title={target ? `Message · ${target.workspace} · ${typeLabel(target.teamType)}` : 'Default message'} onClose={onClose} wide>
      <div className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <textarea
              value={t}
              onChange={(e) => setT(e.target.value)}
              rows={16}
              spellCheck={false}
              aria-label="Message"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-brand-500 focus:outline-none"
            />
            <p className="text-xs text-slate-500">
              Words in {'{'}braces{'}'} are filled in (list below). Bold &lt;b&gt;…&lt;/b&gt;. Tag people by writing @name, or use {'{'}tags{'}'} for the group&apos;s “People to tag”.
            </p>
            <details className="text-xs text-slate-600">
              <summary className="cursor-pointer">Values you can use</summary>
              <ul className="mt-1 space-y-0.5">
                {d.placeholders.map((p) => (
                  <li key={p.key}>
                    <code className="rounded bg-slate-100 px-1">{`{${p.key}}`}</code> {p.text}
                  </li>
                ))}
              </ul>
            </details>
          </div>
          <div>
            <div className="mb-1 text-xs font-medium text-slate-500">Preview</div>
            <div className="whitespace-pre-wrap rounded-lg bg-[#e7f1fb] p-3 text-sm text-slate-900" dangerouslySetInnerHTML={{ __html: previewHtml(t, d.placeholders, target?.tags ?? null) }} />
          </div>
        </div>
        {err && <Alert>{err}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          {target?.template && (
            <Button variant="ghost" onClick={() => save('')}>
              Use the default message
            </Button>
          )}
          {!target && (
            <Button variant="ghost" onClick={() => setT(d.defaultTemplate)}>
              Reset to the standard format
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => save(t)}>
            Save
          </Button>
        </div>
      </div>
    </Modal>
  );
}

const TZ_CHOICES: { tz: string; label: string }[] = [
  { tz: 'Asia/Colombo', label: 'Sri Lanka time' },
  { tz: 'Asia/Taipei', label: 'GMT+8' },
  { tz: 'Asia/Kolkata', label: 'India time' },
  { tz: 'Asia/Karachi', label: 'Pakistan time' },
  { tz: 'Asia/Dhaka', label: 'Bangladesh time' },
  { tz: 'UTC', label: 'UTC' },
];

const TEXT_FIELDS: { key: string; label: string; hint: string; area?: boolean }[] = [
  { key: 'btn_confirm', label: 'Confirm button', hint: 'Text on the button.' },
  { key: 'btn_withdraw', label: 'Withdraw button', hint: 'Text on the button.' },
  { key: 'ask_sure', label: 'Question after Withdraw', hint: 'Shown at the top of the chat when Withdraw is pressed.' },
  { key: 'btn_yes', label: '“Yes” button', hint: 'Withdraw for sure: the bot then asks for the reason.' },
  { key: 'btn_no', label: '“No” button', hint: 'Back to Confirm / Withdraw.' },
  { key: 'msg_confirmed', label: 'Message after Confirm', hint: '{name} who pressed, {time}, {date}, {tz}.', area: true },
  { key: 'msg_ask_reason', label: 'Asking for the reason', hint: '{mention} tags who pressed. The reason is their reply to this message.', area: true },
  { key: 'msg_withdrawn', label: 'Message after Withdraw', hint: '{name}, {reason}, {time}, {date}, {tz}.', area: true },
  { key: 'remark_confirmed', label: 'Line added to the Sheet’s Detailed Remark', hint: '{name}, {date}, {time}, {tz}.', area: true },
  { key: 'msg_reminder', label: 'Reminder', hint: '{tags} = the group’s “People to tag”.', area: true },
  { key: 'msg_web_withdrawn', label: 'Withdrawn later in the QA system', hint: '{name} reviewer, {reason}, {time}, {tz}.', area: true },
  { key: 'msg_web_confirmed', label: 'Confirmed again in the QA system', hint: '{name} reviewer, {time}, {tz}.', area: true },
];

/** Telegram buttons: connection, on / off, time zone, reminders and every text the bot writes. */
function ButtonsCard({ d, onChanged }: { d: Data; onChanged: () => Promise<void> }) {
  const [v, setV] = useState<TgSettings>({ ...d.tg.settings });
  const [err, setErr] = useState<string | null>(null);
  const set = (k: string, x: string) => setV({ ...v, [k]: x });
  const save = async () => {
    try {
      await api('/notify/tg', { method: 'PUT', json: v });
      setErr(null);
      await onChanged();
    } catch (e) {
      setErr(errorMessage(e));
      return false;
    }
  };
  const Switch = ({ k, label, hint }: { k: string; label: string; hint: string }) => (
    <label className="flex items-start justify-between gap-4">
      <span>
        <span className="block text-sm font-medium text-slate-800">{label}</span>
        <span className="block text-xs text-slate-500">{hint}</span>
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={v[k] === '1'}
        aria-label={label}
        onClick={() => set(k, v[k] === '1' ? '0' : '1')}
        className={cn('relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors', v[k] === '1' ? 'bg-emerald-500' : 'bg-slate-300')}
      >
        <span className={cn('absolute top-0.5 size-5 rounded-full bg-white shadow transition-all', v[k] === '1' ? 'left-[22px]' : 'left-0.5')} />
      </button>
    </label>
  );
  return (
    <div className="space-y-5">
      <section className={card}>
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">Connection</h2>
          {d.tg.connected ? <Badge tone="green">Receiving presses</Badge> : <Badge tone="amber">Not connected</Badge>}
        </div>
        <p className="text-xs text-slate-500">
          {d.tg.connected
            ? 'The bot sends every press and reply to the QA system. Groups and topics it sees are listed under Telegram bot → Find groups and topics.'
            : 'Connect so the bot can receive presses. Until then mistakes are sent without buttons. Use a bot only for QA (not the attendance bot).'}
        </p>
        {err && <Alert>{err}</Alert>}
        {d.tg.connected ? (
          <Button
            onClick={async () => {
              try {
                await api('/notify/telegram/disconnect', { method: 'POST' });
                await onChanged();
              } catch (e) {
                setErr(errorMessage(e));
                return false;
              }
            }}
          >
            Disconnect
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={!d.telegram.set}
            onClick={async () => {
              try {
                await api('/notify/telegram/connect', { method: 'POST' });
                await onChanged();
              } catch (e) {
                setErr(errorMessage(e));
                return false;
              }
            }}
          >
            Connect
          </Button>
        )}
      </section>

      <section className={card}>
        <h2 className="text-sm font-semibold text-slate-900">Options</h2>
        <Switch k="tg_buttons" label="Confirm / Withdraw buttons" hint="Under each new mistake message in the groups." />
        <Switch k="tg_reminder" label="Reminders" hint="When nobody pressed a button, the bot reminds the group." />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Remind every (days)">
            <Input inputMode="numeric" value={v.reminder_days ?? ''} onChange={(e) => set('reminder_days', e.target.value.replace(/\D/g, '').slice(0, 3))} />
          </Field>
          <Field label="Time zone of the bot’s times">
            <select
              className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm"
              value={v.tz}
              onChange={(e) => {
                const c = TZ_CHOICES.find((x) => x.tz === e.target.value);
                setV({ ...v, tz: e.target.value, tz_label: c?.label ?? v.tz_label ?? '' });
              }}
            >
              {TZ_CHOICES.map((x) => (
                <option key={x.tz} value={x.tz}>
                  {x.label} ({x.tz})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Time zone name in the texts ({tz})">
            <Input value={v.tz_label ?? ''} onChange={(e) => set('tz_label', e.target.value)} />
          </Field>
        </div>
      </section>

      <section className={card}>
        <h2 className="text-sm font-semibold text-slate-900">Texts</h2>
        <div className="space-y-4">
          {TEXT_FIELDS.map((f) => (
            <Field key={f.key} label={f.label} hint={f.hint}>
              <div className="flex items-start gap-2">
                {f.area ? (
                  <textarea
                    rows={3}
                    value={v[f.key] ?? ''}
                    onChange={(e) => set(f.key, e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
                  />
                ) : (
                  <Input value={v[f.key] ?? ''} onChange={(e) => set(f.key, e.target.value)} />
                )}
                {v[f.key] !== d.tg.defaults[f.key] && (
                  <button type="button" className="mt-2 shrink-0 text-xs text-brand-700 hover:underline" onClick={() => set(f.key, d.tg.defaults[f.key] ?? '')}>
                    Default
                  </button>
                )}
              </div>
            </Field>
          ))}
        </div>
      </section>

      <div className="sticky bottom-0 flex justify-end gap-2 border-t border-slate-200 bg-slate-50/90 py-3 backdrop-blur">
        {err && <span className="mr-auto self-center text-sm text-red-700">{err}</span>}
        <Button variant="ghost" onClick={() => setV({ ...d.tg.settings })}>
          Undo changes
        </Button>
        <Button variant="primary" doneLabel="Saved" onClick={save}>
          Save
        </Button>
      </div>
    </div>
  );
}

function SubjectsCard({ d, onChanged }: { d: Data; onChanged: () => Promise<void> }) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <section className={card}>
      <div>
        <h2 className="text-sm font-semibold text-slate-900">Sheet “Subject” of each rule</h2>
        <p className="text-xs text-slate-500">The Subject column of the Sheet (its dropdown list). Rules you do not set use the suggestion.</p>
      </div>
      {err && <Alert>{err}</Alert>}
      <div className="max-h-[28rem] overflow-y-auto rounded-lg border border-slate-200">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
            <tr>
              <th className="px-3 py-2 font-medium">Rule</th>
              <th className="w-56 px-3 py-2 font-medium">Subject</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {d.rules.map((r) => (
              <tr key={r.code}>
                <td className="px-3 py-1.5">
                  <div className="text-slate-800">{r.title}</div>
                  <div className="font-mono text-[11px] text-slate-400">{r.code}</div>
                </td>
                <td className="px-3 py-1.5">
                  <select
                    className="h-8 w-full rounded-md border border-slate-300 bg-white px-1.5 text-sm"
                    value={r.subject ?? ''}
                    aria-label={`Subject of ${r.title}`}
                    onChange={async (e) => {
                      try {
                        await api('/notify/subjects', {
                          method: 'PUT',
                          json: { ruleCode: r.code, subject: e.target.value },
                        });
                        await onChanged();
                      } catch (x) {
                        setErr(errorMessage(x));
                      }
                    }}
                  >
                    <option value="">Suggested: {r.suggested}</option>
                    {d.subjects.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const STATE: Record<string, { text: string; tone: 'green' | 'amber' | 'red' | 'slate' | 'blue' }> = {
  posted: { text: 'Sent', tone: 'green' },
  withdrawn: { text: 'Withdrawn', tone: 'slate' },
  sending: { text: 'Sending', tone: 'blue' },
  pending: { text: 'Waiting', tone: 'blue' },
  skipped: { text: 'Not sent', tone: 'amber' },
  failed: { text: 'Failed', tone: 'red' },
};

function RecentCard({ d, onChanged }: { d: Data; onChanged: () => Promise<void> }) {
  return (
    <section className={card}>
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">Latest notifications</h2>
        <Button variant="ghost" onClick={onChanged}>
          <RefreshCw className="size-4" /> Refresh
        </Button>
      </div>
      {d.recent.length === 0 ? (
        <p className="text-sm text-slate-500">Nothing sent yet. Confirm a mistake in Chat Monitoring to send one.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">Chat date</th>
                <th className="px-3 py-2 font-medium">Agent</th>
                <th className="px-3 py-2 font-medium">Mistake</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Note</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {d.recent.map((r) => {
                const st = STATE[r.state] ?? {
                  text: r.state,
                  tone: 'slate' as const,
                };
                return (
                  <tr key={r.findingId}>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-600">{r.date}</td>
                    <td className="px-3 py-2">{r.agent}</td>
                    <td className="px-3 py-2">
                      <Link className="text-brand-700 hover:underline" to={`/monitoring/${encodeURIComponent(r.chatId)}?seq=${r.seq}`}>
                        {r.ruleTitle}
                      </Link>
                      {r.brand && <div className="text-xs text-slate-500">{r.brand}</div>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <Badge tone={st.tone}>{st.text}</Badge>
                      <div className="mt-0.5 text-[11px] text-slate-500">{[r.telegram && 'Telegram', r.sheet && 'Sheet'].filter(Boolean).join(' · ')}</div>
                      {r.tgState && <TgLine state={r.tgState} by={r.tgBy} username={r.tgUsername} at={r.tgAt} reason={r.tgReason} />}
                    </td>
                    <td className="max-w-xs px-3 py-2 text-xs text-slate-600">{r.note ?? ''}</td>
                    <td className="px-3 py-2 text-right">
                      {(r.state === 'failed' || r.state === 'skipped') && (
                        <Button
                          variant="ghost"
                          onClick={async () => {
                            await api(`/notify/retry/${encodeURIComponent(r.findingId)}`, { method: 'POST' });
                            await onChanged();
                          }}
                        >
                          Try again
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Second check in the group: waiting, or who confirmed / withdrew and when. */
function TgLine({ state, by, username, at, reason }: { state: string; by: string | null; username: string | null; at: number | null; reason: string | null }) {
  const who = [by, username ? `@${username}` : ''].filter(Boolean).join(' ');
  const when = at ? new Date(at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Taipei' }) : '';
  return (
    <div className={cn('mt-0.5 whitespace-normal text-[11px]', state === 'confirmed' ? 'text-emerald-700' : state === 'withdrawn' ? 'text-slate-600' : 'text-amber-700')} title={reason ?? undefined}>
      {state === 'waiting' ? 'TG: waiting for Confirm / Withdraw' : `TG: ${state === 'confirmed' ? 'Confirmed' : 'Withdrawn'} by ${who} · ${when}`}
      {state === 'withdrawn' && reason ? ` · “${reason}”` : ''}
    </div>
  );
}
