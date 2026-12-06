/**
 * Chart colours (validated with the dataviz palette validator):
 *  - SEVERITY: an ordinal one-hue ramp, most severe = strongest contrast. Passes --ordinal on both surfaces.
 *    Status colours are reserved for state, so severity uses a ramp instead.
 *  - ACCENT: the single-series hue for lines and ranked bars.
 */
// Values are CSS variables defined in index.css, so charts follow the light / dark theme.
export const ACCENT = 'var(--chart-accent)';
export const ACCENT_TRACK = 'var(--chart-track)';
export const SEVERITY_COLORS = {
  critical: 'var(--sev-critical)',
  major: 'var(--sev-major)',
  minor: 'var(--sev-minor)',
  ofi: 'var(--sev-ofi)',
} as const;
export const INK = 'var(--chart-ink)';
export const INK_2 = 'var(--chart-ink-2)';
export const GRID = 'var(--chart-grid)';
export const CHART_SURFACE = 'var(--chart-surface)';

/** Status colours: only for state, always paired with an icon and a label. */
export const STATUS = { good: '#0aac23', warning: '#fbb315', serious: '#f18a59', critical: '#dc3c3d' } as const;

export const fmtInt = (n: number) => new Intl.NumberFormat('en-US', { notation: n >= 100_000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(n);
export const fmtPct = (r: number | null | undefined, digits = 1) => (r === null || r === undefined ? '—' : `${(r * 100).toFixed(digits)}%`);
export const fmtScore = (s: number | null | undefined) => (s === null || s === undefined ? '—' : s.toFixed(1));
export const fmtDay = (iso: string) => {
  const [, m, d] = iso.split('-');
  return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1]} ${Number(d)}`;
};
export const fmtBytes = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : b >= 1024 ** 2 ? `${(b / 1024 ** 2).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);
