-- Teams read from ICX Genie ("Sync teams from ICX" on Agents & Teams).
-- icx_team_id links a team to its ICX team; brand and workspace are shown next to the name.
ALTER TABLE teams ADD COLUMN icx_team_id TEXT;
ALTER TABLE teams ADD COLUMN brand TEXT;
ALTER TABLE teams ADD COLUMN workspace TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_teams_icx_team_id ON teams (icx_team_id);
