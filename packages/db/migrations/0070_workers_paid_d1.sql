-- The account is on Cloudflare Workers Paid (confirmed by the owner, 13 Dec 2026). That plan includes 50 million
-- D1 rows written and 25 billion rows read a month at no extra cost, so the self-set daily D1 limits can be far
-- higher than the free plan's (which kept the reading of missing chats waiting): written 1,000,000 a day
-- (~31 M a month), read 400 M a day (~12.4 B a month). Both stay well inside what is included: $0 extra.
-- Workers AI is not changed (beyond its free daily Neurons it is billed).
INSERT OR REPLACE INTO app_settings (key, value_json) VALUES ('cloudflare_plan', '"paid"');
INSERT OR IGNORE INTO app_settings (key, value_json) VALUES ('usage_limits', '{}');
UPDATE app_settings
   SET value_json = json_set(value_json,
         '$.d1_rows_written', json('{"warn":800000,"pause":1000000}'),
         '$.d1_rows_read', json('{"warn":300000000,"pause":400000000}')),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'usage_limits';
