-- ICX has about 7,000 chats a day; 4 a minute could not keep up. Read 10 chats a minute and only
-- count bot-only chats (they are never scored), so every agent chat is read.
UPDATE app_settings
   SET value_json = json_set(value_json, '$.sessionsPerRun', 10, '$.readBotOnly', json('false')),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'icx_reader';
