-- ICX's chat list shows only each player's latest chat, so a player's earlier chats were never read (most of the
-- "missing" agent chats). One pass over the players of the last 8 days finds them in their history and queues them.
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('earlier_chats_scan', '{}');
