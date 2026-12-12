-- Re-reads (player ID, unnamed agents, media) wait behind missing chats of past days: priority 2.
UPDATE icx_queue SET low_priority = 2 WHERE status = 'pending' AND reread = 1 AND low_priority = 1;
