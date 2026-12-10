-- The re-check cursor is now "date|chat id" (newest days first): the old cursor is cleared so it starts again from today.
DELETE FROM icx_state WHERE key = 'recheck_rule_cursor';
