-- Workers AI Neurons per feature and day, so the usage page shows what used the allowance
-- (translation, AI review, pictures, voice messages).
CREATE TABLE IF NOT EXISTS usage_feature_daily (
  period  TEXT NOT NULL,
  feature TEXT NOT NULL,
  used    REAL NOT NULL DEFAULT 0,
  calls   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (period, feature)
);
-- Automatic AI review: on, at most 2,000 Neurons a day (the rest stays for translation and the buttons).
INSERT OR IGNORE INTO app_settings (key, value_json) VALUES ('ai_review', '{"auto":true,"autoDailyNeurons":2000}');
