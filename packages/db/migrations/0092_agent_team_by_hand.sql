-- An agent moved to a team by hand stays there: "Sync teams from ICX" no longer moves them
-- (an agent in teams of both currencies, e.g. "Mon AI" in INR and PKR, was put by name order).
ALTER TABLE agents ADD COLUMN team_by_hand INTEGER NOT NULL DEFAULT 0;

-- Every ICX team an agent is in (refreshed by "Sync teams from ICX"): an agent in teams of INR and PKR
-- shows both currencies and is found under either.
CREATE TABLE IF NOT EXISTS agent_icx_teams (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  team_id  TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  PRIMARY KEY (agent_id, team_id)
);
CREATE INDEX IF NOT EXISTS idx_agent_icx_teams_team ON agent_icx_teams (team_id);
