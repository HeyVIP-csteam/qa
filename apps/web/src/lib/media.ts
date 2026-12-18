import { useEffect, useState } from 'react';

const cache = new Map<string, string>();

/**
 * A video address to play. In the preview copy the file is read into memory first (its host does not
 * stream video files); on the site it is the address itself.
 */
export function useMediaUrl(url: string): string | null {
  const demo = import.meta.env.VITE_DEMO === '1';
  const [blob, setBlob] = useState<string | null>(() => (demo ? (cache.get(url) ?? null) : url));
  useEffect(() => {
    if (!demo) return setBlob(url);
    if (cache.has(url)) return setBlob(cache.get(url)!);
    let gone = false;
    fetch(url)
      .then((r) => r.blob())
      .then((b) => {
        const u = URL.createObjectURL(b);
        cache.set(url, u);
        if (!gone) setBlob(u);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [url, demo]);
  return blob;
}
