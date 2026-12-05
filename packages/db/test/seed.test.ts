import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalMessagesJson, messagesContentHash, type ChatMessage } from '@icx/shared';

describe('seed generator', () => {
  const dir = mkdtempSync(join(tmpdir(), 'icx-seed-'));
  const out = join(dir, 'seed.sql');
  execFileSync('node', [join(__dirname, '../scripts/generate-seed.mjs'), '25', out]);
  const sql = readFileSync(out, 'utf8');

  it('is deterministic', () => {
    const out2 = join(dir, 'seed2.sql');
    execFileSync('node', [join(__dirname, '../scripts/generate-seed.mjs'), '25', out2]);
    expect(readFileSync(out2, 'utf8')).toBe(sql);
  });

  it('writes content hashes identical to the shared canonical hash', async () => {
    const rows = sql.split('\n').filter((l) => l.startsWith('INSERT OR IGNORE INTO chat_sessions'));
    expect(rows).toHaveLength(25);
    for (const row of rows.slice(0, 5)) {
      const m = row.match(/'(\[\{.*\}\])', '([0-9a-f]{64})'\);$/);
      expect(m).not.toBeNull();
      const messages = JSON.parse(m![1]!.replaceAll("''", "'")) as ChatMessage[];
      expect(canonicalMessagesJson(messages)).toBe(m![1]!.replaceAll("''", "'"));
      expect(await messagesContentHash(messages)).toBe(m![2]);
    }
  });
});
