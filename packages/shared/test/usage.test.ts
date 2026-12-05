import { describe, expect, it } from 'vitest';
import {
  USAGE_DEFINITIONS,
  USAGE_METRICS,
  defaultUsageLimits,
  estimateTokens,
  estimateTranslationNeurons,
  periodKey,
  validateUsageLimit,
} from '../src/usage';
import { DEFAULT_ROLE_PERMISSIONS, hasPermission } from '../src/permissions';

describe('usage limits', () => {
  it('defaults never exceed the free allowance', () => {
    const limits = defaultUsageLimits();
    for (const m of USAGE_METRICS) {
      expect(validateUsageLimit(m, limits[m])).toBeNull();
      const pause = limits[m].pause;
      if (pause !== null) expect(pause).toBeLessThan(USAGE_DEFINITIONS[m].freeAllowance);
    }
  });

  it('rejects a pause threshold above the free allowance', () => {
    expect(validateUsageLimit('ai_neurons', { warn: 100, pause: 10_001 })).toMatch(/free allowance/);
    expect(validateUsageLimit('ai_neurons', { warn: 100, pause: 10_000 })).toBeNull();
  });

  it('rejects removing the pause threshold on a metric that must pause', () => {
    expect(validateUsageLimit('r2_storage_bytes', { warn: 1, pause: null })).not.toBeNull();
    expect(validateUsageLimit('worker_requests', { warn: 1, pause: null })).toBeNull();
  });

  it('rejects warn above pause', () => {
    expect(validateUsageLimit('d1_rows_written', { warn: 90_000, pause: 80_000 })).not.toBeNull();
  });

  it('uses UTC period keys', () => {
    // 2026-12-05 07:30 in Taipei (UTC+8) is still 2026-12-04 in UTC.
    const d = new Date('2026-12-04T23:30:00Z');
    expect(periodKey('day', d)).toBe('2026-12-04');
    expect(periodKey('month', d)).toBe('2026-12');
  });
});

describe('translation estimates', () => {
  it('counts CJK characters one token each', () => {
    expect(estimateTokens('您好')).toBe(2);
    expect(estimateTokens('hello world!')).toBe(3);
  });

  it('a 30-message session is roughly 50-60 neurons (with safety factor)', () => {
    const msg = 'Thank you for contacting us, could you please share your order number?'; // ~18 tokens
    let total = 0;
    for (let i = 0; i < 30; i++) total += estimateTranslationNeurons(msg);
    expect(total).toBeGreaterThan(30);
    expect(total).toBeLessThan(80);
  });
});

describe('RBAC defaults', () => {
  it('only super admin can change permissions', () => {
    for (const role of Object.keys(DEFAULT_ROLE_PERMISSIONS) as (keyof typeof DEFAULT_ROLE_PERMISSIONS)[]) {
      expect(hasPermission(role, 'permissions.manage')).toBe(role === 'super_admin');
    }
  });

  it('admin cannot review findings or approve rules', () => {
    expect(hasPermission('admin', 'qa.review')).toBe(false);
    expect(hasPermission('admin', 'sop.manage_rules')).toBe(false);
  });

  it('viewer cannot read chat content', () => {
    expect(hasPermission('viewer', 'chats.view')).toBe(false);
  });
});
