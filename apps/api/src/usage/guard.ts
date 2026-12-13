import {
  USAGE_DEFINITIONS,
  USAGE_METRICS,
  defaultUsageLimits,
  periodKey,
  validateUsageLimit,
  type UsageLimitSetting,
  type UsageMetric,
} from '@icx/shared';

export type UsageState = 'ok' | 'warn' | 'paused';

export interface UsageMetricStatus {
  metric: UsageMetric;
  label: string;
  unit: string;
  period: string;
  used: number;
  reserved: number;
  warn: number;
  pause: number | null;
  freeAllowance: number;
  state: UsageState;
  billedWhenExceeded: boolean;
  resetsAt: string;
}

export interface Reservation {
  metric: UsageMetric;
  period: string;
  amount: number;
  userId?: string;
}

export type ReserveResult =
  | { ok: true; reservation: Reservation }
  | {
      ok: false;
      code: 'USAGE_LIMIT_REACHED' | 'USER_LIMIT_REACHED';
      metric: UsageMetric;
      used: number;
      limit: number;
      resetsAt: string;
    };

const now = () => new Date().toISOString();

export function nextReset(metric: UsageMetric, at: Date = new Date()): string {
  const d = new Date(at);
  if (USAGE_DEFINITIONS[metric].period === 'day') {
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
  }
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString();
}

/**
 * Application-level billing protection.
 *
 * Every metered call (Workers AI, R2 writes, large D1 write batches) must reserve its estimated
 * usage here first. If the reservation would cross the pause threshold, the call is refused and
 * nothing is sent to Cloudflare. There is no fallback provider.
 */
export class UsageGuard {
  private limitsCache: Record<UsageMetric, UsageLimitSetting> | null = null;

  constructor(
    private readonly db: D1Database,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Limits from app_settings.usage_limits, falling back to safe defaults for anything invalid. */
  async limits(): Promise<Record<UsageMetric, UsageLimitSetting>> {
    if (this.limitsCache) return this.limitsCache;
    const limits = defaultUsageLimits();
    const [row, planRow] = await Promise.all([
      this.db.prepare(`SELECT value_json FROM app_settings WHERE key = 'usage_limits'`).first<{ value_json: string }>(),
      this.db.prepare(`SELECT value_json FROM app_settings WHERE key = 'cloudflare_plan'`).first<{ value_json: string }>(),
    ]);
    const plan = planRow?.value_json === '"paid"' ? 'paid' : 'free';
    if (row) {
      try {
        const stored = JSON.parse(row.value_json) as Partial<Record<UsageMetric, UsageLimitSetting>>;
        for (const m of USAGE_METRICS) {
          const s = stored[m];
          if (s && validateUsageLimit(m, s, plan) === null) limits[m] = s;
        }
      } catch {
        // Corrupt setting: keep defaults (always within the free allowance).
      }
    }
    this.limitsCache = limits;
    return limits;
  }

  private period(metric: UsageMetric): string {
    return periodKey(USAGE_DEFINITIONS[metric].period, this.clock());
  }

  /**
   * Reserve `amount` of `metric`. Atomic: the conditional UPDATE only succeeds while
   * used + reserved + amount stays within the pause threshold and the metric is not paused.
   */
  async reserve(
    metric: UsageMetric,
    amount: number,
    opts: { userId?: string; userDailyLimit?: number } = {},
  ): Promise<ReserveResult> {
    if (!(amount >= 0) || !Number.isFinite(amount)) throw new Error(`invalid usage amount: ${amount}`);
    const limits = await this.limits();
    const limit = limits[metric].pause ?? USAGE_DEFINITIONS[metric].freeAllowance;
    const period = this.period(metric);
    const resetsAt = nextReset(metric, this.clock());

    // Per-user cap first (translation), so one person cannot use the whole allowance.
    if (opts.userId && opts.userDailyLimit !== undefined) {
      const [, userRes] = await this.db.batch([
        this.db
          .prepare(`INSERT OR IGNORE INTO usage_user_daily (period, user_id, metric, used) VALUES (?1, ?2, ?3, 0)`)
          .bind(period, opts.userId, metric),
        this.db
          .prepare(
            `UPDATE usage_user_daily SET used = used + ?4
             WHERE period = ?1 AND user_id = ?2 AND metric = ?3 AND used + ?4 <= ?5
             RETURNING used`,
          )
          .bind(period, opts.userId, metric, amount, opts.userDailyLimit),
      ]);
      if (!userRes || userRes.results.length === 0) {
        const cur = await this.db
          .prepare(`SELECT used FROM usage_user_daily WHERE period = ?1 AND user_id = ?2 AND metric = ?3`)
          .bind(period, opts.userId, metric)
          .first<{ used: number }>();
        return { ok: false, code: 'USER_LIMIT_REACHED', metric, used: cur?.used ?? 0, limit: opts.userDailyLimit, resetsAt };
      }
    }

    const [, res] = await this.db.batch([
      this.db
        .prepare(`INSERT OR IGNORE INTO usage_counters (period, metric, used, reserved) VALUES (?1, ?2, 0, 0)`)
        .bind(period, metric),
      this.db
        .prepare(
          `UPDATE usage_counters
             SET reserved = reserved + ?3, updated_at = ?5
           WHERE period = ?1 AND metric = ?2 AND paused_at IS NULL
             AND used + reserved + ?3 <= ?4
           RETURNING used, reserved`,
        )
        .bind(period, metric, amount, limit, now()),
    ]);

    if (res && res.results.length > 0) {
      const reservation: Reservation = { metric, period, amount };
      if (opts.userId) reservation.userId = opts.userId;
      return { ok: true, reservation };
    }

    // Refused: undo the per-user reservation and mark the metric paused for this period.
    if (opts.userId && opts.userDailyLimit !== undefined) {
      await this.db
        .prepare(
          `UPDATE usage_user_daily SET used = MAX(used - ?4, 0) WHERE period = ?1 AND user_id = ?2 AND metric = ?3`,
        )
        .bind(period, opts.userId, metric, amount)
        .run();
    }
    const cur = await this.db
      .prepare(`SELECT used, reserved, paused_at FROM usage_counters WHERE period = ?1 AND metric = ?2`)
      .bind(period, metric)
      .first<{ used: number; reserved: number; paused_at: string | null }>();
    const used = (cur?.used ?? 0) + (cur?.reserved ?? 0);
    if (!cur?.paused_at && used + amount > limit && used >= limit * 0.98) {
      // Only flag as paused when we are effectively at the limit, not for one oversized request.
      await this.pause(metric, 'threshold reached');
    }
    return { ok: false, code: 'USAGE_LIMIT_REACHED', metric, used, limit, resetsAt };
  }

  /** Convert a reservation into actual usage. */
  async settle(r: Reservation, actual: number, feature?: string): Promise<void> {
    const stmts = [
      this.db
        .prepare(
          `UPDATE usage_counters
              SET reserved = MAX(reserved - ?3, 0), used = used + ?4, updated_at = ?5
            WHERE period = ?1 AND metric = ?2`,
        )
        .bind(r.period, r.metric, r.amount, Math.max(actual, 0), now()),
    ];
    // Which feature used it (translation, ai_review, picture, voice …), for the usage page.
    if (feature)
      stmts.push(
        this.db
          .prepare(
            `INSERT INTO usage_feature_daily (period, feature, used, calls) VALUES (?1, ?2, ?3, 1)
             ON CONFLICT(period, feature) DO UPDATE SET used = used + excluded.used, calls = calls + 1`,
          )
          .bind(r.period, feature, Math.max(actual, 0)),
      );
    if (r.userId) {
      stmts.push(
        this.db
          .prepare(
            `UPDATE usage_user_daily SET used = MAX(used - ?4 + ?5, 0) WHERE period = ?1 AND user_id = ?2 AND metric = ?3`,
          )
          .bind(r.period, r.userId, r.metric, r.amount, Math.max(actual, 0)),
      );
    }
    await this.db.batch(stmts);
  }

  /** Neurons used today per feature. */
  async featureUsage(): Promise<{ feature: string; used: number; calls: number }[]> {
    const { results } = await this.db
      .prepare(`SELECT feature, used, calls FROM usage_feature_daily WHERE period = ?1 ORDER BY used DESC`)
      .bind(this.period('ai_neurons'))
      .all<{ feature: string; used: number; calls: number }>();
    return results;
  }

  /** Give back a reservation that was not used (e.g. the call failed before reaching Cloudflare). */
  async release(r: Reservation): Promise<void> {
    await this.settle(r, 0);
  }

  /** Record usage that cannot be reserved up front (e.g. D1 rows actually read/written). */
  async record(metric: UsageMetric, amount: number): Promise<void> {
    if (amount <= 0) return;
    await this.db
      .prepare(
        `INSERT INTO usage_counters (period, metric, used, reserved, updated_at) VALUES (?1, ?2, ?3, 0, ?4)
         ON CONFLICT (period, metric) DO UPDATE SET used = used + excluded.used, updated_at = excluded.updated_at`,
      )
      .bind(this.period(metric), metric, amount, now())
      .run();
  }

  /** Non-reserving check, e.g. "can this import batch still write ~200 rows today?" */
  async canUse(metric: UsageMetric, amount: number): Promise<boolean> {
    const limits = await this.limits();
    const limit = limits[metric].pause ?? USAGE_DEFINITIONS[metric].freeAllowance;
    const cur = await this.db
      .prepare(`SELECT used, reserved, paused_at FROM usage_counters WHERE period = ?1 AND metric = ?2`)
      .bind(this.period(metric), metric)
      .first<{ used: number; reserved: number; paused_at: string | null }>();
    if (cur?.paused_at) return false;
    return (cur?.used ?? 0) + (cur?.reserved ?? 0) + amount <= limit;
  }

  /** Pause a metric for the rest of its period (also used when Cloudflare itself reports a quota error). */
  async pause(metric: UsageMetric, _reason: string): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO usage_counters (period, metric, used, reserved, paused_at, updated_at) VALUES (?1, ?2, 0, 0, ?3, ?3)
         ON CONFLICT (period, metric) DO UPDATE SET paused_at = COALESCE(paused_at, excluded.paused_at), updated_at = excluded.updated_at`,
      )
      .bind(this.period(metric), metric, now())
      .run();
  }

  /** Super Admin action: lift a pause early (still bounded by the thresholds). */
  async resume(metric: UsageMetric): Promise<void> {
    await this.db
      .prepare(`UPDATE usage_counters SET paused_at = NULL, updated_at = ?3 WHERE period = ?1 AND metric = ?2`)
      .bind(this.period(metric), metric, now())
      .run();
  }

  async status(): Promise<UsageMetricStatus[]> {
    const limits = await this.limits();
    const at = this.clock();
    const day = periodKey('day', at);
    const month = periodKey('month', at);
    const rows = await this.db
      .prepare(`SELECT period, metric, used, reserved, reconciled, paused_at FROM usage_counters WHERE period IN (?1, ?2)`)
      .bind(day, month)
      .all<{ period: string; metric: string; used: number; reserved: number; reconciled: number | null; paused_at: string | null }>();
    const byMetric = new Map(rows.results.map((r) => [r.metric, r]));

    return USAGE_METRICS.map((metric) => {
      const def = USAGE_DEFINITIONS[metric];
      const lim = limits[metric];
      const period = def.period === 'day' ? day : month;
      const row = byMetric.get(metric);
      const counted = row && row.period === period ? row.used : 0;
      // Account-level analytics can be higher than our own counter (other tools, other workers): trust the higher.
      const used = Math.max(counted, row && row.period === period ? (row.reconciled ?? 0) : 0);
      const reserved = row && row.period === period ? row.reserved : 0;
      const total = used + reserved;
      const paused = Boolean(row && row.period === period && row.paused_at) || (lim.pause !== null && total >= lim.pause);
      const state: UsageState = paused ? 'paused' : total >= lim.warn ? 'warn' : 'ok';
      return {
        metric,
        label: def.label,
        unit: def.unit,
        period,
        used,
        reserved,
        warn: lim.warn,
        pause: lim.pause,
        freeAllowance: def.freeAllowance,
        state,
        billedWhenExceeded: def.billedWhenExceeded,
        resetsAt: nextReset(metric, at),
      };
    });
  }
}
