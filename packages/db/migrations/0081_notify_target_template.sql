-- Each group can have its own Telegram message (empty = the default message).
ALTER TABLE notify_targets ADD COLUMN template TEXT;
