-- Three roles only: Owner (stored as super_admin), Admin, Team Leader.
-- QA Manager, QA Reviewer and Viewer are retired: no user can hold them (see below) and they are no
-- longer shown or assignable. The unused import permission is removed.

DELETE FROM role_permissions WHERE permission = 'imports.create';

-- Admin now does all QA work. Owner-only: permissions.manage and settings.usage_limits.
INSERT OR IGNORE INTO role_permissions (role, permission) VALUES
  ('admin', 'dashboard.view'),
  ('admin', 'chats.view'),
  ('admin', 'chats.translate'),
  ('admin', 'qa.reevaluate'),
  ('admin', 'qa.review'),
  ('admin', 'qa.override_session'),
  ('admin', 'sop.manage_documents'),
  ('admin', 'sop.manage_rules'),
  ('admin', 'sop.approve_rules'),
  ('admin', 'reports.view'),
  ('admin', 'reports.export'),
  ('admin', 'agents.manage'),
  ('admin', 'users.manage'),
  ('admin', 'audit.view'),
  ('admin', 'usage.view'),
  ('admin', 'settings.qa_thresholds'),
  ('admin', 'integrations.manage');

-- Existing users on retired roles: QA staff become Admin; Viewers are disabled (an Owner can re-enable them as Admin or Team Leader).
UPDATE users SET role = 'admin', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE role IN ('qa_manager', 'qa_reviewer');
UPDATE users SET status = 'disabled', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE role = 'viewer' AND status <> 'disabled';
DELETE FROM auth_sessions WHERE user_id IN (SELECT id FROM users WHERE role = 'viewer');
