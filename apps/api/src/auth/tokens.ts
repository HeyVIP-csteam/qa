import { randomToken, sha256Hex } from '../lib/crypto';

export type TokenPurpose = 'activate' | 'reset';

export const TOKEN_HOURS: Record<TokenPurpose, number> = { activate: 7 * 24, reset: 24 };

/** Create a one-time token; only its hash is stored. Older unused tokens for the same purpose are invalidated. */
export async function issueToken(
  db: D1Database,
  userId: string,
  purpose: TokenPurpose,
  createdBy: string | null,
): Promise<{ token: string; expiresAt: string; statements: D1PreparedStatement[] }> {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + TOKEN_HOURS[purpose] * 3_600_000).toISOString();
  const now = new Date().toISOString();
  return {
    token,
    expiresAt,
    statements: [
      db
        .prepare(`UPDATE reset_tokens SET used_at = ?3 WHERE user_id = ?1 AND purpose = ?2 AND used_at IS NULL`)
        .bind(userId, purpose, now),
      db
        .prepare(`INSERT INTO reset_tokens (token_hash, user_id, purpose, expires_at, created_by) VALUES (?1, ?2, ?3, ?4, ?5)`)
        .bind(await sha256Hex(token), userId, purpose, expiresAt, createdBy),
    ],
  };
}

export function tokenLink(origin: string, purpose: TokenPurpose, token: string): string {
  return `${origin}/${purpose === 'activate' ? 'activate' : 'reset'}?token=${encodeURIComponent(token)}`;
}

export interface ValidToken {
  tokenHash: string;
  userId: string;
  purpose: TokenPurpose;
  email: string;
  name: string;
}

export async function findValidToken(db: D1Database, token: string): Promise<ValidToken | null> {
  const row = await db
    .prepare(
      `SELECT t.token_hash, t.user_id, t.purpose, u.email, u.name
         FROM reset_tokens t JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = ?1 AND t.used_at IS NULL AND t.expires_at > ?2 AND u.status <> 'disabled'`,
    )
    .bind(await sha256Hex(token), new Date().toISOString())
    .first<{ token_hash: string; user_id: string; purpose: TokenPurpose; email: string; name: string }>();
  return row
    ? { tokenHash: row.token_hash, userId: row.user_id, purpose: row.purpose, email: row.email, name: row.name }
    : null;
}
