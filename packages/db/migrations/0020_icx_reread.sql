-- "Read again": queued chats that were already stored and are read again on purpose.
ALTER TABLE icx_queue ADD COLUMN reread INTEGER NOT NULL DEFAULT 0;
