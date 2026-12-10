-- On duty: the ICX team panel reads GET /api/v1/workspaces/{ws}/members with no paging; the saved path and the
-- earlier error are cleared so it is read again now.
DELETE FROM icx_state WHERE key IN ('members_path', 'presence_tried_at', 'presence_error');
