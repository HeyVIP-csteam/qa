#!/usr/bin/env node
/**
 * Billing-safety gate. Fails CI when anything could lead to paid usage:
 *  1. Dependencies on forbidden services (Anthropic, Google Translation, Supabase, Firebase, OpenAI).
 *  2. Source code that calls those services' domains.
 *  3. Paid-only Wrangler settings (CPU limit increases, Browser Rendering, Queues, Containers ...).
 *  4. Direct calls to Workers AI or R2 writes outside the guarded modules in apps/api/src/usage/.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const problems = [];

const FORBIDDEN_PACKAGES = [
  /^@anthropic-ai\//, /^anthropic$/, /^@google-cloud\/translate$/, /^@google-cloud\//, /^googleapis$/,
  /^@supabase\//, /^supabase$/, /^firebase$/, /^firebase-admin$/, /^@firebase\//, /^openai$/,
];
const FORBIDDEN_DOMAINS = [
  'api.anthropic.com', 'translation.googleapis.com', 'translate.googleapis.com', 'translate.google.com',
  'supabase.co', 'supabase.in', 'firebaseio.com', 'firebaseapp.com', 'api.openai.com',
];
// Paid-only or billable-on-overage Wrangler keys we never want in this project.
const FORBIDDEN_WRANGLER_KEYS = ['cpu_ms', 'usage_model', '"browser"', '"queues"', '"containers"', '"vectorize"', 'logpush'];

const SKIP_DIRS = new Set(['node_modules', 'dist', '.wrangler', '.git', 'coverage']);
const CODE_EXT = /\.(ts|tsx|js|mjs|cjs|jsx|json|jsonc|toml|html)$/;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = walk(root);
const rel = (p) => relative(root, p).split(sep).join('/');
const self = 'scripts/check-billing-safety.mjs';

// 1. package.json dependencies
for (const f of files.filter((f) => f.endsWith('package.json'))) {
  const pkg = JSON.parse(readFileSync(f, 'utf8'));
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const dep of Object.keys(pkg[field] ?? {})) {
      if (FORBIDDEN_PACKAGES.some((re) => re.test(dep))) problems.push(`${rel(f)}: forbidden dependency "${dep}"`);
    }
  }
}

for (const f of files.filter((f) => CODE_EXT.test(f))) {
  const r = rel(f);
  if (r === self || r.endsWith('pnpm-lock.yaml')) continue;
  const text = readFileSync(f, 'utf8');

  // 2. forbidden domains
  for (const d of FORBIDDEN_DOMAINS) if (text.includes(d)) problems.push(`${r}: references forbidden service "${d}"`);

  // 3. paid-only wrangler settings (ignore comments)
  if (/wrangler.*\.(jsonc?|toml)$/.test(r)) {
    const noComments = text.replace(/\/\/.*$/gm, '').replace(/#.*$/gm, '');
    for (const k of FORBIDDEN_WRANGLER_KEYS) if (noComments.includes(k)) problems.push(`${r}: paid-only/billable setting ${k}`);
  }

  // 4. metered calls only inside the guarded modules
  if (/\.(ts|tsx|js|mjs)$/.test(r) && !r.startsWith('apps/api/src/usage/') && !r.includes('/test/')) {
    if (/\.AI\s*\.\s*run\s*\(|\bai\s*\.\s*run\s*\(/.test(text)) problems.push(`${r}: Workers AI must be called via apps/api/src/usage/ai.ts`);
    if (/BUCKET\s*\.\s*(put|createMultipartUpload)\s*\(/.test(text)) problems.push(`${r}: R2 writes must go via apps/api/src/usage/r2.ts`);
    if (/\bBROWSER\b|@cloudflare\/puppeteer|@cloudflare\/playwright/.test(text)) problems.push(`${r}: Browser Rendering is not allowed (billable)`);
  }
}

if (problems.length) {
  console.error('Billing-safety check FAILED:\n' + problems.map((p) => `  - ${p}`).join('\n'));
  process.exit(1);
}
console.log(`Billing-safety check passed (${files.length} files scanned).`);
