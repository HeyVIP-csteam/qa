import { sha256Hex } from '@icx/shared';

export { sha256Hex };

/** 32 random bytes, base64url. Used for session and one-time tokens. */
export function randomToken(bytes = 32): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function timingSafeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/**
 * Password storage. The browser runs the slow part (PBKDF2-SHA256, 600k iterations) and sends the
 * derived key; the server stores SHA-256(pepper || derived key). A database leak alone is useless:
 * an attacker needs the pepper (a Cloudflare secret) AND must run 600k PBKDF2 rounds per guess.
 * Server work is one SHA-256, well inside the free plan's 10 ms CPU limit.
 */
export async function hashDerivedKey(derivedKey: string, pepper: string): Promise<string> {
  return sha256Hex(`${pepper}\u0000${derivedKey}`);
}

/** Deterministic decoy salt for unknown e-mails, so /auth/salt does not reveal which accounts exist. */
export async function decoySalt(email: string, pepper: string): Promise<string> {
  const hex = await sha256Hex(`decoy\u0000${pepper}\u0000${email.toLowerCase()}`);
  return btoa(hex.slice(0, 32).match(/../g)!.map((h) => String.fromCharCode(parseInt(h, 16))).join(''))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}
