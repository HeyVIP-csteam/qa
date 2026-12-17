-- Internal / Outsource is set per agent (Agents & Teams → Edit), not per team: a confirmed mistake goes to the
-- Telegram group (and Sheet) of its agent's currency and type. Every agent starts "Not set"; the team setting
-- is no longer used.
ALTER TABLE agents ADD COLUMN agent_type TEXT CHECK (agent_type IN ('internal', 'outsource'));
UPDATE teams SET team_type = NULL;
