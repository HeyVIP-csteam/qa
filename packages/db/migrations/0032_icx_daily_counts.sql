-- Chats per day and currency as ICX Genie's own Conversation Report counts them (total, agent-handled,
-- bot-only), to check that the QA system read every chat. Past days are asked once; today is refreshed.
CREATE TABLE IF NOT EXISTS icx_daily_counts (
  date          TEXT NOT NULL,       -- GMT+8 day
  workspace_key TEXT NOT NULL,       -- INR, PKR
  total         INTEGER NOT NULL,
  agent         INTEGER NOT NULL,
  bot           INTEGER NOT NULL,
  fetched_at    TEXT NOT NULL,
  PRIMARY KEY (date, workspace_key)
) WITHOUT ROWID;
