import { AlertTriangle, PauseCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type UsageAlert } from '../lib/api';
import { cn } from '../lib/cn';

const REFRESH_MS = 5 * 60 * 1000;

function localTime(iso: string) {
  if (!iso) return '';
  return new Date(iso).toLocaleString(undefined, { hour: '2-digit', minute: '2-digit', month: 'short', day: 'numeric' });
}

/**
 * Shown on every page when a free allowance is close to its limit (yellow) or paused (red).
 * The app never switches to a paid service; this banner is how users learn a feature is paused.
 */
export function UsageBanner() {
  const [alerts, setAlerts] = useState<UsageAlert[]>([]);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api<{ alerts: UsageAlert[] }>('/usage/banner', { quiet: true })
        .then((r) => alive && setAlerts(r.alerts))
        .catch(() => alive && setAlerts([]));
    void load();
    const t = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  if (alerts.length === 0) return null;
  return (
    <div className="space-y-px">
      {alerts.map((a) => {
        const paused = a.state === 'paused';
        const Icon = paused ? PauseCircle : AlertTriangle;
        return (
          <div
            key={a.metric}
            role="status"
            className={cn(
              'flex items-center gap-2 px-6 py-2 text-sm',
              paused ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900',
            )}
          >
            <Icon className="size-4 shrink-0" aria-hidden />
            {paused ? (
              <span>
                <strong>{a.label}</strong>: today&apos;s free allowance is used up. This feature is paused and resumes{' '}
                {localTime(a.resetsAt)}. No paid service will be used.
              </span>
            ) : (
              <span>
                <strong>{a.label}</strong>: {a.percent}% of the configured free-tier limit used.
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
