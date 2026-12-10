-- The automatic AI review was the only thing using Workers AI Neurons on its own. It is turned off:
-- AI review now runs only when someone presses "AI review now" in a chat.
INSERT OR REPLACE INTO app_settings (key, value_json) VALUES ('ai_review', '{"auto":false,"autoDailyNeurons":2000}');
