import { Moon, Sun } from 'lucide-react';
import { useState } from 'react';
import { applyTheme, storedTheme, type Theme } from '../lib/theme';
import { cn } from '../lib/cn';

/** Two-option switch: Light | Dark. */
export function ThemeToggle({ className }: { className?: string }) {
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const pick = (t: Theme) => {
    applyTheme(t);
    setTheme(t);
  };
  return (
    <div role="group" aria-label="Theme" className={cn('mt-2 grid grid-cols-1 gap-1 rounded-lg border border-slate-200 p-1 xl:grid-cols-2', className)}>
      {(
        [
          ['light', Sun, 'Light'],
          ['dark', Moon, 'Dark'],
        ] as const
      ).map(([t, Icon, label]) => (
        <button
          key={t}
          type="button"
          aria-pressed={theme === t}
          title={label}
          onClick={() => pick(t)}
          className={cn(
            'flex items-center justify-center gap-1.5 rounded-md py-1 text-xs font-medium',
            theme === t ? 'bg-brand-50 text-brand-700' : 'text-slate-500 hover:text-slate-800',
          )}
        >
          <Icon className="size-3.5" aria-hidden /> <span className="hidden xl:inline">{label}</span>
        </button>
      ))}
    </div>
  );
}
