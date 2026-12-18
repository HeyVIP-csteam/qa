/** Page background: moving picture, still picture or none. Remembered per browser (default: moving). */
export type BgMode = 'video' | 'still' | 'off';
const KEY = 'icx-qa-bg';
export const BG_EVENT = 'icx-bg-change';

export function storedBg(): BgMode {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'still' || v === 'off' ? v : 'video';
  } catch {
    return 'video';
  }
}

/** The person chose "Moving" themselves (then it moves even when the computer asks for less motion). */
export function chosenMoving(): boolean {
  try {
    return localStorage.getItem(KEY) === 'video';
  } catch {
    return false;
  }
}

export function setBg(m: BgMode) {
  try {
    localStorage.setItem(KEY, m);
  } catch {
    /* private mode: lasts for this page only */
  }
  window.dispatchEvent(new CustomEvent(BG_EVENT, { detail: m }));
}
