import type { Permission } from '@icx/shared';
import {
  BarChart3,
  FileText,
  Gauge,
  History,
  KeyRound,
  LayoutDashboard,
  LogOut,
  MessagesSquare,
  Settings,
  ShieldCheck,
  Plug,
  Users,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router';
import { ROLE_LABELS, useAuth } from '../lib/auth';
import { cn } from '../lib/cn';
import { ThemeToggle } from './ThemeToggle';
import { UsageBanner } from './UsageBanner';

interface NavItem {
  to: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  /** Shown when the user has ANY of these permissions. */
  anyOf: Permission[];
}

export const NAV: NavItem[] = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, anyOf: ['dashboard.view', 'dashboard.view_summary_only'] },
  { to: '/monitoring', label: 'Chat Monitoring', icon: MessagesSquare, anyOf: ['chats.view'] },
  { to: '/sop', label: 'SOP Management', icon: FileText, anyOf: ['sop.manage_documents', 'sop.manage_rules', 'sop.approve_rules'] },
  { to: '/reports', label: 'QA Reports', icon: BarChart3, anyOf: ['reports.view'] },
  { to: '/agents', label: 'Agents & Teams', icon: Users, anyOf: ['agents.manage', 'chats.view', 'dashboard.view'] },
];

export const ADMIN_NAV: NavItem[] = [
  { to: '/admin/users', label: 'Users & Roles', icon: ShieldCheck, anyOf: ['users.manage'] },
  { to: '/admin/permissions', label: 'Permissions', icon: KeyRound, anyOf: ['permissions.manage'] },
  { to: '/admin/audit-logs', label: 'Activity Logs', icon: History, anyOf: ['audit.view'] },
  { to: '/admin/icx', label: 'ICX Connection', icon: Plug, anyOf: ['integrations.manage'] },
  { to: '/admin/usage', label: 'Free-tier Usage', icon: Gauge, anyOf: ['usage.view'] },
  { to: '/admin/settings', label: 'Settings', icon: Settings, anyOf: ['settings.usage_limits', 'settings.qa_thresholds'] },
];

function NavGroup({ items }: { items: NavItem[] }) {
  return (
    <ul className="space-y-1.5">
      {items.map(({ to, label, icon: Icon }) => (
        <li key={to}>
          <NavLink
            to={to}
            title={label}
            className={({ isActive }) =>
              cn(
                'flex items-center justify-center gap-3 rounded-lg border px-2 py-2 text-sm font-medium transition-colors xl:justify-start xl:px-3',
                isActive
                  ? 'border-brand-500 bg-brand-50 text-brand-700'
                  : 'border-slate-200 text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900',
              )
            }
          >
            <Icon className="size-4 shrink-0" />
            <span className="hidden truncate xl:inline">{label}</span>
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

/** Signed-in layout. Redirects to /login when there is no session. */
export function AppShell() {
  const { user, loading, can, signOut } = useAuth();
  const location = useLocation();

  if (loading) return <div className="grid h-screen place-items-center text-sm text-slate-400">Loading…</div>;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;

  const main = NAV.filter((n) => can(...n.anyOf));
  const admin = ADMIN_NAV.filter((n) => can(...n.anyOf));

  return (
    <div className="flex h-screen">
      {/* Narrow screens (under 1280 px): the menu shows icons only, so the pages keep their room. */}
      <aside className="flex w-16 shrink-0 flex-col border-r border-slate-200 bg-white xl:w-60">
        <div className="flex h-14 items-center justify-center gap-2 border-b border-slate-200 px-2 xl:justify-start xl:px-5">
          <div className="grid size-7 shrink-0 place-items-center rounded-md bg-brand-600 text-xs font-bold text-white">QA</div>
          <span className="hidden text-sm font-semibold tracking-tight xl:inline">ICX QA System</span>
        </div>
        <nav className="flex-1 space-y-6 overflow-y-auto p-2 xl:p-3">
          <NavGroup items={main} />
          {admin.length > 0 && (
            <div>
              <p className="hidden px-3 pb-1 text-xs font-medium uppercase tracking-wide text-slate-400 xl:block">Administration</p>
              <hr className="mb-3 border-slate-200 xl:hidden" />
              <NavGroup items={admin} />
            </div>
          )}
        </nav>
        <div className="border-t border-slate-200 p-2 xl:p-3">
          <Link to="/account" title={`${user.name} · ${ROLE_LABELS[user.role]}`} className="block rounded-md px-1 py-2 text-center hover:bg-slate-100 xl:px-3 xl:text-left">
            <div className="truncate text-sm font-medium">
              <span className="xl:hidden">{user.name.slice(0, 2)}</span>
              <span className="hidden xl:inline">{user.name}</span>
            </div>
            <div className="hidden truncate text-xs text-slate-500 xl:block">{ROLE_LABELS[user.role]}</div>
          </Link>
          <ThemeToggle />
          <div className="mt-1 flex items-center justify-center px-1 xl:justify-between xl:px-3">
            <Link to="/system" className="hidden text-xs text-slate-400 hover:text-slate-600 xl:inline">
              System status
            </Link>
            <button onClick={() => void signOut()} title="Sign out" className="flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800">
              <LogOut className="size-3.5" /> <span className="hidden xl:inline">Sign out</span>
            </button>
          </div>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <UsageBanner />
        <main className="flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

/** Wraps a page that needs a permission; shows a clear message instead of a broken page. */
export function RequirePermission({ anyOf, children }: { anyOf: Permission[]; children: React.ReactNode }) {
  const { can } = useAuth();
  if (!can(...anyOf)) {
    return (
      <div className="p-8">
        <div className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-600">
          Your role does not have access to this page. Ask an administrator if you need it.
        </div>
      </div>
    );
  }
  return <>{children}</>;
}
