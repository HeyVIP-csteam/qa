-- Online status and last activity of each agent, as ICX Genie shows them (Team settings → members),
-- refreshed by the trigger every 15 minutes.
ALTER TABLE agents ADD COLUMN icx_online INTEGER;
ALTER TABLE agents ADD COLUMN icx_last_active TEXT;
