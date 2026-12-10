-- "Active now" read the wrong field (online instead of On duty): start again with the On duty status.
UPDATE agents SET icx_online = NULL;
DELETE FROM icx_state WHERE key IN ('presence_at', 'presence_tried_at', 'presence_error');
