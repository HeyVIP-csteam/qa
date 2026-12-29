import { useEffect, useRef, useState } from 'react';
import { BG_EVENT, BG_PAUSE_EVENT, bgPaused, chosenMoving, storedBg, type BgMode } from '../lib/background';

// Resolved once at start (the site's root; also right for a copy of the site served from a sub-folder).
const at = (f: string) => new URL(`${import.meta.env.BASE_URL}bg/${f}`, window.location.href).href;
const SRC = {
  light: { video: at('sun.mp4'), still: at('sun.jpg') },
  dark: { video: at('moon.mp4'), still: at('moon.jpg') },
};

const isDark = () => document.documentElement.classList.contains('dark');
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/**
 * The picture behind the whole app: sunrise castle in light mode, night city in dark mode, under a veil
 * so text stays easy to read. Pauses while the tab is hidden; a still picture when the computer asks for
 * less motion; can be switched off (account menu → Background).
 */
/** soft: a lighter veil (sign-in page: only one card to read). */
export function Background({ soft = false }: { soft?: boolean } = {}) {
  const [mode, setMode] = useState<BgMode>(storedBg);
  const [chosen, setChosen] = useState(chosenMoving);
  const [dark, setDark] = useState(isDark);
  const [paused, setPaused] = useState(bgPaused);
  useEffect(() => {
    const on = () => setPaused(bgPaused());
    window.addEventListener(BG_PAUSE_EVENT, on);
    return () => window.removeEventListener(BG_PAUSE_EVENT, on);
  }, []);
  const [blob, setBlob] = useState<Record<string, string>>({});
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const onMode = (e: Event) => {
      setMode((e as CustomEvent<BgMode>).detail);
      setChosen(chosenMoving());
    };
    window.addEventListener(BG_EVENT, onMode);
    const mo = new MutationObserver(() => setDark(isDark()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => {
      window.removeEventListener(BG_EVENT, onMode);
      mo.disconnect();
    };
  }, []);

  // The rest of the page lets the picture show through only while there is one.
  useEffect(() => {
    document.documentElement.classList.toggle('has-bg', mode !== 'off');
    return () => document.documentElement.classList.remove('has-bg');
  }, [mode]);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const sync = () => (document.hidden ? v.pause() : void v.play().catch(() => undefined));
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, [mode, dark, blob, chosen]);

  // In the preview copy the video is read into memory first (its host does not stream video files).
  const want = dark ? SRC.dark.video : SRC.light.video;
  useEffect(() => {
    if (import.meta.env.VITE_DEMO !== '1' || blob[want]) return;
    let gone = false;
    fetch(want)
      .then((r) => r.blob())
      .then((b) => !gone && setBlob((m) => ({ ...m, [want]: URL.createObjectURL(b) })))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [want, blob]);

  if (mode === 'off') return null;
  const src = dark ? SRC.dark : SRC.light;
  const moving = mode === 'video' && !paused && (chosen || !reducedMotion());
  const videoSrc = import.meta.env.VITE_DEMO === '1' ? blob[src.video] : src.video;
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      {moving && videoSrc ? (
        <video key={videoSrc} ref={video} className="bg-media" src={videoSrc} poster={src.still} autoPlay muted loop playsInline preload="auto" />
      ) : (
        <img className="bg-media" src={src.still} alt="" />
      )}
      <div className={soft ? 'bg-veil bg-veil-soft' : 'bg-veil'} />
    </div>
  );
}
