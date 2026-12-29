import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  MISTAKE_CATEGORIES,
  RULE_TYPES,
  SEVERITIES,
  SOP_TEXT_LIMITS,
  excerptInText,
  parseRuleDefinition,
  toClauses,
  normalizeText,
  ruleFromHint,
  type SopText,
} from '@icx/shared';
import type { AppEnv } from '../env';
import { mustUser, requireAuth, requirePermission } from '../auth/middleware';
import { auditStatement } from '../lib/audit';
import { HttpError, body, nowIso } from '../lib/http';
import { currencyList, publishRuleSet } from '../sop/publish';
import { UsageGuard } from '../usage/guard';
import { guardedR2Put } from '../usage/r2';

/**
 * SOP Management. The browser extracts the text of an uploaded SOP; the server stores the original
 * file and the text in R2. A rule is always made from a sentence of that text and keeps it as its
 * source: the server checks that the sentence really is in the document, so no rule can cite
 * something the SOP does not say. Approved rules of active SOP versions form the rule set.
 */
export const sopRoutes = new Hono<AppEnv>();
sopRoutes.use('*', requireAuth, requirePermission('sop.manage_documents', 'sop.manage_rules', 'sop.approve_rules'));

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const FILE_TYPES = ['pdf', 'docx', 'xlsx', 'txt'] as const;
const CONTENT_TYPES: Record<(typeof FILE_TYPES)[number], string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain; charset=utf-8',
};

// ------------------------------------------------------------------ documents

sopRoutes.get('/documents', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT d.id, d.code, d.title, d.category, d.updated_at AS updatedAt,
            v.id AS activeVersionId, v.version_no AS activeVersionNo, v.file_name AS activeFileName, v.activated_at AS activatedAt,
            (SELECT COUNT(*) FROM sop_versions x WHERE x.document_id = d.id) AS versionCount,
            (SELECT COUNT(*) FROM sop_versions x WHERE x.document_id = d.id AND x.status = 'draft') AS draftVersions,
            (SELECT COUNT(*) FROM sop_rules r WHERE r.version_id = v.id AND r.status = 'approved') AS approvedRules,
            (SELECT COUNT(*) FROM sop_rules r WHERE r.version_id = v.id AND r.status IN ('candidate','draft')) AS pendingRules
       FROM sop_documents d
       LEFT JOIN sop_versions v ON v.document_id = d.id AND v.status = 'active'
      WHERE d.status = 'active'
      ORDER BY d.code`,
  ).all();
  const rs = await c.env.DB.prepare(`SELECT version, json_array_length(rule_ids_json) AS n, activated_at AS at FROM rule_sets ORDER BY version DESC LIMIT 1`).first();
  return c.json({ documents: results, ruleSet: rs ?? null });
});

const docInput = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{1,19}$/, '2–20 letters, digits or -'),
  title: z.string().trim().min(1).max(200),
  category: z.string().trim().max(100).optional(),
});

sopRoutes.post('/documents', requirePermission('sop.manage_documents'), async (c) => {
  const user = mustUser(c.get('user'));
  const input = await body(c, docInput);
  const id = crypto.randomUUID();
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO sop_documents (id, code, title, category, created_by) VALUES (?1, ?2, ?3, ?4, ?5)`).bind(id, input.code, input.title, input.category || null, user.id),
      auditStatement(c, 'sop.document_created', 'sop_document', id, input),
    ]);
  } catch (e) {
    if (/UNIQUE/.test(String(e))) throw new HttpError(409, 'SOP_CODE_IN_USE');
    throw e;
  }
  return c.json({ id }, 201);
});

sopRoutes.put('/documents/:id', requirePermission('sop.manage_documents'), async (c) => {
  const input = await body(c, docInput.omit({ code: true }));
  const r = await c.env.DB.prepare(`UPDATE sop_documents SET title = ?2, category = ?3, updated_at = ?4 WHERE id = ?1 AND status = 'active'`)
    .bind(c.req.param('id'), input.title, input.category || null, nowIso())
    .run();
  if (!r.meta.changes) throw new HttpError(404, 'SOP_NOT_FOUND');
  await auditStatement(c, 'sop.document_updated', 'sop_document', c.req.param('id'), input).run();
  return c.json({ ok: true });
});

/** Delete = hide the document and take its rules out of effect. History (versions, rules, findings) is kept. */
sopRoutes.delete('/documents/:id', requirePermission('sop.manage_documents'), async (c) => {
  const user = mustUser(c.get('user'));
  const id = c.req.param('id');
  // A document without any version (an upload that failed) is removed completely, so its code can be reused.
  const empty = await c.env.DB.prepare(`DELETE FROM sop_documents WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM sop_versions WHERE document_id = ?1)`).bind(id).run();
  if (empty.meta.changes) return c.json({ ok: true });
  const r = await c.env.DB.prepare(`UPDATE sop_documents SET status = 'deleted', updated_at = ?2 WHERE id = ?1 AND status = 'active'`).bind(id, nowIso()).run();
  if (!r.meta.changes) throw new HttpError(404, 'SOP_NOT_FOUND');
  await auditStatement(c, 'sop.document_deleted', 'sop_document', id).run();
  const rs = await publishRuleSet(c.env.DB, user.id);
  return c.json({ ok: true, ruleSet: rs });
});

sopRoutes.get('/documents/:id', async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const doc = await db.prepare(`SELECT id, code, title, category, status, created_at AS createdAt FROM sop_documents WHERE id = ?1 AND status = 'active'`).bind(id).first();
  if (!doc) throw new HttpError(404, 'SOP_NOT_FOUND');
  const [versions, rules] = await db.batch([
    db.prepare(
      `SELECT v.id, v.version_no AS versionNo, v.file_name AS fileName, v.file_type AS fileType, v.status, v.page_count AS pageCount,
              v.clause_count AS clauseCount, v.candidate_count AS candidateCount, v.note, v.created_at AS createdAt,
              v.activated_at AS activatedAt, u.name AS createdBy, (f.r2_key IS NOT NULL AND f.deleted_at IS NULL) AS hasFile
         FROM sop_versions v LEFT JOIN users u ON u.id = v.created_by LEFT JOIN files f ON f.r2_key = v.file_key
        WHERE v.document_id = ?1 ORDER BY v.version_no DESC`,
    ).bind(id),
    db.prepare(`${RULE_SELECT} WHERE v.document_id = ?1 ORDER BY r.rule_code`).bind(id),
  ]);
  return c.json({ document: doc, versions: (versions!.results as Record<string, unknown>[]).map((v) => ({ ...v, hasFile: !!v.hasFile })), rules: rules!.results.map(ruleView) });
});

// ------------------------------------------------------------------ versions

const hintStr = z.string().max(4000).optional();
const blockSchema = z.object({
  id: z.string().min(1).max(20),
  page: z.number().int().min(1).max(100_000).nullable(),
  section: z.string().max(300).nullable(),
  kind: z.enum(['heading', 'paragraph', 'row']),
  text: z.string().max(20_000),
  hint: z
    .object({ title: hintStr, check: hintStr, words1: hintStr, words2: hintStr, setting: hintStr, severity: hintStr, category: hintStr, reply: hintStr })
    .optional(),
});
const textSchema = z.object({
  format: z.enum(FILE_TYPES),
  pageCount: z.number().int().min(0).max(100_000).nullable(),
  blocks: z.array(blockSchema).min(1).max(SOP_TEXT_LIMITS.maxBlocks),
});

sopRoutes.post('/documents/:id/versions', requirePermission('sop.manage_documents'), async (c) => {
  const user = mustUser(c.get('user'));
  const db = c.env.DB;
  const docId = c.req.param('id');
  const input = await body(
    c,
    z.object({
      fileName: z.string().trim().min(1).max(200),
      fileType: z.enum(FILE_TYPES),
      fileSize: z.number().int().min(1).max(MAX_FILE_BYTES),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      note: z.string().trim().max(500).optional(),
      text: textSchema,
    }),
  );
  const chars = input.text.blocks.reduce((n, b) => n + b.text.length, 0);
  if (chars === 0 || !input.text.blocks.some((b) => b.text.trim())) throw new HttpError(422, 'SOP_NO_TEXT');
  if (chars > SOP_TEXT_LIMITS.maxChars) throw new HttpError(413, 'SOP_TOO_LARGE');
  const doc = await db.prepare(`SELECT id, code FROM sop_documents WHERE id = ?1 AND status = 'active'`).bind(docId).first<{ id: string; code: string }>();
  if (!doc) throw new HttpError(404, 'SOP_NOT_FOUND');
  const prev = await db
    .prepare(`SELECT COALESCE(MAX(version_no), 0) AS n, SUM(status = 'active') AS active FROM sop_versions WHERE document_id = ?1`)
    .bind(docId)
    .first<{ n: number; active: number | null }>();
  const versionNo = (prev?.n ?? 0) + 1;
  const versionId = crypto.randomUUID();
  const base = `sop/${doc.id}/v${versionNo}-${versionId.slice(0, 8)}`;
  const fileKey = `${base}/original.${input.fileType}`;
  const textKey = `${base}/text.json`;
  const clauses = toClauses(input.text as SopText);

  const put = await guardedR2Put(c.env.BUCKET, db, new UsageGuard(db), {
    key: textKey,
    body: JSON.stringify(input.text),
    kind: 'sop_text',
    userId: user.id,
    contentType: 'application/json',
  });
  if (!put.ok) throw new HttpError(429, 'USAGE_LIMIT_REACHED', { metric: put.metric });

  // The first version of a document goes live at once; later versions wait for "Activate".
  const firstActive = !prev?.active;
  await db.batch([
    db
      .prepare(
        `INSERT INTO sop_versions (id, document_id, version_no, file_name, file_type, file_key, file_sha256, text_key, page_count, status,
           activated_by, activated_at, created_by, clause_count, candidate_count, note)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`,
      )
      .bind(
        versionId,
        doc.id,
        versionNo,
        input.fileName,
        input.fileType,
        fileKey,
        input.sha256,
        textKey,
        input.text.pageCount,
        firstActive ? 'active' : 'draft',
        firstActive ? user.id : null,
        firstActive ? nowIso() : null,
        user.id,
        clauses.length,
        clauses.filter((x) => x.signals.length > 0).length,
        input.note || null,
      ),
    db.prepare(`UPDATE sop_documents SET updated_at = ?2 WHERE id = ?1`).bind(doc.id, nowIso()),
    auditStatement(c, 'sop.version_created', 'sop_version', versionId, { document: doc.code, versionNo, fileName: input.fileName, active: firstActive }),
  ]);
  return c.json({ id: versionId, versionNo, status: firstActive ? 'active' : 'draft', uploadPath: `/api/sop/versions/${versionId}/file` }, 201);
});

/** The original file, as raw bytes (Content-Type application/octet-stream, header x-icx-upload: 1). */
sopRoutes.put('/versions/:vid/file', requirePermission('sop.manage_documents'), async (c) => {
  const user = mustUser(c.get('user'));
  const db = c.env.DB;
  const v = await db.prepare(`SELECT id, file_key, file_type FROM sop_versions WHERE id = ?1`).bind(c.req.param('vid')).first<{ id: string; file_key: string; file_type: keyof typeof CONTENT_TYPES }>();
  if (!v) throw new HttpError(404, 'SOP_VERSION_NOT_FOUND');
  const size = Number(c.req.header('content-length') ?? NaN);
  if (!Number.isFinite(size) || size <= 0) throw new HttpError(411, 'LENGTH_REQUIRED');
  if (size > MAX_FILE_BYTES) throw new HttpError(413, 'FILE_TOO_LARGE');
  if (!c.req.raw.body) throw new HttpError(422, 'VALIDATION_FAILED');
  const put = await guardedR2Put(c.env.BUCKET, db, new UsageGuard(db), {
    key: v.file_key,
    body: c.req.raw.body,
    size,
    kind: 'sop_original',
    userId: user.id,
    contentType: CONTENT_TYPES[v.file_type],
  });
  if (!put.ok) throw new HttpError(429, 'USAGE_LIMIT_REACHED', { metric: put.metric });
  return c.json({ ok: true, size });
});

sopRoutes.get('/versions/:vid/file', async (c) => {
  const v = await c.env.DB.prepare(`SELECT file_key, file_name, file_type FROM sop_versions WHERE id = ?1`).bind(c.req.param('vid')).first<{ file_key: string; file_name: string; file_type: keyof typeof CONTENT_TYPES }>();
  if (!v) throw new HttpError(404, 'SOP_VERSION_NOT_FOUND');
  const obj = await c.env.BUCKET.get(v.file_key);
  if (!obj) throw new HttpError(404, 'FILE_NOT_FOUND');
  return new Response(obj.body, {
    headers: {
      'content-type': CONTENT_TYPES[v.file_type],
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(v.file_name)}`,
      'cache-control': 'private, no-store',
    },
  });
});

async function loadText(c: Context<AppEnv>, versionId: string): Promise<{ text: SopText; version: { id: string; document_id: string; status: string; version_no: number } }> {
  const v = await c.env.DB.prepare(`SELECT id, document_id, status, version_no, text_key FROM sop_versions WHERE id = ?1`)
    .bind(versionId)
    .first<{ id: string; document_id: string; status: string; version_no: number; text_key: string | null }>();
  if (!v) throw new HttpError(404, 'SOP_VERSION_NOT_FOUND');
  const obj = v.text_key ? await c.env.BUCKET.get(v.text_key) : null;
  if (!obj) throw new HttpError(404, 'SOP_TEXT_NOT_FOUND');
  return { text: (await obj.json()) as SopText, version: v };
}

sopRoutes.get('/versions/:vid/text', async (c) => {
  const { text } = await loadText(c, c.req.param('vid'));
  c.header('cache-control', 'private, max-age=3600'); // a version's text never changes
  return c.json(text);
});

/**
 * Make a new version the live one. Rules of the previous live version are carried over: if their
 * source sentence is still in the new text they keep their status; otherwise they come over as drafts
 * marked "re-confirm", and are out of effect until approved again.
 */
sopRoutes.post('/versions/:vid/activate', requirePermission('sop.approve_rules'), async (c) => {
  const user = mustUser(c.get('user'));
  const db = c.env.DB;
  const { text, version } = await loadText(c, c.req.param('vid'));
  if (version.status === 'active') return c.json({ ok: true, carried: 0, reconfirm: 0 });
  const prev = await db.prepare(`SELECT id FROM sop_versions WHERE document_id = ?1 AND status = 'active'`).bind(version.document_id).first<{ id: string }>();
  const stmts: D1PreparedStatement[] = [];
  let carried = 0;
  let reconfirm = 0;
  if (prev) {
    const { results: old } = await db
      .prepare(`SELECT * FROM sop_rules WHERE version_id = ?1 AND status IN ('candidate','draft','approved')`)
      .bind(prev.id)
      .all<Record<string, unknown> & { id: string; rule_code: string; sop_excerpt: string; status: string }>();
    const existing = new Set(
      (await db.prepare(`SELECT rule_code FROM sop_rules WHERE version_id = ?1`).bind(version.id).all<{ rule_code: string }>()).results.map((r) => r.rule_code),
    );
    const clauses = toClauses(text);
    for (const r of old) {
      if (existing.has(r.rule_code)) continue; // already made on the new version by hand
      const still = excerptInText(r.sop_excerpt, text);
      const clause = still ? clauses.find((x) => normalizeText(x.text).includes(normalizeText(r.sop_excerpt))) : undefined;
      still ? carried++ : reconfirm++;
      stmts.push(
        db
          .prepare(
            `INSERT INTO sop_rules (id, rule_code, version_id, stable_key, title, sop_defined, sop_excerpt, page, section, category, default_severity,
               rule_type, definition_json, recommended_reply, status, approved_by, approved_at, clause_id, created_by, updated_by, carried_from, needs_reconfirm)
             VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?18, ?19, ?20)`,
          )
          .bind(
            crypto.randomUUID(),
            r.rule_code,
            version.id,
            r.stable_key,
            r.title,
            r.sop_excerpt,
            clause?.page ?? r.page ?? null,
            clause?.section ?? r.section ?? null,
            r.category,
            r.default_severity,
            r.rule_type ?? null,
            r.definition_json ?? null,
            r.recommended_reply ?? null,
            still ? r.status : r.rule_type && r.definition_json ? 'draft' : 'candidate',
            still && r.status === 'approved' ? r.approved_by : null,
            still && r.status === 'approved' ? r.approved_at : null,
            clause?.id ?? null,
            user.id,
            r.id,
            still ? 0 : 1,
          ),
      );
    }
    stmts.push(db.prepare(`UPDATE sop_versions SET status = 'inactive' WHERE id = ?1`).bind(prev.id));
  }
  stmts.push(
    db.prepare(`UPDATE sop_versions SET status = 'active', activated_by = ?2, activated_at = ?3 WHERE id = ?1`).bind(version.id, user.id, nowIso()),
    auditStatement(c, 'sop.version_activated', 'sop_version', version.id, { versionNo: version.version_no, carried, reconfirm }),
  );
  await db.batch(stmts);
  const rs = await publishRuleSet(db, user.id);
  return c.json({ ok: true, carried, reconfirm, ruleSet: rs });
});

// ------------------------------------------------------------------ rules

const RULE_SELECT = `SELECT r.*, v.version_no, v.status AS version_status, v.document_id, d.code AS doc_code, d.title AS doc_title,
       cu.name AS created_by_name, au.name AS approved_by_name
  FROM sop_rules r
  LEFT JOIN sop_versions v ON v.id = r.version_id
  LEFT JOIN sop_documents d ON d.id = v.document_id
  LEFT JOIN users cu ON cu.id = r.created_by
  LEFT JOIN users au ON au.id = r.approved_by`;

function ruleView(row: unknown) {
  const r = row as Record<string, unknown>;
  let definition: unknown = null;
  try {
    definition = r.definition_json ? JSON.parse(String(r.definition_json)) : null;
  } catch {
    definition = null;
  }
  return {
    id: r.id,
    ruleCode: r.rule_code,
    versionId: r.version_id,
    versionNo: r.version_no ?? null,
    versionStatus: r.version_status ?? null,
    documentId: r.document_id ?? null,
    documentCode: r.doc_code ?? null,
    documentTitle: r.doc_title ?? null,
    title: r.title,
    sopDefined: r.sop_defined === 1,
    excerpt: r.sop_excerpt,
    page: r.page,
    section: r.section,
    clauseId: r.clause_id,
    category: r.category,
    severity: r.default_severity,
    ruleType: r.rule_type,
    definition,
    recommendedReply: r.recommended_reply,
    currencies: currencyList(typeof r.currencies === 'string' ? r.currencies : null),
    status: r.status,
    needsReconfirm: r.needs_reconfirm === 1,
    createdBy: r.created_by_name ?? null,
    approvedBy: r.approved_by_name ?? null,
    approvedAt: r.approved_at,
    updatedAt: r.updated_at,
  };
}

sopRoutes.get('/rules', async (c) => {
  const q = z
    .object({ status: z.enum(['candidate', 'draft', 'approved', 'retired', 'pending', 'reconfirm']).optional(), general: z.enum(['1']).optional() })
    .parse(c.req.query());
  const where: string[] = [`(r.sop_defined = 0 OR (d.status = 'active' AND v.status IN ('active','draft')))`];
  if (q.general) where.push('r.sop_defined = 0');
  if (q.status === 'pending') where.push(`r.status IN ('candidate','draft')`);
  else if (q.status === 'reconfirm') where.push('r.needs_reconfirm = 1');
  else if (q.status) where.push(`r.status = '${q.status}'`);
  const { results } = await c.env.DB.prepare(`${RULE_SELECT} WHERE ${where.join(' AND ')} ORDER BY r.sop_defined DESC, r.rule_code LIMIT 2000`).all();
  return c.json({ rules: results.map(ruleView) });
});

const ruleFields = z.object({
  title: z.string().trim().min(1).max(200),
  category: z.enum(MISTAKE_CATEGORIES),
  severity: z.enum(SEVERITIES),
  ruleType: z.enum(RULE_TYPES).nullable().optional(),
  definition: z.unknown().optional(),
  recommendedReply: z.string().trim().max(2000).nullable().optional(),
});

/** Validates the type + definition; returns the stored JSON, or null for a candidate without one. */
function checkDefinition(input: z.infer<typeof ruleFields>): { type: string | null; json: string | null } {
  if (!input.ruleType) return { type: null, json: null };
  const p = parseRuleDefinition(input.ruleType, input.definition);
  if (!p.ok) throw new HttpError(422, 'RULE_DEFINITION_INVALID', { reason: p.error });
  return { type: input.ruleType, json: JSON.stringify(p.value) };
}

sopRoutes.post('/versions/:vid/rules', requirePermission('sop.manage_rules'), async (c) => {
  const user = mustUser(c.get('user'));
  const db = c.env.DB;
  const input = await body(
    c,
    ruleFields.extend({
      excerpt: z.string().trim().min(6).max(3000),
      clauseId: z.string().max(40).optional(),
      page: z.number().int().min(1).nullable().optional(),
      section: z.string().max(300).nullable().optional(),
    }),
  );
  const { text, version } = await loadText(c, c.req.param('vid'));
  // The core guarantee: a rule can only cite words that are really in this SOP version.
  if (!excerptInText(input.excerpt, text)) throw new HttpError(422, 'EXCERPT_NOT_IN_SOP');
  const def = checkDefinition(input);
  const doc = await db.prepare(`SELECT code FROM sop_documents WHERE id = ?1`).bind(version.document_id).first<{ code: string }>();
  const max = await db
    .prepare(
      `SELECT MAX(CAST(substr(r.rule_code, length(?2) + 6) AS INTEGER)) AS n
         FROM sop_rules r JOIN sop_versions v ON v.id = r.version_id WHERE v.document_id = ?1`,
    )
    .bind(version.document_id, doc!.code)
    .first<{ n: number | null }>();
  const ruleCode = `SOP-${doc!.code}-${String((max?.n ?? 0) + 1).padStart(3, '0')}`;
  const id = crypto.randomUUID();
  await db.batch([
    db
      .prepare(
        `INSERT INTO sop_rules (id, rule_code, version_id, stable_key, title, sop_defined, sop_excerpt, page, section, category, default_severity,
           rule_type, definition_json, recommended_reply, status, clause_id, created_by, updated_by)
         VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16)`,
      )
      .bind(
        id,
        ruleCode,
        version.id,
        crypto.randomUUID(),
        input.title,
        input.excerpt,
        input.page ?? null,
        input.section ?? null,
        input.category,
        input.severity,
        def.type,
        def.json,
        input.recommendedReply || null,
        def.json ? 'draft' : 'candidate',
        input.clauseId ?? null,
        user.id,
      ),
    auditStatement(c, 'sop.rule_created', 'sop_rule', id, { ruleCode, title: input.title }),
  ]);
  return c.json({ id, ruleCode }, 201);
});

/**
 * Excel template upload: every row becomes its own rule (Topic = section). Only new rows are added:
 * a row whose sentence is already a rule (not deleted) is skipped. Rows with valid settings take effect
 * at once when the uploader may approve rules; rows without settings wait under "Rules waiting".
 */
sopRoutes.post('/versions/:vid/import', requirePermission('sop.manage_rules'), async (c) => {
  const user = mustUser(c.get('user'));
  const db = c.env.DB;
  const { text, version } = await loadText(c, c.req.param('vid'));
  const doc = await db.prepare(`SELECT code FROM sop_documents WHERE id = ?1`).bind(version.document_id).first<{ code: string }>();
  if (!doc) throw new HttpError(404, 'SOP_NOT_FOUND');
  const { results: existing } = await db
    .prepare(`SELECT sop_excerpt FROM sop_rules WHERE sop_defined = 1 AND status != 'retired' AND sop_excerpt IS NOT NULL`)
    .all<{ sop_excerpt: string }>();
  const known = new Set(existing.map((r) => normalizeText(r.sop_excerpt)));
  const max = await db
    .prepare(`SELECT MAX(CAST(substr(r.rule_code, length(?2) + 6) AS INTEGER)) AS n FROM sop_rules r JOIN sop_versions v ON v.id = r.version_id WHERE v.document_id = ?1`)
    .bind(version.document_id, doc.code)
    .first<{ n: number | null }>();
  let next = (max?.n ?? 0) + 1;
  const canApprove = user.permissions.includes('sop.approve_rules');
  const now = nowIso();
  const out = { created: 0, inEffect: 0, waiting: 0, skipped: 0 };
  const stmts: D1PreparedStatement[] = [];
  for (const cl of toClauses(text)) {
    if (!cl.hint) continue; // only template rows (Excel with a Check column header)
    const key = normalizeText(cl.text);
    if (cl.text.replace(/\s/g, '').length < 6) continue;
    if (known.has(key)) {
      out.skipped++;
      continue;
    }
    known.add(key);
    const h = ruleFromHint(cl.hint);
    const parsed = h.ruleType ? parseRuleDefinition(h.ruleType, h.definition) : null;
    const valid = !!(h.ruleType && parsed?.ok);
    const status = valid ? (canApprove ? 'approved' : 'draft') : 'candidate';
    const id = crypto.randomUUID();
    const ruleCode = `SOP-${doc.code}-${String(next++).padStart(3, '0')}`;
    stmts.push(
      db
        .prepare(
          `INSERT INTO sop_rules (id, rule_code, version_id, stable_key, title, sop_defined, sop_excerpt, page, section, category, default_severity,
             rule_type, definition_json, recommended_reply, status, clause_id, created_by, updated_by, approved_by, approved_at)
           VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16, ?17, ?18)`,
        )
        .bind(
          id,
          ruleCode,
          version.id,
          crypto.randomUUID(),
          (h.title || cl.text).slice(0, 200),
          cl.text.slice(0, 3000),
          cl.page,
          cl.section,
          h.category ?? 'sop_violation',
          h.severity ?? 'major',
          valid ? h.ruleType! : null,
          valid && parsed?.ok ? JSON.stringify(parsed.value) : null,
          h.recommendedReply ?? null,
          status,
          cl.id,
          user.id,
          status === 'approved' ? user.id : null,
          status === 'approved' ? now : null,
        ),
    );
    out.created++;
    if (status === 'approved') out.inEffect++;
    else out.waiting++;
  }
  if (stmts.length) {
    stmts.push(auditStatement(c, 'sop.rules_imported', 'sop_version', version.id, { document: doc.code, ...out }));
    for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  }
  const ruleSet = out.inEffect ? await publishRuleSet(db, user.id) : null;
  return c.json({ ...out, ruleSet });
});

/** Shown as the file name of a rule added by hand (no file was uploaded). */
export const ADDED_BY_HAND = '(added by hand)';

/**
 * "Add single SOP": one rule typed in the page. It is stored like a one-sentence SOP (so the rule still
 * quotes its source), takes effect at once for someone who may approve rules, and is listed with the others.
 */
sopRoutes.post('/single', requirePermission('sop.manage_rules'), async (c) => {
  const user = mustUser(c.get('user'));
  const db = c.env.DB;
  const input = await body(
    c,
    ruleFields.extend({
      topic: z.string().trim().max(100).optional(),
      sentence: z.string().trim().min(6).max(3000),
    }),
  );
  const def = checkDefinition(input);
  // Same sentence already a rule (not deleted)? Do not add it twice.
  const { results: existing } = await db.prepare(`SELECT sop_excerpt FROM sop_rules WHERE sop_defined = 1 AND status != 'retired' AND sop_excerpt IS NOT NULL`).all<{ sop_excerpt: string }>();
  if (existing.some((r) => normalizeText(r.sop_excerpt) === normalizeText(input.sentence))) throw new HttpError(409, 'SOP_RULE_EXISTS');

  const docId = crypto.randomUUID();
  let code = '';
  const n = (await db.prepare(`SELECT COUNT(*) AS n FROM sop_documents WHERE code LIKE 'M%'`).first<{ n: number }>())?.n ?? 0;
  for (let k = n + 1; k < n + 60 && !code; k++) {
    try {
      await db.prepare(`INSERT INTO sop_documents (id, code, title, category, created_by) VALUES (?1, ?2, ?3, NULL, ?4)`).bind(docId, `M${k}`, input.title, user.id).run();
      code = `M${k}`;
    } catch (e) {
      if (!/UNIQUE/.test(String(e))) throw e;
    }
  }
  if (!code) throw new HttpError(409, 'SOP_CODE_IN_USE');

  const text: SopText = { format: 'txt', pageCount: null, blocks: [{ id: 'b1', page: null, section: input.topic || null, kind: 'paragraph', text: input.sentence }] };
  const versionId = crypto.randomUUID();
  const base = `sop/${docId}/v1-${versionId.slice(0, 8)}`;
  const body2 = JSON.stringify(text);
  const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body2)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const put = await guardedR2Put(c.env.BUCKET, db, new UsageGuard(db), { key: `${base}/text.json`, body: body2, kind: 'sop_text', userId: user.id, contentType: 'application/json' });
  if (!put.ok) {
    await db.prepare(`DELETE FROM sop_documents WHERE id = ?1`).bind(docId).run();
    throw new HttpError(429, 'USAGE_LIMIT_REACHED', { metric: put.metric });
  }
  const canApprove = user.permissions.includes('sop.approve_rules');
  const status = def.json ? (canApprove ? 'approved' : 'draft') : 'candidate';
  const now = nowIso();
  const ruleId = crypto.randomUUID();
  const ruleCode = `SOP-${code}-001`;
  await db.batch([
    db
      .prepare(
        `INSERT INTO sop_versions (id, document_id, version_no, file_name, file_type, file_key, file_sha256, text_key, page_count, status,
           activated_by, activated_at, created_by, clause_count, candidate_count, note)
         VALUES (?1, ?2, 1, ?3, 'txt', ?4, ?5, ?6, NULL, 'active', ?7, ?8, ?7, 1, 1, NULL)`,
      )
      .bind(versionId, docId, ADDED_BY_HAND, `${base}/original.txt`, sha, `${base}/text.json`, user.id, now),
    db
      .prepare(
        `INSERT INTO sop_rules (id, rule_code, version_id, stable_key, title, sop_defined, sop_excerpt, page, section, category, default_severity,
           rule_type, definition_json, recommended_reply, status, clause_id, created_by, updated_by, approved_by, approved_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, NULL, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 'b1.1', ?14, ?14, ?15, ?16)`,
      )
      .bind(
        ruleId,
        ruleCode,
        versionId,
        crypto.randomUUID(),
        input.title,
        input.sentence,
        input.topic || null,
        input.category,
        input.severity,
        def.type,
        def.json,
        input.recommendedReply || null,
        status,
        user.id,
        status === 'approved' ? user.id : null,
        status === 'approved' ? now : null,
      ),
    auditStatement(c, 'sop.rule_added_by_hand', 'sop_rule', ruleId, { ruleCode, title: input.title, status }),
  ]);
  const ruleSet = status === 'approved' ? await publishRuleSet(db, user.id) : null;
  return c.json({ id: ruleId, ruleCode, status, ruleSet }, 201);
});

/** Numbers that changed in a rule's settings, changed in its sentence as well ("3 times" → "5 times"). */
export function syncNumbers(text: string, before: Record<string, unknown>, after: Record<string, unknown>): string {
  let out = text;
  for (const [k, v] of Object.entries(after)) {
    const old = before[k];
    if (typeof v !== 'number' || typeof old !== 'number' || v === old) continue;
    const re = new RegExp(`(^|[^\\d.])${String(old).replace('.', '\\.')}(\\s*(?:times?|x\\b|minutes?|mins?\\b|min\\b|seconds?|secs?\\b|replies|messages|agent replies|hours?|%))`, 'gi');
    out = out.replace(re, (_m, pre: string, unit: string) => `${pre}${v}${v === 1 ? unit.replace(/^(\s*)(minute|time|second|hour|reply|message)s\b/i, '$1$2').replace(/^(\s*)replies\b/i, '$1reply') : unit}`);
  }
  return out;
}

async function getRule(db: D1Database, id: string) {
  const r = await db.prepare(`SELECT id, rule_code, sop_defined, status FROM sop_rules WHERE id = ?1`).bind(id).first<{ id: string; rule_code: string; sop_defined: number; status: string }>();
  if (!r) throw new HttpError(404, 'RULE_NOT_FOUND');
  return r;
}

/** Edit. The source sentence never changes. Editing an approved rule takes it out of effect until approved again. */
sopRoutes.put('/rules/:id', requirePermission('sop.manage_rules'), async (c) => {
  const user = mustUser(c.get('user'));
  const db = c.env.DB;
  const r = await getRule(db, c.req.param('id'));
  const input = await body(c, ruleFields);
  if (!r.sop_defined && !['minor', 'opportunity_for_improvement'].includes(input.severity)) throw new HttpError(422, 'GENERAL_RULE_SEVERITY_CAP');
  const def = checkDefinition(input);
  if (!r.sop_defined && !def.json) throw new HttpError(422, 'RULE_DEFINITION_INVALID', { reason: 'a type is required' });
  const status = def.json ? 'draft' : 'candidate';
  // A changed number in the settings (e.g. spam "3 times" → 5, wait "2 minutes" → 1) is changed in the rule's
  // SOP sentence too, so the description shown in the list matches what is checked.
  const prev = await db.prepare(`SELECT sop_excerpt, definition_json FROM sop_rules WHERE id = ?1`).bind(r.id).first<{ sop_excerpt: string | null; definition_json: string | null }>();
  const excerpt = prev?.sop_excerpt && prev.definition_json && def.json ? syncNumbers(prev.sop_excerpt, JSON.parse(prev.definition_json), JSON.parse(def.json)) : prev?.sop_excerpt ?? null;
  await db.batch([
    db
      .prepare(
        `UPDATE sop_rules SET title = ?2, category = ?3, default_severity = ?4, rule_type = ?5, definition_json = ?6, recommended_reply = ?7,
           status = ?8, approved_by = NULL, approved_at = NULL, updated_by = ?9, updated_at = ?10, sop_excerpt = COALESCE(?11, sop_excerpt) WHERE id = ?1`,
      )
      .bind(r.id, input.title, input.category, input.severity, def.type, def.json, input.recommendedReply || null, status, user.id, nowIso(), excerpt),
    auditStatement(c, 'sop.rule_updated', 'sop_rule', r.id, { ruleCode: r.rule_code, previousStatus: r.status }),
  ]);
  const rs = r.status === 'approved' ? await publishRuleSet(db, user.id) : null;
  return c.json({ ok: true, status, ruleSet: rs });
});

/** Which currencies a rule is checked in (empty = all). Its approval stays: only where it applies changes. */
sopRoutes.put('/rules/:id/currencies', requirePermission('sop.manage_rules', 'sop.approve_rules'), async (c) => {
  const user = mustUser(c.get('user'));
  const db = c.env.DB;
  const r = await getRule(db, c.req.param('id'));
  const { currencies } = await body(c, z.object({ currencies: z.array(z.string().trim().min(2).max(10).regex(/^[A-Za-z]+$/)).max(10) }));
  const list = currencyList(JSON.stringify(currencies));
  await db.batch([
    db.prepare(`UPDATE sop_rules SET currencies = ?2, updated_by = ?3, updated_at = ?4 WHERE id = ?1`).bind(r.id, list.length ? JSON.stringify(list) : null, user.id, nowIso()),
    auditStatement(c, 'sop.rule_currencies', 'sop_rule', r.id, { ruleCode: r.rule_code, currencies: list }),
  ]);
  const rs = r.status === 'approved' ? await publishRuleSet(db, user.id) : null;
  return c.json({ ok: true, currencies: list, ruleSet: rs });
});

sopRoutes.post('/rules/:id/approve', requirePermission('sop.approve_rules'), async (c) => {
  const user = mustUser(c.get('user'));
  const db = c.env.DB;
  const r = await getRule(db, c.req.param('id'));
  const res = await db
    .prepare(`UPDATE sop_rules SET status = 'approved', approved_by = ?2, approved_at = ?3, needs_reconfirm = 0, updated_at = ?3 WHERE id = ?1 AND status = 'draft'`)
    .bind(r.id, user.id, nowIso())
    .run();
  if (!res.meta.changes) throw new HttpError(409, r.status === 'candidate' ? 'RULE_INCOMPLETE' : 'RULE_NOT_DRAFT');
  await auditStatement(c, 'sop.rule_approved', 'sop_rule', r.id, { ruleCode: r.rule_code }).run();
  return c.json({ ok: true, ruleSet: await publishRuleSet(db, user.id) });
});

/** Take a rule out of effect: SOP rules are retired, general checks are switched off (back to draft). */
sopRoutes.post('/rules/:id/retire', requirePermission('sop.manage_rules', 'sop.approve_rules'), async (c) => {
  const user = mustUser(c.get('user'));
  const db = c.env.DB;
  const r = await getRule(db, c.req.param('id'));
  const to = r.sop_defined ? 'retired' : 'draft';
  await db.batch([
    db.prepare(`UPDATE sop_rules SET status = ?2, approved_by = NULL, approved_at = NULL, updated_by = ?3, updated_at = ?4 WHERE id = ?1`).bind(r.id, to, user.id, nowIso()),
    auditStatement(c, r.sop_defined ? 'sop.rule_retired' : 'sop.general_check_disabled', 'sop_rule', r.id, { ruleCode: r.rule_code }),
  ]);
  return c.json({ ok: true, status: to, ruleSet: await publishRuleSet(db, user.id) });
});

/** Recent chats for testing a rule in the browser before it is approved (the browser runs the rule). */
sopRoutes.get('/test-chats', requirePermission('sop.manage_rules', 'sop.approve_rules'), async (c) => {
  const { limit } = z.object({ limit: z.coerce.number().int().min(10).max(300).default(200) }).parse(c.req.query());
  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.external_chat_id AS externalChatId, s.ended_at AS endedAt, a.name AS agentName, s.messages_json AS messages
       FROM chat_sessions s INDEXED BY idx_chat_sessions_ended JOIN agents a ON a.id = s.agent_id
      WHERE s.messages_json IS NOT NULL ORDER BY s.ended_at DESC LIMIT ?1`,
  )
    .bind(limit)
    .all<{ messages: string }>();
  return c.json({ chats: results.map((r) => ({ ...r, messages: JSON.parse(r.messages) })) });
});

sopRoutes.get('/rule-set', async (c) => {
  const rs = await c.env.DB.prepare(
    `SELECT r.version, json_array_length(r.rule_ids_json) AS ruleCount, r.activated_at AS activatedAt, u.name AS activatedBy
       FROM rule_sets r LEFT JOIN users u ON u.id = r.activated_by ORDER BY r.version DESC LIMIT 10`,
  ).all();
  return c.json({ versions: rs.results });
});
