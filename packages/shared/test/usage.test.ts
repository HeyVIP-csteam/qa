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

  it('admin does all QA work; only the Owner changes permissions and usage limits', () => {
    expect(hasPermission('admin', 'qa.review')).toBe(true);
    expect(hasPermission('admin', 'sop.approve_rules')).toBe(true);
    expect(hasPermission('admin', 'permissions.manage')).toBe(false);
    expect(hasPermission('admin', 'settings.usage_limits')).toBe(false);
    expect(hasPermission('super_admin', 'permissions.manage')).toBe(true);
  });

  it('viewer cannot read chat content', () => {
    expect(hasPermission('viewer', 'chats.view')).toBe(false);
  });
});

import { detectLanguage } from '../src/canonical';
describe('detectLanguage', () => {
  it('recognises the main scripts', () => {
    expect(detectLanguage('您好，请问有什么可以帮您？')).toBe('zh');
    expect(detectLanguage('Hello, how can I help you today?')).toBe('en');
    expect(detectLanguage('こんにちは、ご用件は何でしょうか')).toBe('ja');
    expect(detectLanguage('안녕하세요 무엇을 도와드릴까요')).toBe('ko');
    expect(detectLanguage('Xin chào, tôi có thể giúp gì cho bạn không ạ')).toBe('vi');
    expect(detectLanguage('สวัสดีครับ มีอะไรให้ช่วยไหม')).toBe('th');
    expect(detectLanguage('您好 order 88231904 refund 7 days')).toBe('zh');
  });
  it('recognises South Asian scripts used in the INR / PKR workspaces', () => {
    expect(detectLanguage('नमस्ते, मैं आपकी कैसे मदद कर सकता हूँ?')).toBe('hi');
    expect(detectLanguage('আমার টাকা এখনো আসেনি')).toBe('bn');
    expect(detectLanguage('میرا ڈپازٹ ابھی تک نہیں آیا')).toBe('ur');
    expect(detectLanguage('வணக்கம், உதவி வேண்டும்')).toBe('ta');
    expect(detectLanguage('Bhai mera deposit nahi aaya')).toBe('en'); // romanised Hindi/Urdu cannot be told apart by script
    expect(detectLanguage('deposit ID 99812 नहीं आया')).toBe('hi');
  });
});

import { isRomanizedSouthAsian } from '../src/canonical';
describe('isRomanizedSouthAsian', () => {
  it('spots romanised Hindi / Urdu but not English', () => {
    for (const t of ['Sir mera deposit abhi tak nahi aaya, 2 ghante ho gaye', 'Bhai paisa nahi aaya', 'kya hua?', 'aapka UTR number kya hai', 'Mujhe withdrawal chahiye jaldi', 'ok bhai'])
      expect(isRomanizedSouthAsian(t), t).toBe(true);
    for (const t of ['Please share your UTR number.', 'Do you have the main account?', 'Thank you, have a nice day', 'I will do it', 'ok', '12345', 'मेरा पैसा नहीं आया'])
      expect(isRomanizedSouthAsian(t), t).toBe(false);
  });
});

describe('romanised Telugu / Tamil / Bengali', () => {
  it('is recognised (so it is translated, not shown as English)', async () => {
    const { isRomanizedSouthAsian: r } = await import('../src/canonical');
    expect(r('Nenu meeku inkemaina sahayam cheyagalana?')).toBe(true);
    expect(r('Madya lo ela amount add cheyakapothe chala chirakestadi')).toBe(true);
    expect(r('Sir, deposit mottaniki sambandhinchi mee prashnanu memu artham chesukuntunnamu.')).toBe(true);
    expect(r('Vanakkam sir, panam innum varala')).toBe(true);
    expect(r('I can see you have been away for quite some time, so I am closing our chat session now.')).toBe(false);
    expect(r('Have a good day sir')).toBe(false);
    expect(r('Game open avvadam ledhu')).toBe(true);
    expect(r('Dayachesi kochem sepu agandi sir , check chesi cheptham .')).toBe(true);
    expect(r('Please wait a moment sir')).toBe(false);
    expect(r('Ok thank you')).toBe(false);
  });
});
