import { useState } from 'react';
import { cn } from '../lib/cn';
import { useMediaUrl } from '../lib/media';

// Resolved once at start (the site's root; also right for a copy served from a sub-folder).
const at = (f: string) => new URL(`${import.meta.env.BASE_URL}brand/${f}`, window.location.href).href;
const ICON = { loop: at('icon-loop.mp4'), still: at('icon.jpg') };
const BANNER = { reveal: at('logo-reveal.mp4'), loop: at('logo-loop.mp4'), still: at('logo.jpg') };
const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** The golden QA mark, moving (a still picture when the computer asks for less motion). */
export function LogoIcon({ className }: { className?: string }) {
  const loop = useMediaUrl(ICON.loop);
  return (
    <span className={cn('relative inline-block shrink-0 overflow-hidden rounded-lg bg-black ring-1 ring-amber-500/30', className)} aria-hidden>
      {still() || !loop ? (
        <img src={ICON.still} alt="" className="size-full object-cover" />
      ) : (
        <video src={loop} poster={ICON.still} autoPlay muted loop playsInline className="size-full object-cover" />
      )}
    </span>
  );
}

/** The large golden QA logo of the sign-in page: the reveal plays once, then the glow keeps moving. */
export function LogoBanner({ className }: { className?: string }) {
  const [revealed, setRevealed] = useState(false);
  const reveal = useMediaUrl(BANNER.reveal);
  const loop = useMediaUrl(BANNER.loop);
  return (
    <div className={cn('brand-logo relative overflow-hidden', className)} style={{ aspectRatio: '380 / 250' }} role="img" aria-label="QA">
      {still() || !reveal || !loop ? (
        <img src={BANNER.still} alt="" className="size-full object-cover" />
      ) : revealed ? (
        <video key="loop" src={loop} poster={BANNER.still} autoPlay muted loop playsInline className="size-full object-cover" />
      ) : (
        <video key="reveal" src={reveal} autoPlay muted playsInline onEnded={() => setRevealed(true)} onError={() => setRevealed(true)} className="size-full object-cover" />
      )}
    </div>
  );
}

/** The golden QA mark without a box, for the black brand band at the top of the menu. */
export function LogoMark({ className }: { className?: string }) {
  const loop = useMediaUrl(BANNER.loop);
  return (
    <span className={cn('relative inline-block shrink-0 overflow-hidden', className)} style={{ aspectRatio: '380 / 250' }} aria-hidden>
      {still() || !loop ? (
        <img src={BANNER.still} alt="" className="size-full object-cover" />
      ) : (
        <video src={loop} poster={BANNER.still} autoPlay muted loop playsInline className="size-full object-cover" />
      )}
    </span>
  );
}

/** SVG filters that make the logo's black see-through (used by .brand-logo), once per page. */
export function LogoFilters() {
  return (
    <>
      {/* Turns the logo's black into see-through, so the gold sits on any colour. */}
      <svg width="0" height="0" className="absolute" aria-hidden>
        <filter id="qa-luma" colorInterpolationFilters="sRGB">
          <feColorMatrix type="matrix" values="1.15 0 0 0 0  0 1.15 0 0 0  0 0 1.15 0 0  0.9 0.9 0.9 0 0" />
        </filter>
        {/* On a light top bar: deeper gold and fuller, so the letters stand out. */}
        <filter id="qa-luma-light" colorInterpolationFilters="sRGB">
          <feColorMatrix type="matrix" values="0.9 0 0 0 0  0 0.62 0 0 0  0 0 0.22 0 0  1.9 1.9 1.9 0 -0.3" />
        </filter>
      </svg>
    </>
  );
}
