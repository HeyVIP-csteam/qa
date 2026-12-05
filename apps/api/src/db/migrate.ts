import { MIGRATIONS, type EmbeddedMigration } from './migrations.generated';

/** Same table and columns as `wrangler d1 migrations apply`, so both methods can be mixed safely. */
const CREATE_MIGRATIONS_TABLE = `CREATE TABLE IF NOT EXISTS d1_migrations(
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
)`;

export interface MigrationStatus {
  applied: string[];
  pending: string[];
}

export async function migrationStatus(db: D1Database, migrations: EmbeddedMigration[] = MIGRATIONS): Promise<MigrationStatus> {
  await db.prepare(CREATE_MIGRATIONS_TABLE).run();
  const { results } = await db.prepare(`SELECT name FROM d1_migrations ORDER BY id`).all<{ name: string }>();
  const applied = results.map((r) => r.name);
  const done = new Set(applied);
  return { applied, pending: migrations.map((m) => m.name).filter((n) => !done.has(n)) };
}

/**
 * Applies pending migrations in order. Each migration runs as ONE D1 batch (a single transaction)
 * together with its d1_migrations record, so a failure leaves the database unchanged for that step.
 * Only ONE migration is applied per call to stay inside the free plan's per-request limits;
 * the caller (the /setup page) repeats until nothing is pending.
 */
export async function applyNextMigration(
  db: D1Database,
  migrations: EmbeddedMigration[] = MIGRATIONS,
): Promise<{ applied: string | null; pending: string[] }> {
  const status = await migrationStatus(db, migrations);
  const next = migrations.find((m) => status.pending.includes(m.name));
  if (!next) return { applied: null, pending: [] };
  await db.batch([
    ...next.queries.map((q) => db.prepare(q)),
    db.prepare(`INSERT INTO d1_migrations (name) VALUES (?1)`).bind(next.name),
  ]);
  return { applied: next.name, pending: status.pending.filter((n) => n !== next.name) };
}
