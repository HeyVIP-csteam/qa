import {
  BarChart3,
  ClipboardCheck,
  FileText,
  Gauge,
  LayoutDashboard,
  MessagesSquare,
  Settings,
  ShieldCheck,
  Upload,
  Users,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { NavLink, Outlet } from 'react-router';
import { cn } from '../lib/cn';
import { UsageBanner } from './UsageBanner';

interface NavItem {
  to: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
}

// Role-based filtering of this list arrives with authentication (milestone 3).
const NAV: NavItem[] = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/monitoring', label: 'Chat Monitoring', icon: MessagesSquare },
  { to: '/review', label: 'Review Queue', icon: ClipboardCheck },
  { to: '/imports', label: 'Chat Import', icon: Upload },
  { to: '/sop', label: 'SOP Management', icon: FileText },
  { to: '/reports', label: 'QA Reports', icon: BarChart3 },
  { to: '/agents', label: 'Agents & Teams', icon: Users },
];

const ADMIN_NAV: NavItem[] = [
  { to: '/admin/users', label: 'Users & Roles', icon: ShieldCheck },
  { to: '/admin/usage', label: 'Free-tier Usage', icon: Gauge },
  { to: '/admin/settings', label: 'Settings', icon: Settings },
];

function NavGroup({ items }: { items: NavItem[] }) {
  return (
    <ul className="space-y-0.5">
      {items.map(({ to, label, icon: Icon }) => (
        <li key={to}>
          <NavLink
            to={to}
            className={({ isActive }) =>
              cn(
                'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                isActive ? 'bg-brand-50 text-brand-700' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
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

export function AppShell() {
  return (
    <div className="flex h-screen">
      <aside className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="flex h-14 items-center gap-2 border-b border-slate-200 px-5">
          <div className="grid size-7 place-items-center rounded-md bg-brand-600 text-xs font-bold text-white">QA</div>
          <span className="text-sm font-semibold tracking-tight">ICX QA Intelligence</span>
        </div>
        <nav className="flex-1 space-y-6 overflow-y-auto p-3">
          <NavGroup items={NAV} />
          <div>
            <p className="px-3 pb-1 text-xs font-medium uppercase tracking-wide text-slate-400">Administration</p>
            <NavGroup items={ADMIN_NAV} />
          </div>
        </nav>
        <NavLink to="/system" className="border-t border-slate-200 px-5 py-3 text-xs text-slate-400 hover:text-slate-600">
          System status
        </NavLink>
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
