-- "Share only the chat's own brand": brand names inside links / domains count (e.g. superbajiply.com in a
-- Darazplay chat), and more brands are known (Super Baji, Betvisa, Baji Live, Jeetbuzz, Six6s, Krikya, Jaya9,
-- Babu88, Marvelbet). Unreviewed chats of the last 31 days are checked again.
UPDATE sop_rules
   SET sop_excerpt = 'Wrong brand information: the agent must not share links or information of another brand (e.g. a Crickex chat with Mostplay or BetJili information, or a Darazplay chat with a Super Baji link such as superbajiply.com; Crickex links are ingo1.com/cx…).',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND title = 'Share only the chat''s own brand';
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('recheck_all_before', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
