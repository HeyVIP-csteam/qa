import { Activity, CalendarDays, Check, ChevronDown, Image as ImageIcon, LogOut, Moon, Sun, UserRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { ROLE_LABELS, useAuth } from '../lib/auth';
import { cn } from '../lib/cn';
import { applyTheme, storedTheme, type Theme } from '../lib/theme';
import { setBg, storedBg, type BgMode } from '../lib/background';

/** Time zones for the clock in the top bar (days in the reports are always GMT+8). */
const ZONES = [
  { id: 'Asia/Taipei', label: 'GMT+8', name: 'Taipei' },
  { id: 'Asia/Kolkata', label: 'GMT+5:30', name: 'India' },
  { id: 'Asia/Karachi', label: 'GMT+5', name: 'Pakistan' },
  { id: 'UTC', label: 'UTC', name: 'UTC' },
] as const;
const ZONE_KEY = 'clock-zone';

function readZone(): string {
  try {
    const z = localStorage.getItem(ZONE_KEY);
    if (z && ZONES.some((x) => x.id === z)) return z;
  } catch {
    /* storage unavailable */
  }
  return 'Asia/Taipei';
}

function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** Top bar on every page: date, clock with time zone, light / dark switch and the account menu. */
export function TopBar({ left }: { left?: React.ReactNode }) {
  const now = useNow();
  const [zone, setZone] = useState(readZone);
  const pickZone = (z: string) => {
    setZone(z);
    try {
      localStorage.setItem(ZONE_KEY, z);
    } catch {
      /* storage unavailable */
    }
  };
  const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: zone }).format(now);
  const date = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'long', year: 'numeric', timeZone: zone }).format(now);
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: zone }).format(now);

  return (
    <header className="relative z-30 flex h-16 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-4 sm:px-6">
      <div className="flex min-w-0 items-center gap-3">{left}</div>
      <div className="ml-auto flex items-center gap-2 sm:gap-3">
        {/* Date */}
        <div className="hidden items-center gap-2.5 rounded-xl border border-slate-200 bg-white py-1.5 pr-3.5 pl-1.5 md:flex">
          <span className="grid size-8 place-items-center rounded-lg bg-brand-50 text-brand-600">
            <CalendarDays className="size-4" aria-hidden />
          </span>
          <span className="leading-tight">
            <span className="block text-[11px] font-medium text-slate-500">{weekday}</span>
            <span className="block text-sm font-semibold text-slate-900">{date}</span>
          </span>
        </div>

        {/* Time zone + clock */}
        <div className="flex items-center rounded-xl border border-slate-200 bg-white">
          <ZonePicker zone={zone} now={now} onPick={pickZone} />
          <span className="px-3.5 font-semibold text-slate-900 tabular-nums sm:text-lg" aria-label={`Time ${time}`}>
            {time}
          </span>
        </div>

        <AutoReading />
        <ThemeButton />
        <AccountMenu />
      </div>
    </header>
  );
}

/** "Auto reading ON / OFF": whether ICX chats are read automatically. Opens ICX Connection. */
function AutoReading() {
  const { can } = useAuth();
  const allowed = can('integrations.manage');
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    if (!allowed) return;
    let alive = true;
    const load = () =>
      api<{ config: { enabled: boolean } }>('/icx/config').then(
        (r) => alive && setOn(r.config.enabled),
        () => undefined,
      );
    void load();
    const t = setInterval(load, 120_000);
    window.addEventListener('icx-config-changed', load);
    return () => {
      alive = false;
      clearInterval(t);
      window.removeEventListener('icx-config-changed', load);
    };
  }, [allowed]);
  if (!allowed || on === null) return null;
  return (
    <Link
      to="/admin/settings?tab=icx"
      title={on ? 'ICX chats are read automatically. Open ICX Connection to change it.' : 'Automatic reading is off: chats are read only with Sync now. Open ICX Connection to change it.'}
      className={cn(
        'flex h-11 items-center gap-2 rounded-xl border px-3 text-xs font-semibold',
        on ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100' : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50',
      )}
    >
      <span className="relative flex size-2.5">
        {on && <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60 motion-reduce:hidden" />}
        <span className={cn('relative inline-flex size-2.5 rounded-full', on ? 'bg-emerald-500' : 'bg-slate-400')} />
      </span>
      <span className="hidden sm:inline">Auto reading</span>
      <span className={cn('rounded-md px-1.5 py-0.5 text-[11px]', on ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-600')}>{on ? 'ON' : 'OFF'}</span>
    </Link>
  );
}

/** Time zone of the clock: a menu in the same style as the account menu, with the time in each zone. */
function ZonePicker({ zone, now, onPick }: { zone: string; now: Date; onPick: (z: string) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  const current = ZONES.find((z) => z.id === zone) ?? ZONES[0];
  const hm = (id: string) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: id }).format(now);
  return (
    <div className="relative h-11 border-r border-slate-200" ref={box}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="Time zone of the clock"
        className={cn('flex h-full items-center gap-1.5 rounded-l-xl px-3 text-xs font-semibold text-slate-600 hover:bg-slate-50', open && 'bg-slate-50 text-slate-900')}
      >
        {current.label} · {current.name}
        <ChevronDown className={cn('size-3.5 text-slate-400 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <ul role="listbox" aria-label="Time zone" className="absolute left-0 z-50 mt-2 w-60 overflow-hidden rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
          {ZONES.map((z) => {
            const active = z.id === zone;
            return (
              <li key={z.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    onPick(z.id);
                    setOpen(false);
                  }}
                  className={cn('flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm', active ? 'bg-brand-50 text-brand-700' : 'text-slate-700 hover:bg-slate-100')}
                >
                  <span className={cn('w-16 shrink-0 text-xs font-semibold', active ? 'text-brand-700' : 'text-slate-500')}>{z.label}</span>
                  <span className="flex-1 font-medium">{z.name}</span>
                  <span className="text-xs text-slate-500 tabular-nums">{hm(z.id)}</span>
                  <Check className={cn('size-4', active ? 'text-brand-600' : 'invisible')} aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function ThemeButton() {
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const next: Theme = theme === 'dark' ? 'light' : 'dark';
  return (
    <button
      type="button"
      onClick={() => {
        applyTheme(next);
        setTheme(next);
      }}
      className="grid size-11 place-items-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
      aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
    >
      {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
    </button>
  );
}

/** Background picture: moving, still or none (this browser only). */
function BackgroundChoice() {
  const [mode, setMode] = useState<BgMode>(storedBg);
  const opts: { key: BgMode; label: string }[] = [
    { key: 'video', label: 'Moving' },
    { key: 'still', label: 'Still' },
    { key: 'off', label: 'Off' },
  ];
  return (
    <div className="border-b border-slate-200 px-4 py-3">
      <div className="mb-1.5 flex items-center gap-2 text-xs font-medium text-slate-500">
        <ImageIcon className="size-3.5" aria-hidden /> Background
      </div>
      <div className="grid grid-cols-3 gap-1 rounded-lg border border-slate-200 p-0.5" role="radiogroup" aria-label="Background">
        {opts.map((o) => (
          <button
            key={o.key}
            type="button"
            role="radio"
            aria-checked={mode === o.key}
            onClick={() => {
              setMode(o.key);
              setBg(o.key);
            }}
            className={cn('rounded-md py-1.5 text-xs font-medium transition-colors', mode === o.key ? 'bg-brand-600 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900')}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function AccountMenu() {
  const { user, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  if (!user) return null;
  const initials = (user.name || user.email)
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');

  return (
    <div className="relative" ref={box}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        className={cn(
          'flex h-11 items-center gap-2.5 rounded-xl border bg-white py-1 pr-2.5 pl-1.5 hover:bg-slate-50',
          open ? 'border-brand-500 ring-2 ring-brand-100' : 'border-slate-200 hover:border-slate-300',
        )}
      >
        <span className="grid size-8 place-items-center rounded-lg bg-brand-600 text-xs font-bold text-white">{initials}</span>
        <span className="hidden max-w-52 text-left leading-tight lg:block">
          <span className="block truncate text-sm font-semibold text-slate-900">{user.email}</span>
          <span className="block text-[11px] font-medium text-brand-700">{ROLE_LABELS[user.role]}</span>
        </span>
        <ChevronDown className={cn('size-4 text-slate-400 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-50 mt-2 w-64 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
          <div className="border-b border-slate-200 px-4 py-3">
            <div className="truncate text-sm font-semibold text-slate-900">{user.name}</div>
            <div className="truncate text-xs text-slate-500">{user.email}</div>
            <div className="mt-1 text-xs font-medium text-brand-700">{ROLE_LABELS[user.role]}</div>
          </div>
          <BackgroundChoice />
          <div className="p-1.5">
            <Link role="menuitem" to="/account" onClick={() => setOpen(false)} className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-slate-700 hover:bg-slate-100">
              <UserRound className="size-4 text-slate-500" /> My account
            </Link>
            <Link role="menuitem" to="/system" onClick={() => setOpen(false)} className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-slate-700 hover:bg-slate-100">
              <Activity className="size-4 text-slate-500" /> System status
            </Link>
            <button
              role="menuitem"
              type="button"
              onClick={() => void signOut()}
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-red-600 hover:bg-red-50"
            >
              <LogOut className="size-4" /> Sign out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
