import type { UsageGuard } from './guard';

/**
 * The ONLY place allowed to write to R2 (enforced by scripts/check-billing-safety.mjs).
 * R2 is the one service where exceeding the free tier is billed, so every write reserves
 * both storage bytes (monthly) and one Class A operation before touching the bucket.
 */
export type FileKind = 'sop_original' | 'sop_text' | 'import_original' | 'archive' | 'report';

export type PutOutcome =
  | { ok: true; key: string; size: number }
  | { ok: false; code: 'USAGE_LIMIT_REACHED'; metric: 'r2_storage_bytes' | 'r2_class_a_ops'; resetsAt: string };

export async function guardedR2Put(
  bucket: R2Bucket,
  db: D1Database,
  guard: UsageGuard,
  p: {
    key: string;
    /** A stream must come with its exact size (e.g. a request body with Content-Length). */
    body: ArrayBuffer | Uint8Array | string | ReadableStream;
    size?: number;
    kind: FileKind;
    sha256?: string;
    userId?: string;
    contentType?: string;
  },
): Promise<PutOutcome> {
  const size =
    p.body instanceof ReadableStream
      ? (p.size ?? NaN)
      : typeof p.body === 'string'
        ? new TextEncoder().encode(p.body).byteLength
        : p.body.byteLength;
  if (!Number.isFinite(size) || size < 0) throw new Error('guardedR2Put: a stream needs its size');

  // Storage is tracked as current bytes stored, using the files table as the source of truth.
  const stored = await db
    .prepare(`SELECT COALESCE(SUM(size_bytes), 0) AS bytes FROM files WHERE deleted_at IS NULL`)
    .first<{ bytes: number }>();
  const limits = await guard.limits();
  const storageLimit = limits.r2_storage_bytes.pause ?? 0;
  if ((stored?.bytes ?? 0) + size > storageLimit) {
    await guard.pause('r2_storage_bytes', 'storage threshold reached');
    return { ok: false, code: 'USAGE_LIMIT_REACHED', metric: 'r2_storage_bytes', resetsAt: '' };
  }

  const op = await guard.reserve('r2_class_a_ops', 1);
  if (!op.ok) return { ok: false, code: 'USAGE_LIMIT_REACHED', metric: 'r2_class_a_ops', resetsAt: op.resetsAt };

  try {
    const body = p.body instanceof ReadableStream ? p.body.pipeThrough(new FixedLengthStream(size)) : p.body;
    await bucket.put(p.key, body, p.contentType ? { httpMetadata: { contentType: p.contentType } } : undefined);
  } catch (err) {
    // A failed request may still be counted by Cloudflare; keep the operation as used.
    await guard.settle(op.reservation, 1);
    throw err;
  }
  await guard.settle(op.reservation, 1);
  await db
    .prepare(
      `INSERT INTO files (r2_key, size_bytes, kind, sha256, created_by) VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT (r2_key) DO UPDATE SET size_bytes = excluded.size_bytes, deleted_at = NULL`,
    )
    .bind(p.key, size, p.kind, p.sha256 ?? null, p.userId ?? null)
    .run();
  await syncStorageCounter(db, guard);
  return { ok: true, key: p.key, size };
}

/** Deletes are free on R2. */
export async function guardedR2Delete(bucket: R2Bucket, db: D1Database, guard: UsageGuard, key: string): Promise<void> {
  await bucket.delete(key);
  await db.prepare(`UPDATE files SET deleted_at = ?2 WHERE r2_key = ?1`).bind(key, new Date().toISOString()).run();
  await syncStorageCounter(db, guard);
}

async function syncStorageCounter(db: D1Database, guard: UsageGuard): Promise<void> {
  const stored = await db
    .prepare(`SELECT COALESCE(SUM(size_bytes), 0) AS bytes FROM files WHERE deleted_at IS NULL`)
    .first<{ bytes: number }>();
  const period = new Date().toISOString().slice(0, 7);
  await db
    .prepare(
      `INSERT INTO usage_counters (period, metric, used, reserved) VALUES (?1, 'r2_storage_bytes', ?2, 0)
       ON CONFLICT (period, metric) DO UPDATE SET used = excluded.used, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(period, stored?.bytes ?? 0)
    .run();
  void guard;
}
