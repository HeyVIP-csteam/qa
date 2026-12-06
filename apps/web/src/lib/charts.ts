/**
 * Chart colours (validated with the dataviz palette validator):
 *  - SEVERITY: an ordinal one-hue ramp (darkest = most severe). Passes --ordinal on #ffffff.
 *    Status colours are reserved for state, so severity uses a ramp instead.
 *  - ACCENT: the single-series hue for lines and ranked bars.
 */
export const ACCENT = '#257de0';
export const ACCENT_TRACK = '#cce3fd';
export const SEVERITY_COLORS = {
  critical: '#0e3d7e',
  major: '#1b64be',
  minor: '#338ced',
  ofi: '#84b9f3',
} as const;
export const INK = '#191919';
export const INK_2 = '#666666';
export const GRID = '#e7e7e7';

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
