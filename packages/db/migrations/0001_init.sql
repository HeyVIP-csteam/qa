-- ICX QA Intelligence System - initial D1 schema
-- Design notes:
--  * One chat session = one row; all messages live in chat_sessions.messages_json.
--    D1 bills reads/writes per row (and per index entry), so this keeps an imported
--    30-message session at ~10 rows written instead of 60+.
--  * Original chat content is immutable (trigger below). Engine findings and human
--    reviews are stored separately; reviews and audit logs are append-only.
--  * Keep indexes minimal: every index adds rows_written on insert.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------- identity
CREATE TABLE teams (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL UNIQUE,
  leader_user_id   TEXT REFERENCES users(id) ON DELETE SET NULL,
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE users (
  id               TEXT PRIMARY KEY,
  email            TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name             TEXT NOT NULL,
  role             TEXT NOT NULL CHECK (role IN ('super_admin','admin','qa_manager','qa_reviewer','team_leader','viewer')),
  team_id          TEXT REFERENCES teams(id) ON DELETE SET NULL,
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','disabled')),
  -- Password: browser derives PBKDF2-SHA256(password, pwd_salt, 600k); server stores SHA-256(derived || pepper).
  pwd_salt         TEXT,
  pwd_hash         TEXT,
  pwd_iterations   INTEGER NOT NULL DEFAULT 600000,
  must_change_pwd  INTEGER NOT NULL DEFAULT 1 CHECK (must_change_pwd IN (0,1)),
  failed_logins    INTEGER NOT NULL DEFAULT 0,
  locked_until     TEXT,
  last_login_at    TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE auth_sessions (
  id               TEXT PRIMARY KEY,          -- SHA-256 of the session token; the token itself is never stored
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at       TEXT NOT NULL,
  ip               TEXT,
  user_agent       TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE reset_tokens (
  token_hash       TEXT PRIMARY KEY,          -- SHA-256 of the one-time token
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose          TEXT NOT NULL CHECK (purpose IN ('activate','reset')),
  expires_at       TEXT NOT NULL,
  used_at          TEXT,
  created_by       TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE password_reset_requests (
  id               TEXT PRIMARY KEY,
  email            TEXT NOT NULL COLLATE NOCASE,
  status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','handled','dismissed')),
  handled_by       TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE role_permissions (
  role             TEXT NOT NULL,
  permission       TEXT NOT NULL,
  PRIMARY KEY (role, permission)
) WITHOUT ROWID;

-- ---------------------------------------------------------------- agents
CREATE TABLE agents (
  id                  TEXT PRIMARY KEY,
  agent_code          TEXT NOT NULL UNIQUE,   -- Agent ID from the source system
  name                TEXT NOT NULL,
  team_id             TEXT REFERENCES teams(id) ON DELETE SET NULL,
  supervisor_user_id  TEXT REFERENCES users(id) ON DELETE SET NULL,
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------------------------------------------------------------- imports
CREATE TABLE import_jobs (
  id                  TEXT PRIMARY KEY,
  file_name           TEXT NOT NULL,
  file_key            TEXT,                   -- R2 key of the original file (optional)
  file_sha256         TEXT NOT NULL,
  file_type           TEXT NOT NULL CHECK (file_type IN ('csv','xlsx','json','txt')),
  source              TEXT NOT NULL DEFAULT 'default',
  source_timezone     TEXT NOT NULL DEFAULT 'UTC',
  mapping_json        TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'mapping'
                      CHECK (status IN ('mapping','importing','paused_quota','completed','failed','cancelled')),
  total_sessions      INTEGER NOT NULL DEFAULT 0,
  processed_sessions  INTEGER NOT NULL DEFAULT 0,
  inserted_sessions   INTEGER NOT NULL DEFAULT 0,
  duplicate_sessions  INTEGER NOT NULL DEFAULT 0,
  conflict_sessions   INTEGER NOT NULL DEFAULT 0,
  errors_json         TEXT NOT NULL DEFAULT '[]',
  created_by          TEXT NOT NULL REFERENCES users(id),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE mapping_templates (
  id                  TEXT PRIMARY KEY,
  name                TEXT NOT NULL UNIQUE,
  mapping_json        TEXT NOT NULL,
  created_by          TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------------------------------------------------------------- chats
CREATE TABLE chat_sessions (
  id                  TEXT PRIMARY KEY,
  source              TEXT NOT NULL DEFAULT 'default',
  external_chat_id    TEXT NOT NULL,
  agent_id            TEXT NOT NULL REFERENCES agents(id),
  customer_ref        TEXT,                   -- salted hash of the customer ID; raw ID is never stored
  conversation_date   TEXT NOT NULL,          -- YYYY-MM-DD (UTC)
  started_at          TEXT NOT NULL,
  ended_at            TEXT NOT NULL,
  language            TEXT,
  message_count       INTEGER NOT NULL,
  agent_message_count INTEGER NOT NULL,
  messages_json       TEXT,                   -- NULL only after archiving to R2
  content_hash        TEXT NOT NULL,
  import_job_id       TEXT REFERENCES import_jobs(id) ON DELETE SET NULL,
  qa_status           TEXT NOT NULL DEFAULT 'pending' CHECK (qa_status IN ('pending','pass','fail','review')),
  qa_score            REAL,
  finding_count       INTEGER NOT NULL DEFAULT 0,
  critical_count      INTEGER NOT NULL DEFAULT 0,
  rule_set_version    INTEGER,
  evaluated_at        TEXT,
  sampled_for_review  INTEGER NOT NULL DEFAULT 0 CHECK (sampled_for_review IN (0,1)),
  archive_key         TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (source, external_chat_id),
  CHECK (messages_json IS NOT NULL OR archive_key IS NOT NULL)
);
CREATE INDEX idx_chat_sessions_date_agent  ON chat_sessions (conversation_date, agent_id);
CREATE INDEX idx_chat_sessions_status_date ON chat_sessions (qa_status, conversation_date);

-- Original chat content, identity and timestamps can never be changed.
-- The single allowed change to messages_json is archiving: set it to NULL together with archive_key.
CREATE TRIGGER trg_chat_sessions_immutable
BEFORE UPDATE ON chat_sessions
FOR EACH ROW
WHEN NEW.source IS NOT OLD.source
  OR NEW.external_chat_id IS NOT OLD.external_chat_id
  OR NEW.content_hash IS NOT OLD.content_hash
  OR NEW.started_at IS NOT OLD.started_at
  OR NEW.ended_at IS NOT OLD.ended_at
  OR NEW.conversation_date IS NOT OLD.conversation_date
  OR (NEW.messages_json IS NOT OLD.messages_json
      AND NOT (NEW.messages_json IS NULL AND NEW.archive_key IS NOT NULL))
BEGIN
  SELECT RAISE(ABORT, 'chat_sessions: original chat content is immutable');
END;

-- ---------------------------------------------------------------- SOP
CREATE TABLE sop_documents (
  id                  TEXT PRIMARY KEY,
  code                TEXT NOT NULL UNIQUE,   -- used in rule codes, e.g. REFUND -> SOP-REFUND-007
  title               TEXT NOT NULL,
  category            TEXT,
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','deleted')),
  created_by          TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE sop_versions (
  id                  TEXT PRIMARY KEY,
  document_id         TEXT NOT NULL REFERENCES sop_documents(id),
  version_no          INTEGER NOT NULL,
  file_name           TEXT NOT NULL,
  file_type           TEXT NOT NULL CHECK (file_type IN ('pdf','docx','xlsx','txt')),
  file_key            TEXT NOT NULL,          -- R2 key of the original file
  file_sha256         TEXT NOT NULL,
  text_key            TEXT,                   -- R2 key of the extracted text JSON (pages/sections)
  page_count          INTEGER,
  status              TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','inactive')),
  activated_by        TEXT REFERENCES users(id) ON DELETE SET NULL,
  activated_at        TEXT,
  created_by          TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (document_id, version_no)
);
-- Only one active version per document.
CREATE UNIQUE INDEX idx_sop_versions_one_active ON sop_versions (document_id) WHERE status = 'active';

CREATE TABLE sop_rules (
  id                  TEXT PRIMARY KEY,
  rule_code           TEXT NOT NULL,          -- SOP-<DOC>-<NNN>
  version_id          TEXT REFERENCES sop_versions(id),  -- NULL only for 'Not Defined in SOP' rules
  stable_key          TEXT NOT NULL,          -- links the same rule across SOP versions
  title               TEXT NOT NULL,
  sop_defined         INTEGER NOT NULL DEFAULT 1 CHECK (sop_defined IN (0,1)),
  sop_excerpt         TEXT,
  page                INTEGER,
  section             TEXT,
  category            TEXT NOT NULL,
  default_severity    TEXT NOT NULL CHECK (default_severity IN ('critical','major','minor','opportunity_for_improvement')),
  rule_type           TEXT CHECK (rule_type IN ('required_phrase','forbidden_phrase','trigger_response','sequence',
                                                'fact_value','response_time','template_similarity','message_hygiene')),
  definition_json     TEXT,                   -- executable rule definition (NULL while candidate)
  recommended_reply   TEXT,
  status              TEXT NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate','draft','approved','retired')),
  approved_by         TEXT REFERENCES users(id) ON DELETE SET NULL,
  approved_at         TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (rule_code, version_id),
  -- An SOP-defined rule must cite its source. A rule not defined in the SOP is capped at Minor.
  CHECK (sop_defined = 0 OR (version_id IS NOT NULL AND sop_excerpt IS NOT NULL)),
  CHECK (sop_defined = 1 OR default_severity IN ('minor','opportunity_for_improvement')),
  CHECK (status NOT IN ('draft','approved') OR (rule_type IS NOT NULL AND definition_json IS NOT NULL))
);
CREATE INDEX idx_sop_rules_version_status ON sop_rules (version_id, status);

CREATE TABLE rule_sets (
  version             INTEGER PRIMARY KEY,    -- monotonically increasing snapshot number
  rule_ids_json       TEXT NOT NULL,
  rules_snapshot_json TEXT NOT NULL,          -- full executable snapshot so results stay reproducible
  activated_by        TEXT REFERENCES users(id) ON DELETE SET NULL,
  activated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------------------------------------------------------------- QA
CREATE TABLE qa_findings (
  id                  TEXT PRIMARY KEY,
  session_id          TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  message_seq         INTEGER NOT NULL,       -- links to messages_json[].seq
  rule_id             TEXT REFERENCES sop_rules(id),
  rule_code           TEXT NOT NULL,
  sop_defined         INTEGER NOT NULL DEFAULT 1 CHECK (sop_defined IN (0,1)),
  category            TEXT NOT NULL,
  severity            TEXT NOT NULL CHECK (severity IN ('critical','major','minor','opportunity_for_improvement')),
  finding_type        TEXT NOT NULL CHECK (finding_type IN ('confirmed','potential','needs_review')),
  confidence          REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  matched_text        TEXT,
  reason              TEXT NOT NULL,
  evidence_json       TEXT NOT NULL DEFAULT '{}',
  recommended_reply   TEXT,
  rule_set_version    INTEGER NOT NULL,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_qa_findings_session ON qa_findings (session_id);

-- Engine output is read-only once written.
CREATE TRIGGER trg_qa_findings_no_update
BEFORE UPDATE ON qa_findings
BEGIN
  SELECT RAISE(ABORT, 'qa_findings: engine findings are read-only');
END;
-- Findings may be replaced on re-detection, but never once a human has reviewed them.
CREATE TRIGGER trg_qa_findings_keep_reviewed
BEFORE DELETE ON qa_findings
FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM qa_reviews r WHERE r.finding_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'qa_findings: reviewed findings cannot be deleted');
END;

CREATE TABLE qa_reviews (
  id                  TEXT PRIMARY KEY,
  finding_id          TEXT REFERENCES qa_findings(id),
  session_id          TEXT NOT NULL REFERENCES chat_sessions(id),
  reviewer_id         TEXT NOT NULL REFERENCES users(id),
  decision            TEXT NOT NULL CHECK (decision IN ('confirmed','rejected','severity_changed','commented','overridden','reviewed')),
  new_severity        TEXT CHECK (new_severity IN ('critical','major','minor','opportunity_for_improvement')),
  new_status          TEXT CHECK (new_status IN ('pass','fail','review')),
  comment             TEXT,
  override_reason     TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (decision <> 'overridden' OR (override_reason IS NOT NULL AND length(trim(override_reason)) > 0)),
  CHECK (decision <> 'severity_changed' OR new_severity IS NOT NULL)
);
CREATE INDEX idx_qa_reviews_finding ON qa_reviews (finding_id);

CREATE TRIGGER trg_qa_reviews_no_update
BEFORE UPDATE ON qa_reviews
BEGIN
  SELECT RAISE(ABORT, 'qa_reviews: review history is append-only');
END;
CREATE TRIGGER trg_qa_reviews_no_delete
BEFORE DELETE ON qa_reviews
BEGIN
  SELECT RAISE(ABORT, 'qa_reviews: review history is append-only');
END;

-- ---------------------------------------------------------------- translation cache
CREATE TABLE translations (
  session_id          TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  target_lang         TEXT NOT NULL,
  translated_json     TEXT NOT NULL,          -- { "<seq>": "<translated text>" }
  neurons             REAL NOT NULL DEFAULT 0,
  created_by          TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (session_id, target_lang)
) WITHOUT ROWID;

-- ---------------------------------------------------------------- aggregates
CREATE TABLE daily_stats (
  date                TEXT NOT NULL,
  agent_id            TEXT NOT NULL REFERENCES agents(id),
  team_id             TEXT,
  chats               INTEGER NOT NULL DEFAULT 0,
  pass                INTEGER NOT NULL DEFAULT 0,
  fail                INTEGER NOT NULL DEFAULT 0,
  review              INTEGER NOT NULL DEFAULT 0,
  findings            INTEGER NOT NULL DEFAULT 0,
  critical            INTEGER NOT NULL DEFAULT 0,
  major               INTEGER NOT NULL DEFAULT 0,
  minor               INTEGER NOT NULL DEFAULT 0,
  ofi                 INTEGER NOT NULL DEFAULT 0,
  sop_checks          INTEGER NOT NULL DEFAULT 0,
  sop_violations      INTEGER NOT NULL DEFAULT 0,
  score_sum           REAL NOT NULL DEFAULT 0,
  by_category_json    TEXT NOT NULL DEFAULT '{}',
  rule_hits_json      TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (date, agent_id)
) WITHOUT ROWID;

-- ---------------------------------------------------------------- billing protection
CREATE TABLE usage_counters (
  period              TEXT NOT NULL,          -- YYYY-MM-DD (UTC) or YYYY-MM
  metric              TEXT NOT NULL,
  used                REAL NOT NULL DEFAULT 0,
  reserved            REAL NOT NULL DEFAULT 0,
  reconciled          REAL,                   -- account-level figure from Cloudflare analytics, if available
  paused_at           TEXT,
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (period, metric),
  CHECK (used >= 0 AND reserved >= 0)
) WITHOUT ROWID;

CREATE TABLE usage_user_daily (
  period              TEXT NOT NULL,
  user_id             TEXT NOT NULL,
  metric              TEXT NOT NULL,
  used                REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (period, user_id, metric)
) WITHOUT ROWID;

CREATE TABLE files (
  r2_key              TEXT PRIMARY KEY,
  size_bytes          INTEGER NOT NULL CHECK (size_bytes >= 0),
  kind                TEXT NOT NULL CHECK (kind IN ('sop_original','sop_text','import_original','archive','report')),
  sha256              TEXT,
  created_by          TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at          TEXT
) WITHOUT ROWID;

-- ---------------------------------------------------------------- reports, audit, settings
CREATE TABLE qa_reports (
  id                  TEXT PRIMARY KEY,
  report_type         TEXT NOT NULL,
  period_start        TEXT NOT NULL,
  period_end          TEXT NOT NULL,
  filters_json        TEXT NOT NULL DEFAULT '{}',
  export_format       TEXT CHECK (export_format IN ('pdf','xlsx')),
  created_by          TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE audit_logs (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id            TEXT,
  action              TEXT NOT NULL,
  entity_type         TEXT NOT NULL,
  entity_id           TEXT,
  detail_json         TEXT NOT NULL DEFAULT '{}',
  ip                  TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_audit_logs_entity ON audit_logs (entity_type, entity_id);

CREATE TRIGGER trg_audit_logs_no_update
BEFORE UPDATE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs: append-only');
END;
CREATE TRIGGER trg_audit_logs_no_delete
BEFORE DELETE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs: append-only');
END;

CREATE TABLE app_settings (
  key                 TEXT PRIMARY KEY,
  value_json          TEXT NOT NULL,
  updated_by          TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) WITHOUT ROWID;
