import type { UsageGuard } from './guard';

/**
 * Runs a D1 batch and records the rows actually read/written (from D1's result metadata)
 * against the daily counters, so the usage page and the import pause logic see real numbers.
 */
export async function trackedBatch<T = unknown>(
  db: D1Database,
  guard: UsageGuard,
  statements: D1PreparedStatement[],
): Promise<D1Result<T>[]> {
  const results = await db.batch<T>(statements);
  let read = 0;
  let written = 0;
  for (const r of results) {
    read += r.meta?.rows_read ?? 0;
    written += r.meta?.rows_written ?? 0;
  }
  await Promise.all([guard.record('d1_rows_read', read), guard.record('d1_rows_written', written)]);
  return results;
}
