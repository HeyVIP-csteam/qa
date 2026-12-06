/** Light / dark theme: a class on <html>, remembered per browser (falls back to light if storage is blocked). */
export type Theme = 'light' | 'dark';
const KEY = 'icx-qa-theme';

export function storedTheme(): Theme {
  try {
    return localStorage.getItem(KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function applyTheme(t: Theme, remember = true) {
  document.documentElement.classList.toggle('dark', t === 'dark');
  if (remember) {
    try {
      localStorage.setItem(KEY, t);
    } catch {
      /* private mode: the choice lasts for this page only */
    }
  }
}
