-- Self-set limits now stop at 90% of Cloudflare's free allowance (10% kept in reserve, was 20%).
-- Only limits still at the old defaults are moved; limits someone set by hand are kept.
UPDATE app_settings SET value_json = json_set(value_json, '$.ai_neurons.pause', 9000, '$.ai_neurons.warn', 7000)
 WHERE key = 'usage_limits' AND json_extract(value_json, '$.ai_neurons.pause') = 8000;
UPDATE app_settings SET value_json = json_set(value_json, '$.d1_rows_written.pause', 90000, '$.d1_rows_written.warn', 70000)
 WHERE key = 'usage_limits' AND json_extract(value_json, '$.d1_rows_written.pause') = 80000;
UPDATE app_settings SET value_json = json_set(value_json, '$.r2_storage_bytes.pause', 9663676416)
 WHERE key = 'usage_limits' AND json_extract(value_json, '$.r2_storage_bytes.pause') = 8589934592;
UPDATE app_settings SET value_json = json_set(value_json, '$.r2_class_a_ops.pause', 900000, '$.r2_class_a_ops.warn', 700000)
 WHERE key = 'usage_limits' AND json_extract(value_json, '$.r2_class_a_ops.pause') = 800000;
