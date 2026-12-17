-- Each team is Internal (own staff) or Outsource (partner company). Set per team in Agents & Teams;
-- QA reports, the Dashboard and the mistake notifications are split by it.
ALTER TABLE teams ADD COLUMN team_type TEXT CHECK (team_type IN ('internal', 'outsource'));
