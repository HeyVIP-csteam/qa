/**
 * Encrypted storage for the Genie account and its access token (table icx_state).
 * AES-256-GCM with a key derived (HKDF-SHA256) from the PASSWORD_PEPPER secret, so a copy of the
 * database alone does not reveal the password. The password is never sent back to the browser.
 */
import { HttpError } from '../lib/http';

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function keyFrom(pepper: string | undefined): Promise<CryptoKey> {
  if (!pepper || pepper.length < 16) throw new HttpError(503, 'SERVER_NOT_CONFIGURED');
  const base = await crypto.subtle.importKey('raw', enc.encode(pepper), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('icx-qa/icx-reader'), info: enc.encode('genie-credentials-v1') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function sealJson(pepper: string | undefined, value: unknown): Promise<string> {
  const key = await keyFrom(pepper);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(value))));
  return `v1.${b64(iv)}.${b64(ct)}`;
}

export async function openJson<T>(pepper: string | undefined, sealed: string | null | undefined): Promise<T | null> {
  if (!sealed) return null;
  const [v, iv, ct] = sealed.split('.');
  if (v !== 'v1' || !iv || !ct) return null;
  try {
    const key = await keyFrom(pepper);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) as Uint8Array<ArrayBuffer> }, key, unb64(ct) as Uint8Array<ArrayBuffer>);
    return JSON.parse(dec.decode(pt)) as T;
  } catch {
    return null; // pepper changed or value corrupted: treated as "not set"
  }
}

export interface GenieCredentials {
  email: string;
  password: string;
}
export interface GenieToken {
  token: string;
  savedAt: number;
}

export const STATE_KEYS = {
  credentials: 'genie_credentials',
  token: 'genie_token',
  triggerKeyHash: 'trigger_key_hash',
  lock: 'run_lock',
  lastTriggerAt: 'last_trigger_at',
  loginBlockedUntil: 'login_blocked_until',
  lastTestOkAt: 'last_test_ok_at',
} as const;

export async function getState(db: D1Database, key: string): Promise<string | null> {
  const r = await db.prepare(`SELECT value FROM icx_state WHERE key = ?1`).bind(key).first<{ value: string }>();
  return r?.value ?? null;
}

export function setStateStmt(db: D1Database, key: string, value: string): D1PreparedStatement {
  return db
    .prepare(`INSERT INTO icx_state (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .bind(key, value, new Date().toISOString());
}
