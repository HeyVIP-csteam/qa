-- The agent's real name as the team's own records use it (Google Sheet "CS Name"), set by hand in Agents & Teams.
-- ICX shows a display name ("Arna", "Aishu"); mistake notifications and the Sheet use the real name when it is set.
ALTER TABLE agents ADD COLUMN real_name TEXT;
