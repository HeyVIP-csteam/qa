import { Bell, Plug, SlidersHorizontal } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/cn';
import { IcxConnection } from './IcxConnection';
import { Notifications } from './Notifications';
import { Settings } from './Settings';

/** Settings in one place: General (QA rules, limits, translation), ICX Connection and Notifications, as tabs. */
const TABS = [
  { key: 'general', label: 'General', icon: SlidersHorizontal, anyOf: ['settings.usage_limits', 'settings.qa_thresholds'] as const },
  { key: 'icx', label: 'ICX Connection', icon: Plug, anyOf: ['integrations.manage'] as const },
  { key: 'notifications', label: 'TG & GSheet', icon: Bell, anyOf: ['integrations.manage'] as const },
];

export function SettingsHub() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tabs = TABS.filter((t) => can(...t.anyOf));
  const current = tabs.find((t) => t.key === params.get('tab')) ?? tabs[0];
  if (!current) return null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b border-slate-200 bg-white px-4 pt-5 sm:px-6 xl:px-8 xl:pt-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Settings</h1>
        <p className="mt-0.5 text-sm text-slate-500">Every change is recorded in the activity log.</p>
        <nav className="-mb-px mt-4 flex gap-1 overflow-x-auto" aria-label="Settings sections">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setParams({ tab: t.key }, { replace: true })}
              aria-current={t.key === current.key ? 'page' : undefined}
              className={cn(
                'flex shrink-0 items-center gap-2 rounded-t-lg border border-b-0 px-4 py-2 text-sm font-medium transition-colors',
                t.key === current.key ? 'border-slate-200 bg-slate-50 text-brand-700 shadow-[inset_0_2px_0_0] shadow-brand-600' : 'border-transparent text-slate-600 hover:text-slate-900',
              )}
            >
              <t.icon className="size-4" />
              {t.label}
            </button>
          ))}
        </nav>
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto bg-slate-50">
        {current.key === 'general' && <Settings embedded />}
        {current.key === 'icx' && <IcxConnection />}
        {current.key === 'notifications' && <Notifications />}
      </div>
    </div>
  );
}
