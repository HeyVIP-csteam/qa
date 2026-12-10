-- Chats queued by "Read missing chats" are read after new chats, and only with spare daily capacity.
ALTER TABLE icx_queue ADD COLUMN low_priority INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_icx_queue_order ON icx_queue (status, low_priority, activity_ms);
