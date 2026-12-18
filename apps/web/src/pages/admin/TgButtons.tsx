import { Pause, Play, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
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
    <div className={cn('tg-light space-y-2 rounded-xl bg-[#9db7d3] p-3', className)}>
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
/** A message in the demo chat. */
interface DMsg {
  id: string;
  from: 'bot' | 'user';
  name: string;
  /** HTML (bot) or text (user). */
  html: string;
  replyTo?: string;
  buttons?: string[];
  struck?: boolean;
  head?: string;
  mistake?: boolean;
}
type Action =
  | { do: 'say'; text: string }
  | { do: 'typing'; ms: number }
  | { do: 'post'; msg: DMsg }
  | { do: 'edit'; id: string; patch: Partial<DMsg> }
  | { do: 'point'; id: string; button: number }
  | { do: 'click'; id: string; button: number; toast?: string }
  | { do: 'type'; name: string; text: string; replyTo: string }
  | { do: 'wait'; ms: number };

function scripts(v: TgSettings, mistakeHtml: string): { key: string; label: string; actions: Action[] }[] {
  const btns = [v.btn_confirm ?? '', v.btn_withdraw ?? ''];
  const yesNo = [v.btn_yes ?? '', v.btn_no ?? ''];
  const mistake: DMsg = { id: 'm', from: 'bot', name: 'QA Monitoring', html: mistakeHtml, buttons: btns, mistake: true };
  const intro: Action[] = [
    { do: 'say', text: 'A reviewer confirms a mistake in the QA system. The bot posts it in the group, with the two buttons.' },
    { do: 'typing', ms: 1200 },
    { do: 'post', msg: mistake },
    { do: 'wait', ms: 1400 },
  ];
  const askReason: DMsg = { id: 'ask', from: 'bot', name: 'QA Monitoring', html: sample(v.msg_ask_reason ?? '', v), replyTo: 'm' };
  const withdrawTo = (who: string): Action[] => [
    { do: 'say', text: `${who} presses “${v.btn_withdraw}”.` },
    { do: 'point', id: 'm', button: 1 },
    { do: 'click', id: 'm', button: 1, toast: v.ask_sure },
    { do: 'edit', id: 'm', patch: { buttons: yesNo } },
    { do: 'wait', ms: 900 },
    { do: 'say', text: `Telegram asks “${v.ask_sure}” — ${who} presses “${v.btn_yes}”.` },
    { do: 'point', id: 'm', button: 0 },
    { do: 'click', id: 'm', button: 0 },
    { do: 'edit', id: 'm', patch: { buttons: btns } },
    { do: 'say', text: `The bot asks ${who} for the reason.` },
    { do: 'typing', ms: 1000 },
    { do: 'post', msg: askReason },
    { do: 'wait', ms: 900 },
  ];
  return [
    {
      key: 'confirm',
      label: `Press "${v.btn_confirm}"`,
      actions: [
        ...intro,
        { do: 'say', text: `Ben checks the chat and presses “${v.btn_confirm}”.` },
        { do: 'point', id: 'm', button: 0 },
        { do: 'click', id: 'm', button: 0, toast: 'Confirmed' },
        { do: 'edit', id: 'm', patch: { buttons: [] } },
        { do: 'say', text: 'The buttons go away. The bot records who confirmed and when; the line is added to the Sheet’s Detailed Remark.' },
        { do: 'typing', ms: 1000 },
        { do: 'post', msg: { id: 'c', from: 'bot', name: 'QA Monitoring', html: sample(v.msg_confirmed ?? '', v), replyTo: 'm' } },
        { do: 'wait', ms: 2500 },
      ],
    },
    {
      key: 'withdraw',
      label: `Press "${v.btn_withdraw}"`,
      actions: [
        ...intro,
        ...withdrawTo('Ben'),
        { do: 'say', text: 'Ben replies to that message with the reason.' },
        { do: 'type', name: 'Ben', text: 'Agent asked first', replyTo: 'ask' },
        { do: 'say', text: 'The mistake is withdrawn: the message is struck through, the Sheet row removed and the QA system updated.' },
        { do: 'edit', id: 'm', patch: { buttons: [], struck: true, head: '❌ WITHDRAWN · Withdrawn on Telegram by Ben (@ben): Agent asked first' } },
        { do: 'typing', ms: 900 },
        { do: 'post', msg: { id: 'w', from: 'bot', name: 'QA Monitoring', html: sample(v.msg_withdrawn ?? '', v), replyTo: 'm' } },
        { do: 'wait', ms: 2500 },
      ],
    },
    {
      key: 'no',
      label: `Press "${v.btn_no}"`,
      actions: [
        ...intro,
        { do: 'say', text: `Ben presses “${v.btn_withdraw}” by mistake.` },
        { do: 'point', id: 'm', button: 1 },
        { do: 'click', id: 'm', button: 1, toast: v.ask_sure },
        { do: 'edit', id: 'm', patch: { buttons: yesNo } },
        { do: 'wait', ms: 900 },
        { do: 'say', text: `He presses “${v.btn_no}”: the two buttons come back and nothing changes.` },
        { do: 'point', id: 'm', button: 1 },
        { do: 'click', id: 'm', button: 1 },
        { do: 'edit', id: 'm', patch: { buttons: btns } },
        { do: 'wait', ms: 2500 },
      ],
    },
    {
      key: 'other',
      label: 'Someone else replies',
      actions: [
        ...intro,
        ...withdrawTo('Ben'),
        { do: 'say', text: 'Sara replies instead of Ben: only Ben’s reply counts, so nothing changes.' },
        { do: 'type', name: 'Sara', text: 'no it is fine', replyTo: 'ask' },
        { do: 'wait', ms: 1200 },
        { do: 'say', text: `Meanwhile anyone can still press “${v.btn_confirm}”: Lee does.` },
        { do: 'point', id: 'm', button: 0 },
        { do: 'click', id: 'm', button: 0, toast: 'Confirmed' },
        { do: 'edit', id: 'm', patch: { buttons: [] } },
        { do: 'typing', ms: 900 },
        { do: 'post', msg: { id: 'c', from: 'bot', name: 'QA Monitoring', html: sample(v.msg_confirmed ?? '', v, { name: 'Lee (@lee)' }), replyTo: 'm' } },
        { do: 'wait', ms: 2500 },
      ],
    },
    {
      key: 'reminder',
      label: 'Nobody presses',
      actions: [
        ...intro,
        { do: 'say', text: `Nobody presses a button. ${v.reminder_days || '?'} days later the bot reminds the group${v.tg_reminder === '1' ? '' : ' (reminders are off now)'}.` },
        { do: 'wait', ms: 1200 },
        { do: 'typing', ms: 1000 },
        { do: 'post', msg: { id: 'r', from: 'bot', name: 'QA Monitoring', html: sample(v.msg_reminder ?? '', v), replyTo: 'm' } },
        { do: 'wait', ms: 2500 },
      ],
    },
  ];
}

function Demo({ v, template, tags, start, onClose }: { v: TgSettings; template: string; tags: string; start: string; onClose: () => void }) {
  const all = useMemo(() => scripts(v, previewHtml(template, PH, tags)), [v, template, tags]);
  const [sc, setSc] = useState(all.find((x) => x.key === start)?.key ?? all[0]!.key);
  const [run, setRun] = useState(0); // bumps to replay
  const [speed, setSpeed] = useState(1);
  const [paused, setPaused] = useState(false);
  const [msgs, setMsgs] = useState<DMsg[]>([]);
  const [caption, setCaption] = useState('');
  const [typing, setTyping] = useState(false);
  const [composer, setComposer] = useState<{ name: string; text: string; replyTo: string } | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number; down: boolean } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [pos, setPos] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pausedRef = useRef(false);
  pausedRef.current = paused;
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const actions = all.find((x) => x.key === sc)!.actions;

  useEffect(() => {
    let alive = true;
    const sleep = async (ms: number) => {
      let left = ms;
      while (left > 0 && alive) {
        await new Promise((r) => setTimeout(r, 16));
        if (!pausedRef.current) left -= 16 * speedRef.current;
      }
    };
    const buttonXY = (id: string, b: number) => {
      const el = box.current?.querySelector<HTMLElement>(`[data-btn="${id}:${b}"]`);
      const root = box.current?.getBoundingClientRect();
      if (!el || !root) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left - root.left + r.width / 2, y: r.top - root.top + r.height / 2 };
    };
    (async () => {
      setMsgs([]);
      setCaption('');
      setTyping(false);
      setComposer(null);
      setToast(null);
      setCursor({ x: (box.current?.clientWidth ?? 600) - 70, y: (box.current?.clientHeight ?? 440) - 90, down: false });
      setPos(0);
      for (let k = 0; k < actions.length && alive; k++) {
        const a = actions[k]!;
        setPos(k + 1);
        if (a.do === 'say') setCaption(a.text);
        else if (a.do === 'wait') await sleep(a.ms);
        else if (a.do === 'typing') {
          setTyping(true);
          await sleep(a.ms);
          setTyping(false);
        } else if (a.do === 'post') {
          setMsgs((m) => [...m, a.msg]);
          await sleep(650);
        } else if (a.do === 'edit') {
          setMsgs((m) => m.map((x) => (x.id === a.id ? { ...x, ...a.patch } : x)));
          await sleep(400);
        } else if (a.do === 'point') {
          await sleep(250);
          const p = buttonXY(a.id, a.button);
          if (p) setCursor({ x: p.x - 2, y: p.y - 2, down: false });
          await sleep(1000);
        } else if (a.do === 'click') {
          setCursor((c) => (c ? { ...c, down: true } : c));
          await sleep(180);
          setCursor((c) => (c ? { ...c, down: false } : c));
          if (a.toast) {
            setToast(a.toast);
            setTimeout(() => alive && setToast(null), 1600 / speedRef.current);
          }
          await sleep(300);
        } else if (a.do === 'type') {
          setComposer({ name: a.name, text: '', replyTo: a.replyTo });
          setCursor((c) => (c ? { ...c, x: 60, y: (box.current?.clientHeight ?? 400) - 24 } : c));
          await sleep(700);
          for (let n = 1; n <= a.text.length && alive; n++) {
            setComposer({ name: a.name, text: a.text.slice(0, n), replyTo: a.replyTo });
            await sleep(75);
          }
          await sleep(500);
          setComposer(null);
          setMsgs((m) => [...m, { id: `u${k}`, from: 'user', name: a.name, html: esc(a.text), replyTo: a.replyTo }]);
          await sleep(600);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [actions, run]);


  const quote = (id?: string) => {
    const q = msgs.find((m) => m.id === id);
    if (!q) return null;
    const text = q.html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    return (
      <div className={cn('mb-1 border-l-2 pl-1.5 text-[11px]', q.from === 'bot' ? 'border-orange-400' : 'border-emerald-500')}>
        <div className={cn('font-semibold', q.from === 'bot' ? 'text-orange-600' : 'text-emerald-700')}>{q.name}</div>
        <div className="truncate text-slate-500">{text.slice(0, 70)}</div>
      </div>
    );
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
              onClick={() => {
                setSc(x.key);
                setRun((r) => r + 1);
                setPaused(false);
              }}
              className={cn('rounded-full border px-3 py-1', x.key === sc ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50')}
            >
              {x.label}
            </button>
          ))}
        </div>

        <div ref={box} className="tg-light relative h-[28rem] overflow-hidden rounded-xl bg-[#9db7d3]">
          <div className="absolute inset-x-0 top-0 z-10 flex items-center justify-between bg-white/95 px-3 py-2 text-xs shadow-sm">
            <span className="font-semibold text-slate-800">INR Internal</span>
            <span className="text-slate-500">{typing ? <span className="text-sky-600">QA Monitoring is typing…</span> : 'Topic · Crickex India'}</span>
          </div>
          <div ref={scroller} className="absolute inset-x-0 bottom-12 top-9 flex flex-col justify-end overflow-hidden px-3 pb-3">
            <div className="mx-auto mb-2 w-fit rounded-full bg-slate-700/40 px-2.5 py-0.5 text-[11px] text-white">Today</div>
            {msgs.map((m) => (
              <div key={m.id} className="demo-grow">
                <div className="min-h-0 overflow-hidden">
                  <div className="pt-2">
              {m.from === 'user' ? (
                <div className="demo-in ml-auto max-w-[75%] rounded-xl rounded-br-sm bg-[#e1f7cf] px-3 py-1.5 text-xs text-slate-800 shadow-sm">
                  <div className="font-semibold text-emerald-700">{m.name}</div>
                  {quote(m.replyTo)}
                  <div dangerouslySetInnerHTML={{ __html: m.html }} />
                </div>
              ) : (
                <div className="demo-in max-w-[85%]">
                  <div className="rounded-xl rounded-bl-sm bg-white px-3 py-1.5 text-xs text-slate-800 shadow-sm">
                    <div className="font-semibold text-orange-600">{m.name}</div>
                    {quote(m.replyTo)}
                    {m.head && <div className="font-semibold">{m.head}</div>}
                    <div
                      className={cn('whitespace-pre-wrap transition-colors duration-700', m.mistake && 'max-h-40 overflow-hidden', m.struck && 'text-slate-400 line-through')}
                      dangerouslySetInnerHTML={{ __html: m.html }}
                    />
                  </div>
                  {m.buttons && m.buttons.length > 0 && (
                    <div className="mt-1 grid gap-1" style={{ gridTemplateColumns: `repeat(${m.buttons.length}, minmax(0, 1fr))` }}>
                      {m.buttons.map((t, j) => (
                        <div key={`${t}${j}`} data-btn={`${m.id}:${j}`} className="demo-fade rounded-lg bg-white/70 py-1.5 text-center text-xs font-medium text-slate-800">
                          {t}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
                  </div>
                </div>
              </div>
            ))}
            <div className={cn('demo-typing', typing && 'on')}>
              <div className="min-h-0 overflow-hidden">
                <div className="pt-2">
                  <div className="w-fit rounded-xl rounded-bl-sm bg-white px-3 py-2 shadow-sm">
                    <span className="demo-dots inline-flex gap-1">
                      <i />
                      <i />
                      <i />
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
          {/* Message box at the bottom, as in Telegram. */}
          <div className="absolute inset-x-0 bottom-0 border-t border-slate-200 bg-white px-3 py-2 text-xs">
            {composer && (
              <div className="mb-1 border-l-2 border-sky-500 pl-1.5 text-[11px] text-slate-500">
                Reply to <b className="text-sky-700">QA Monitoring</b> · {composer.name} is writing
              </div>
            )}
            <div className="flex items-center gap-2">
              <span className={cn('flex-1 truncate', composer?.text ? 'text-slate-800' : 'text-slate-400')}>
                {composer?.text || 'Write a message…'}
                {composer && <span className="demo-caret ml-px inline-block h-3.5 w-px translate-y-0.5 bg-slate-800" />}
              </span>
              <span className={cn('rounded-full px-2 py-0.5 text-[11px]', composer?.text ? 'bg-sky-500 text-white' : 'bg-slate-100 text-slate-400')}>Send</span>
            </div>
          </div>
          {toast && <div className="demo-pop absolute left-1/2 top-12 z-20 -translate-x-1/2 rounded-lg bg-slate-900/85 px-3 py-1.5 text-xs text-white shadow">{toast}</div>}
          {cursor && (
            <div
              className="pointer-events-none absolute left-0 top-0 z-30 will-change-transform"
              style={{ transform: `translate(${cursor.x}px, ${cursor.y}px)`, transition: 'transform 850ms cubic-bezier(.45,.05,.25,1)' }}
            >
              {cursor.down && <span className="demo-ripple absolute -left-4 -top-4 size-8 rounded-full bg-sky-400/50" />}
              <svg width="20" height="22" viewBox="0 0 20 22" className="drop-shadow transition-transform duration-150 ease-out" style={{ transform: cursor.down ? 'scale(.8)' : 'scale(1)', transformOrigin: '2px 1px' }}>
                <path d="M2 1 L2 18 L6.5 13.8 L9.6 20.5 L12.6 19.1 L9.6 12.6 L15.5 12.6 Z" fill="#fff" stroke="#0f172a" strokeWidth="1.5" strokeLinejoin="round" />
              </svg>
            </div>
          )}
        </div>

        <div className="flex min-h-[3rem] items-start gap-2 rounded-lg bg-brand-50 px-3 py-2 text-sm text-brand-800">{caption || '…'}</div>
        <div className="flex items-center gap-2">
          <Button onClick={() => setPaused(!paused)}>
            {paused ? <Play className="size-4" /> : <Pause className="size-4" />} {paused ? 'Play' : 'Pause'}
          </Button>
          <Button
            onClick={() => {
              setRun((r) => r + 1);
              setPaused(false);
            }}
          >
            <RotateCcw className="size-4" /> Replay
          </Button>
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200">
            <div className="h-full bg-brand-600 transition-all" style={{ width: `${(pos / actions.length) * 100}%` }} />
          </div>
          <select className="h-9 rounded-lg border border-slate-300 bg-white px-2 text-sm" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label="Speed">
            {[0.75, 1, 1.5, 2].map((x) => (
              <option key={x} value={x}>
                {x}×
              </option>
            ))}
          </select>
        </div>
      </div>
      <style>{`
        .demo-pop { animation: demoPop .35s cubic-bezier(.2,.8,.2,1) both }
        @keyframes demoPop { from { opacity: 0; transform: translateY(6px) scale(.98) } to { opacity: 1; transform: none } }
        .demo-grow { display: grid; grid-template-rows: 1fr; animation: demoGrow .45s cubic-bezier(.2,.8,.2,1) both }
        @keyframes demoGrow { from { grid-template-rows: 0fr } to { grid-template-rows: 1fr } }
        .demo-in { animation: demoIn .45s cubic-bezier(.2,.8,.2,1) both }
        @keyframes demoIn { from { opacity: 0; transform: translateY(10px) scale(.97) } to { opacity: 1; transform: none } }
        .demo-fade { animation: demoFade .3s ease-out both } @keyframes demoFade { from { opacity: 0 } to { opacity: 1 } }
        .demo-typing { display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows .35s cubic-bezier(.2,.8,.2,1), opacity .25s }
        .demo-typing.on { grid-template-rows: 1fr; opacity: 1 }
        .demo-dots i { width: 6px; height: 6px; border-radius: 9999px; background: #94a3b8; animation: demoDot 1s infinite }
        .demo-dots i:nth-child(2) { animation-delay: .15s } .demo-dots i:nth-child(3) { animation-delay: .3s }
        @keyframes demoDot { 0%, 80%, 100% { opacity: .3; transform: translateY(0) } 40% { opacity: 1; transform: translateY(-3px) } }
        .demo-caret { animation: demoCaret 1s steps(1) infinite } @keyframes demoCaret { 50% { opacity: 0 } }
        .demo-ripple { animation: demoRipple .45s ease-out both } @keyframes demoRipple { from { transform: scale(.3); opacity: .9 } to { transform: scale(1.6); opacity: 0 } }
        @media (prefers-reduced-motion: reduce) { .demo-pop, .demo-ripple, .demo-grow, .demo-in, .demo-fade { animation: none } }
      `}</style>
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
