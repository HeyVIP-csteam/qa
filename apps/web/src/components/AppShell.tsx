import type { Permission } from '@icx/shared';
import {
  Menu,
  X,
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
import { useEffect, useState, type ComponentType } from 'react';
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
            className={({ isActive }) =>
              cn(
                'flex items-center gap-3 rounded-lg border px-3 py-2 text-sm font-medium transition-colors',
                isActive
                  ? 'border-brand-500 bg-brand-50 text-brand-700'
                  : 'border-slate-200 text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900',
              )
            }
          >
            <Icon className="size-4" />
            {label}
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
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [location.pathname]); // close the folded menu after choosing a page

  if (loading) return <div className="grid h-screen place-items-center text-sm text-slate-400">Loading…</div>;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;

  const main = NAV.filter((n) => can(...n.anyOf));
  const admin = ADMIN_NAV.filter((n) => can(...n.anyOf));

  const sidebar = (
    <>
      <div className="flex h-14 items-center gap-2 border-b border-slate-200 px-5">
        <div className="grid size-7 place-items-center rounded-md bg-brand-600 text-xs font-bold text-white">QA</div>
        <span className="text-sm font-semibold tracking-tight">ICX QA System</span>
      </div>
      <nav className="flex-1 space-y-6 overflow-y-auto p-3">
        <NavGroup items={main} />
        {admin.length > 0 && (
          <div>
            <p className="px-3 pb-1 text-xs font-medium uppercase tracking-wide text-slate-400">Administration</p>
            <NavGroup items={admin} />
          </div>
        )}
      </nav>
      <div className="border-t border-slate-200 p-3">
        <Link to="/account" className="block rounded-md px-3 py-2 hover:bg-slate-100">
          <div className="truncate text-sm font-medium">{user.name}</div>
          <div className="truncate text-xs text-slate-500">{ROLE_LABELS[user.role]}</div>
        </Link>
        <ThemeToggle />
        <div className="mt-1 flex items-center justify-between px-3">
          <Link to="/system" className="text-xs text-slate-400 hover:text-slate-600">
            System status
          </Link>
          <button onClick={() => void signOut()} className="flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800">
            <LogOut className="size-3.5" /> Sign out
          </button>
        </div>
      </div>
    </>
  );

  return (
    <div className="flex h-screen">
      {/* Wide screens (1280 px and more): the full menu is always shown. */}
      <aside className="hidden w-60 shrink-0 flex-col border-r border-slate-200 bg-white xl:flex">{sidebar}</aside>
      {/* Narrower screens: the menu is folded away and opens from the ☰ button. */}
      {menuOpen && (
        <div className="fixed inset-0 z-50 xl:hidden" role="dialog" aria-label="Menu">
          <button type="button" aria-label="Close the menu" className="absolute inset-0 bg-slate-900/30" onClick={() => setMenuOpen(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-64 flex-col border-r border-slate-200 bg-white shadow-2xl">
            <button type="button" aria-label="Close the menu" onClick={() => setMenuOpen(false)} className="absolute right-2 top-3 rounded-md p-1.5 text-slate-500 hover:bg-slate-100">
              <X className="size-4" />
            </button>
            {sidebar}
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-3 xl:hidden">
          <button type="button" aria-label="Open the menu" onClick={() => setMenuOpen(true)} className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100">
            <Menu className="size-5" />
          </button>
          <div className="grid size-6 place-items-center rounded-md bg-brand-600 text-[10px] font-bold text-white">QA</div>
          <span className="text-sm font-semibold tracking-tight">ICX QA System</span>
        </div>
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
