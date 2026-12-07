-- 1. Business day in GMT+8: a chat belongs to the day it ENDED on in GMT+8 (was: start date in UTC).
-- 2. Each chat keeps the team its agent was in (team_id), so moving an agent never moves past results.
-- 3. content_version: the only way to change a stored chat's content is a "Read again" that finds a newer
--    version in ICX; it bumps the version. Anything else stays blocked by the trigger, as before.
-- 4. agents.kind: Agent or Bot (bots are kept out of QA scores and reports).
-- 5. agent_team_history: who moved from which team to which, and when.
-- daily_stats is emptied here and rebuilt from the stored results right after this update.
DROP TRIGGER IF EXISTS trg_chat_sessions_immutable;
ALTER TABLE chat_sessions ADD COLUMN content_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE chat_sessions ADD COLUMN team_id TEXT;
UPDATE chat_sessions SET conversation_date = date(ended_at, '+8 hours') WHERE ended_at IS NOT NULL;
UPDATE chat_sessions SET team_id = (SELECT a.team_id FROM agents a WHERE a.id = chat_sessions.agent_id);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_team ON chat_sessions (team_id);
CREATE TRIGGER trg_chat_sessions_immutable
BEFORE UPDATE ON chat_sessions
FOR EACH ROW
WHEN NEW.source IS NOT OLD.source
  OR NEW.external_chat_id IS NOT OLD.external_chat_id
  OR (NEW.content_version IS OLD.content_version AND (
       NEW.content_hash IS NOT OLD.content_hash
    OR NEW.started_at IS NOT OLD.started_at
    OR NEW.ended_at IS NOT OLD.ended_at
    OR NEW.conversation_date IS NOT OLD.conversation_date
    OR (NEW.messages_json IS NOT OLD.messages_json AND NOT (NEW.messages_json IS NULL AND NEW.archive_key IS NOT NULL))))
  OR NEW.content_version < OLD.content_version
BEGIN
  SELECT RAISE(ABORT, 'chat_sessions: original chat content is immutable');
END;

ALTER TABLE agents ADD COLUMN kind TEXT NOT NULL DEFAULT 'agent' CHECK (kind IN ('agent', 'bot'));
UPDATE agents SET kind = 'bot'
 WHERE agent_code = 'WORKFLOW_BOT' OR lower(name) LIKE '%bot%' OR lower(name) LIKE '%genie report%';

CREATE TABLE IF NOT EXISTS agent_team_history (
  id            TEXT PRIMARY KEY,
  agent_id      TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  from_team_id  TEXT,
  to_team_id    TEXT,
  source        TEXT NOT NULL CHECK (source IN ('manual', 'icx')),
  changed_by    TEXT,
  changed_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_agent_team_history_agent ON agent_team_history (agent_id, changed_at);

DELETE FROM daily_stats;
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('stats_rebuild_pending', '1');
