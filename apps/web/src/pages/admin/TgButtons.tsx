import { Pause, Play, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Alert, Badge, Button, Field, Input, Modal } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import type { Data, TgSettings } from './Notifications';
import { previewHtml } from './notify-preview';

/**
 * Notifications → Telegram buttons, laid out like the attendance bot's "Bot messages": one tab per message,
 * its fields on the left and a live Telegram preview on the right (nothing is sent), plus an animated demo.
 */

type TabKey = 'buttons' | 'confirm' | 'withdraw' | 'reminder' | 'qa' | 'common';
interface FieldDef {
  key: string;
  label: string;
  hint?: string;
  area?: boolean;
  /** Fields one can use, shown under the box. */
  fields?: string[];
  half?: boolean;
}
interface TabDef {
  key: TabKey;
  title: string;
  intro: string;
  /** Its on / off setting, if any. */
  toggle?: string;
  fields: FieldDef[];
  /** Preview states. */
  states: { key: string; label: string }[];
}

const TABS: TabDef[] = [
  {
    key: 'buttons',
    title: 'Buttons',
    intro: 'Shown under each new mistake message in the groups. Anyone in the group can press; after a press the buttons go away.',
    toggle: 'tg_buttons',
    fields: [
      { key: 'btn_confirm', label: 'Button 1', hint: 'Confirms the mistake', half: true },
      { key: 'btn_withdraw', label: 'Button 2', hint: 'Withdraws it (asks why)', half: true },
    ],
    states: [{ key: 'waiting', label: 'Not answered' }],
  },
  {
    key: 'confirm',
    title: 'Confirm',
    intro: 'Sent when someone presses the first button. The line below is also added to the Google Sheet’s Detailed Remark.',
    fields: [
      { key: 'msg_confirmed', label: 'Reply after Confirm', area: true, fields: ['{name}', '{time}', '{date}', '{tz}'] },
      { key: 'remark_confirmed', label: 'Line added to the Sheet’s Detailed Remark', fields: ['{name}', '{time}', '{date}', '{tz}'] },
    ],
    states: [
      { key: 'waiting', label: 'Not answered' },
      { key: 'confirmed', label: 'Confirmed' },
    ],
  },
  {
    key: 'withdraw',
    title: 'Withdraw',
    intro: 'Pressing the second button first asks “are you sure”, then the bot asks that person for the reason; their reply withdraws the mistake.',
    fields: [
      { key: 'ask_sure', label: 'Question after pressing Withdraw', hint: 'Shown briefly at the top of the chat' },
      { key: 'btn_yes', label: 'Button “yes”', half: true },
      { key: 'btn_no', label: 'Button “no”', hint: 'Back to the two buttons', half: true },
      { key: 'msg_ask_reason', label: 'Asking for the reason', area: true, fields: ['{mention}', '{name}', '{time}', '{tz}'] },
      { key: 'msg_withdrawn', label: 'Reply after the reason', area: true, fields: ['{name}', '{reason}', '{time}', '{date}', '{tz}'] },
    ],
    states: [
      { key: 'waiting', label: 'Not answered' },
      { key: 'sure', label: 'Are you sure' },
      { key: 'ask', label: 'Asking why' },
      { key: 'withdrawn', label: 'Withdrawn' },
    ],
  },
  {
    key: 'reminder',
    title: 'Reminder',
    intro: 'When nobody pressed a button, the bot reminds the group every few days, as a reply to the mistake.',
    toggle: 'tg_reminder',
    fields: [
      { key: 'reminder_days', label: 'Remind every (days)', half: true },
      { key: 'msg_reminder', label: 'Reminder', area: true, fields: ['{tags}', '{time}', '{date}', '{tz}'] },
    ],
    states: [{ key: 'reminder', label: 'Reminder sent' }],
  },
  {
    key: 'qa',
    title: 'Changed in the QA system',
    intro: 'After a press, only the QA system can change the mistake. These replies tell the group when it does.',
    fields: [
      { key: 'msg_web_withdrawn', label: 'Withdrawn in the QA system', area: true, fields: ['{name}', '{reason}', '{time}', '{date}', '{tz}'] },
      { key: 'msg_web_confirmed', label: 'Confirmed again in the QA system', area: true, fields: ['{name}', '{time}', '{date}', '{tz}'] },
    ],
    states: [
      { key: 'web_withdrawn', label: 'Withdrawn' },
      { key: 'web_confirmed', label: 'Confirmed again' },
    ],
  },
  {
    key: 'common',
    title: 'Common',
    intro: 'Time zone of every time the bot writes, and the bot’s connection.',
    fields: [{ key: 'tz_label', label: 'Time zone name in the texts ({tz})', half: true }],
    states: [{ key: 'confirmed', label: 'Example' }],
  },
];

const TZ_CHOICES: { tz: string; label: string }[] = [
  { tz: 'Asia/Colombo', label: 'Sri Lanka time' },
  { tz: 'Asia/Taipei', label: 'GMT+8' },
  { tz: 'Asia/Kolkata', label: 'India time' },
  { tz: 'Asia/Karachi', label: 'Pakistan time' },
  { tz: 'Asia/Dhaka', label: 'Bangladesh time' },
  { tz: 'UTC', label: 'UTC' },
];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function nowIn(tz: string) {
  try {
    const p = new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
    const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
    return { time: `${g('hour')}:${g('minute')}`, date: `${g('day')}-${g('month')}-${g('year')}` };
  } catch {
    return { time: '07:28', date: '18-12-2026' };
  }
}
/** A bot text with example values, as HTML. */
function sample(text: string, v: TgSettings, extra: Record<string, string> = {}) {
  const z = nowIn(v.tz ?? 'Asia/Colombo');
  const vals: Record<string, string> = { name: 'Ben (@ben)', time: z.time, date: z.date, tz: v.tz_label ?? '', reason: 'Agent asked first', tags: '@ivenlim4577 @abdullahpkr202', ...extra };
  return esc(text ?? '')
    .replace(/\{mention\}/g, '<span class="text-sky-700">@ben</span>')
    .replace(/\{([a-z_]+)\}/g, (m, k: string) => (k in vals ? esc(vals[k]!) : m));
}

// ------------------------------------------------------------------ Telegram-like chat
type Bubble =
  | { kind: 'mistake'; struck?: boolean; head?: string; buttons?: string[] }
  | { kind: 'bot'; html: string; reply?: boolean; force?: boolean }
  | { kind: 'user'; name: string; text: string; reply?: string }
  | { kind: 'toast'; text: string };

function Chat({ bubbles, template, tags, className }: { bubbles: Bubble[]; template: string; tags: string; className?: string }) {
  const mistakeHtml = previewHtml(template, PH, tags);
  return (
    <div className={cn('space-y-2 rounded-xl bg-[#9db7d3] p-3', className)}>
      <div className="flex items-center justify-between rounded-lg bg-white/90 px-3 py-1.5 text-xs">
        <span className="font-semibold text-slate-800">INR Internal</span>
        <span className="text-slate-500">Topic · Crickex India</span>
      </div>
      {bubbles.map((b, i) => {
        if (b.kind === 'toast')
          return (
            <div key={i} className="mx-auto w-fit rounded-full bg-slate-800/80 px-3 py-1 text-[11px] text-white">
              {b.text}
            </div>
          );
        if (b.kind === 'user')
          return (
            <div key={i} className="ml-auto max-w-[80%] rounded-xl rounded-br-sm bg-[#e1f7cf] px-3 py-1.5 text-xs text-slate-800 shadow-sm">
              <div className="font-semibold text-emerald-700">{b.name}</div>
              {b.reply && <div className="mb-1 border-l-2 border-emerald-500 pl-1.5 text-[11px] text-slate-500">{b.reply}</div>}
              {b.text}
            </div>
          );
        if (b.kind === 'bot')
          return (
            <div key={i} className="max-w-[88%] rounded-xl rounded-bl-sm bg-white px-3 py-1.5 text-xs text-slate-800 shadow-sm">
              <div className="font-semibold text-orange-600">QA Monitoring</div>
              {b.reply && <div className="mb-1 border-l-2 border-orange-400 pl-1.5 text-[11px] text-slate-500">🚨 Hi team please review this chat…</div>}
              <div className="whitespace-pre-wrap" dangerouslySetInnerHTML={{ __html: b.html }} />
            </div>
          );
        return (
          <div key={i} className="max-w-[88%]">
            <div className="rounded-xl rounded-bl-sm bg-white px-3 py-1.5 text-xs text-slate-800 shadow-sm">
              <div className="font-semibold text-orange-600">QA Monitoring</div>
              {b.head && <div className="font-semibold" dangerouslySetInnerHTML={{ __html: b.head }} />}
              <div className={cn('max-h-44 overflow-hidden whitespace-pre-wrap', b.struck && 'text-slate-400 line-through')} dangerouslySetInnerHTML={{ __html: mistakeHtml }} />
            </div>
            {b.buttons && b.buttons.length > 0 && (
              <div className="mt-1 grid gap-1" style={{ gridTemplateColumns: `repeat(${b.buttons.length}, minmax(0, 1fr))` }}>
                {b.buttons.map((t, j) => (
                  <div key={j} className="rounded-lg bg-white/70 py-1.5 text-center text-xs font-medium text-slate-800">
                    {t}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
const PH = ['tags', 'severity', 'date', 'agent', 'icx_name', 'team', 'team_type', 'currency', 'brand', 'subject', 'rule', 'rule_code', 'remark', 'chat_link', 'qa_link', 'screenshot', 'pic'].map((key) => ({ key }));

/** What the chat looks like in one state. */
function bubblesFor(state: string, v: TgSettings, connected: boolean): Bubble[] {
  const btns = v.tg_buttons === '1' && connected ? [v.btn_confirm ?? '', v.btn_withdraw ?? ''] : [];
  switch (state) {
    case 'confirmed':
      return [{ kind: 'mistake' }, { kind: 'bot', html: sample(v.msg_confirmed ?? '', v), reply: true }];
    case 'sure':
      return [{ kind: 'toast', text: v.ask_sure ?? '' }, { kind: 'mistake', buttons: [v.btn_yes ?? '', v.btn_no ?? ''] }];
    case 'ask':
      return [{ kind: 'mistake', buttons: btns }, { kind: 'bot', html: sample(v.msg_ask_reason ?? '', v), reply: true }];
    case 'withdrawn':
      return [
        { kind: 'mistake', struck: true, head: '❌ WITHDRAWN · rejected by Telegram: Withdrawn on Telegram by Ben (@ben): Agent asked first' },
        { kind: 'user', name: 'Ben', text: 'Agent asked first', reply: v.msg_ask_reason?.replace('{mention}', '@ben').slice(0, 60) },
        { kind: 'bot', html: sample(v.msg_withdrawn ?? '', v), reply: true },
      ];
    case 'reminder':
      return [{ kind: 'mistake', buttons: btns }, { kind: 'bot', html: sample(v.msg_reminder ?? '', v), reply: true }];
    case 'web_withdrawn':
      return [
        { kind: 'mistake', struck: true, head: '❌ WITHDRAWN · rejected by Reviewer' },
        { kind: 'bot', html: sample(v.msg_web_withdrawn ?? '', v, { name: 'Reviewer', reason: 'Not a mistake after checking' }), reply: true },
      ];
    case 'web_confirmed':
      return [{ kind: 'mistake' }, { kind: 'bot', html: sample(v.msg_web_confirmed ?? '', v, { name: 'Reviewer' }), reply: true }];
    default:
      return [{ kind: 'mistake', buttons: btns }];
  }
}

// ------------------------------------------------------------------ animated demo
interface Step {
  caption: string;
  bubbles: Bubble[];
}
function scenarios(v: TgSettings): { key: string; label: string; steps: Step[] }[] {
  const btns = [v.btn_confirm ?? '', v.btn_withdraw ?? ''];
  const m = (extra: Partial<Extract<Bubble, { kind: 'mistake' }>> = {}): Bubble => ({ kind: 'mistake', ...extra });
  const confirmed = { kind: 'bot', html: sample(v.msg_confirmed ?? '', v), reply: true } as Bubble;
  return [
    {
      key: 'confirm',
      label: `Press "${v.btn_confirm}"`,
      steps: [
        { caption: 'A reviewer confirms a mistake in the QA system: the bot posts it in the group with the two buttons.', bubbles: [m({ buttons: btns })] },
        { caption: `Ben presses "${v.btn_confirm}".`, bubbles: [m({ buttons: btns }), { kind: 'toast', text: 'Confirmed' }] },
        { caption: 'The buttons go away and the bot records who confirmed and when. The line is added to the Sheet’s Detailed Remark.', bubbles: [m(), confirmed] },
      ],
    },
    {
      key: 'withdraw',
      label: `Press "${v.btn_withdraw}"`,
      steps: [
        { caption: 'The mistake is posted with the two buttons.', bubbles: [m({ buttons: btns })] },
        { caption: `Ben presses "${v.btn_withdraw}": the bot asks if he is sure.`, bubbles: [{ kind: 'toast', text: v.ask_sure ?? '' }, m({ buttons: [v.btn_yes ?? '', v.btn_no ?? ''] })] },
        { caption: `He presses "${v.btn_yes}": the bot asks him for the reason.`, bubbles: [m({ buttons: btns }), { kind: 'bot', html: sample(v.msg_ask_reason ?? '', v), reply: true }] },
        {
          caption: 'Ben replies with the reason.',
          bubbles: [m({ buttons: btns }), { kind: 'bot', html: sample(v.msg_ask_reason ?? '', v), reply: true }, { kind: 'user', name: 'Ben', text: 'Agent asked first', reply: 'please reply…' }],
        },
        {
          caption: 'The mistake is withdrawn: the message is struck through, the Sheet row removed and the QA system updated.',
          bubbles: [
            m({ struck: true, head: '❌ WITHDRAWN · Withdrawn on Telegram by Ben (@ben): Agent asked first' }),
            { kind: 'user', name: 'Ben', text: 'Agent asked first', reply: 'please reply…' },
            { kind: 'bot', html: sample(v.msg_withdrawn ?? '', v), reply: true },
          ],
        },
      ],
    },
    {
      key: 'no',
      label: `Press "${v.btn_no}"`,
      steps: [
        { caption: `Ben presses "${v.btn_withdraw}" by mistake.`, bubbles: [{ kind: 'toast', text: v.ask_sure ?? '' }, m({ buttons: [v.btn_yes ?? '', v.btn_no ?? ''] })] },
        { caption: `He presses "${v.btn_no}": the two buttons come back, nothing changes.`, bubbles: [m({ buttons: btns })] },
      ],
    },
    {
      key: 'other',
      label: 'Someone else replies',
      steps: [
        { caption: `Ben pressed "${v.btn_yes}" and the bot asks him why.`, bubbles: [m({ buttons: btns }), { kind: 'bot', html: sample(v.msg_ask_reason ?? '', v), reply: true }] },
        {
          caption: 'Sara replies instead: only Ben’s reply counts, so nothing changes.',
          bubbles: [m({ buttons: btns }), { kind: 'bot', html: sample(v.msg_ask_reason ?? '', v), reply: true }, { kind: 'user', name: 'Sara', text: 'no it is fine', reply: 'please reply…' }],
        },
        { caption: `Meanwhile anyone can still press "${v.btn_confirm}"; then Ben’s later reply is ignored.`, bubbles: [m(), confirmed] },
      ],
    },
    {
      key: 'reminder',
      label: 'Nobody presses',
      steps: [
        { caption: 'The mistake is posted, but nobody presses a button.', bubbles: [m({ buttons: btns })] },
        {
          caption: `After ${v.reminder_days || '?'} days the bot reminds the group${v.tg_reminder === '1' ? '' : ' (reminders are off now)'}.`,
          bubbles: [m({ buttons: btns }), { kind: 'bot', html: sample(v.msg_reminder ?? '', v), reply: true }],
        },
      ],
    },
  ];
}

function Demo({ v, template, tags, start, onClose }: { v: TgSettings; template: string; tags: string; start: string; onClose: () => void }) {
  const all = useMemo(() => scenarios(v), [v]);
  const [sc, setSc] = useState(all.find((x) => x.key === start)?.key ?? all[0]!.key);
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1.5);
  const steps = all.find((x) => x.key === sc)!.steps;
  useEffect(() => {
    if (!playing) return;
    if (i >= steps.length - 1) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setI((x) => x + 1), 2600 / speed);
    return () => clearTimeout(t);
  }, [i, playing, speed, steps.length]);
  const pick = (k: string) => {
    setSc(k);
    setI(0);
    setPlaying(true);
  };
  return (
    <Modal title="▶ Demo · nothing is sent" onClose={onClose} wide>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-slate-500">Show</span>
          {all.map((x) => (
            <button
              key={x.key}
              type="button"
              onClick={() => pick(x.key)}
              className={cn('rounded-full border px-3 py-1', x.key === sc ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50')}
            >
              {x.label}
            </button>
          ))}
        </div>
        <Chat bubbles={steps[i]!.bubbles} template={template} tags={tags} className="min-h-[22rem]" />
        <div className="flex items-start gap-2 rounded-lg bg-brand-50 px-3 py-2 text-sm text-brand-800">
          <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-brand-600 text-xs font-semibold text-white">{i + 1}</span>
          {steps[i]!.caption}
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => (i >= steps.length - 1 ? (setI(0), setPlaying(true)) : setPlaying(!playing))}>
            {playing ? <Pause className="size-4" /> : <Play className="size-4" />} {playing ? 'Pause' : 'Play'}
          </Button>
          <Button
            onClick={() => {
              setI(0);
              setPlaying(true);
            }}
          >
            <RotateCcw className="size-4" /> Replay
          </Button>
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200">
            <div className="h-full bg-brand-600 transition-all" style={{ width: `${((i + 1) / steps.length) * 100}%` }} />
          </div>
          <select className="h-9 rounded-lg border border-slate-300 bg-white px-2 text-sm" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label="Speed">
            {[1, 1.5, 2].map((x) => (
              <option key={x} value={x}>
                {x}×
              </option>
            ))}
          </select>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ page
export function ButtonsCard({ d, onChanged }: { d: Data; onChanged: () => Promise<void> }) {
  const [tab, setTab] = useState<TabKey>('buttons');
  const [v, setV] = useState<TgSettings>({ ...d.tg.settings });
  const [state, setState] = useState('waiting');
  const [demo, setDemo] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const def = TABS.find((t) => t.key === tab)!;
  const sampleTarget = d.targets.find((t) => t.tgChatId) ?? d.targets[0];
  const template = sampleTarget?.template || d.template;
  const set = (k: string, x: string) => setV({ ...v, [k]: x });
  const keysOf = (t: TabDef) => [...t.fields.map((f) => f.key), ...(t.toggle ? [t.toggle] : []), ...(t.key === 'common' ? ['tz'] : [])];
  const changed = (t: TabDef) => keysOf(t).some((k) => (v[k] ?? '') !== (d.tg.settings[k] ?? ''));
  const save = async () => {
    try {
      await api('/notify/tg', { method: 'PUT', json: Object.fromEntries(keysOf(def).map((k) => [k, v[k] ?? ''])) });
      setErr(null);
      await onChanged();
    } catch (e) {
      setErr(errorMessage(e));
      return false;
    }
  };
  const resetTab = () => setV({ ...v, ...Object.fromEntries(keysOf(def).map((k) => [k, d.tg.defaults[k] ?? ''])) });
  const pickTab = (k: TabKey) => {
    setTab(k);
    setState(TABS.find((t) => t.key === k)!.states[0]!.key);
    setErr(null);
  };
  const on = (k: string) => v[k] === '1';

  return (
    <div className="space-y-4">
      {!d.tg.connected && (
        <Alert>
          The bot is not connected, so mistakes are sent without buttons. Connect it in the <b>Common</b> tab.
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => pickTab(t.key)}
            className={cn(
              'flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm transition-colors',
              t.key === tab ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
            )}
          >
            {t.toggle && <span className={cn('size-2 rounded-full', on(t.toggle) ? 'bg-emerald-500' : 'bg-slate-300')} aria-hidden />}
            {t.title}
            {changed(t) && <span className="text-amber-500" title="Not saved">•</span>}
          </button>
        ))}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">{def.title}</h2>
              <p className="text-xs text-slate-500">{def.intro}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {def.toggle && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={on(def.toggle)}
                  aria-label={`${def.title} on / off`}
                  onClick={() => set(def.toggle!, on(def.toggle!) ? '0' : '1')}
                  className="flex items-center gap-1.5 text-sm font-medium"
                >
                  <span className={cn('relative h-6 w-11 rounded-full transition-colors', on(def.toggle) ? 'bg-emerald-500' : 'bg-slate-300')}>
                    <span className={cn('absolute top-0.5 size-5 rounded-full bg-white shadow transition-all', on(def.toggle) ? 'left-[22px]' : 'left-0.5')} />
                  </span>
                  <span className={on(def.toggle) ? 'text-emerald-700' : 'text-slate-500'}>{on(def.toggle) ? 'On' : 'Off'}</span>
                </button>
              )}
              {def.key !== 'common' && (
                <Button variant="primary" onClick={() => setDemo(true)}>
                  <Play className="size-4" /> Animated demo
                </Button>
              )}
            </div>
          </div>

          {def.key === 'common' && (
            <div className="grid gap-4 sm:grid-cols-2">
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
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            {def.fields.map((f) => (
              <div key={f.key} className={f.half ? '' : 'sm:col-span-2'}>
                <Field label={f.label} hint={f.hint}>
                  {f.area ? (
                    <textarea
                      rows={3}
                      value={v[f.key] ?? ''}
                      onChange={(e) => set(f.key, e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
                    />
                  ) : (
                    <Input
                      value={v[f.key] ?? ''}
                      inputMode={f.key === 'reminder_days' ? 'numeric' : undefined}
                      onChange={(e) => set(f.key, f.key === 'reminder_days' ? e.target.value.replace(/\D/g, '').slice(0, 3) : e.target.value)}
                    />
                  )}
                </Field>
                {f.fields && (
                  <p className="mt-1 text-xs text-slate-500">
                    Fields:{' '}
                    {f.fields.map((x) => (
                      <code key={x} className="mr-1 rounded bg-slate-100 px-1 text-slate-700">
                        {x}
                      </code>
                    ))}
                  </p>
                )}
              </div>
            ))}
          </div>

          {def.key === 'common' && (
            <div className="space-y-2 rounded-lg border border-slate-200 p-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-slate-800">Connection</span>
                {d.tg.connected ? <Badge tone="green">Receiving presses</Badge> : <Badge tone="amber">Not connected</Badge>}
              </div>
              <p className="text-xs text-slate-500">
                {d.tg.connected
                  ? 'The bot sends every press and reply to the QA system.'
                  : 'Connect so the bot receives the presses. Use a bot only for QA (not the attendance bot): connecting stops any other system from receiving its messages.'}
              </p>
              <Button
                variant={d.tg.connected ? 'secondary' : 'primary'}
                disabled={!d.telegram.set}
                onClick={async () => {
                  try {
                    await api(d.tg.connected ? '/notify/telegram/disconnect' : '/notify/telegram/connect', { method: 'POST' });
                    await onChanged();
                  } catch (e) {
                    setErr(errorMessage(e));
                    return false;
                  }
                }}
              >
                {d.tg.connected ? 'Disconnect' : 'Connect'}
              </Button>
            </div>
          )}

          {err && <Alert>{err}</Alert>}
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
            <Button variant="secondary" onClick={resetTab}>
              Reset to default
            </Button>
            <Button variant="primary" doneLabel="Saved" onClick={save} disabled={!changed(def)}>
              Save
            </Button>
          </div>
        </section>

        <aside className="space-y-2 self-start rounded-xl border border-slate-200 bg-white p-4 xl:sticky xl:top-4">
          <div className="flex items-baseline justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Live preview</h3>
            <span className="text-[11px] text-slate-500">updates as you type · nothing is sent</span>
          </div>
          {def.states.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {def.states.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => setState(s.key)}
                  className={cn('rounded-md border px-2.5 py-1 text-xs', s.key === state ? 'border-brand-500 bg-brand-50 font-medium text-brand-700' : 'border-slate-300 text-slate-700 hover:bg-slate-50')}
                >
                  {s.label}
                </button>
              ))}
            </div>
          )}
          <Chat bubbles={bubblesFor(state, v, true)} template={template} tags={sampleTarget?.tags ?? ''} />
          {tab === 'confirm' && (
            <div className="rounded-lg border border-slate-200 p-2 text-xs">
              <div className="mb-1 font-medium text-slate-600">Google Sheet · Detailed Remark</div>
              <div className="whitespace-pre-wrap text-slate-800">
                Reply took 4 min 10 s; the limit is 3 min.
                {'\n'}
                <span dangerouslySetInnerHTML={{ __html: sample(v.remark_confirmed ?? '', v) }} />
              </div>
            </div>
          )}
        </aside>
      </div>
      {demo && <Demo v={v} template={template} tags={sampleTarget?.tags ?? ''} start={tab === 'withdraw' ? 'withdraw' : tab === 'reminder' ? 'reminder' : 'confirm'} onClose={() => setDemo(false)} />}
    </div>
  );
}
