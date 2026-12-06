import type { Role } from './enums';

export const PERMISSIONS = [
  'dashboard.view',
  'dashboard.view_summary_only',
  'chats.view',
  'chats.translate',
  'qa.reevaluate',
  'qa.review',
  'qa.override_session',
  'sop.manage_documents',
  'sop.manage_rules',
  'sop.approve_rules',
  'reports.view',
  'reports.export',
  'agents.manage',
  'users.manage',
  'permissions.manage',
  'audit.view',
  'usage.view',
  'settings.usage_limits',
  'settings.qa_thresholds',
  'integrations.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Default RBAC matrix. The Owner can change it at /admin/permissions (stored in role_permissions). */
export const DEFAULT_ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  super_admin: PERMISSIONS,
  // Admin does all QA work. Owner-only: changing role permissions and the usage (billing) limits.
  admin: PERMISSIONS.filter((p) => p !== 'permissions.manage' && p !== 'settings.usage_limits' && p !== 'dashboard.view_summary_only'),
  // Retired roles (kept only so old rows stay valid; not shown or assignable).
  qa_manager: [
    'dashboard.view',
    'chats.view',
    'chats.translate',
    'qa.reevaluate',
    'qa.review',
    'qa.override_session',
    'sop.manage_documents',
    'sop.manage_rules',
    'sop.approve_rules',
    'reports.view',
    'reports.export',
    'usage.view',
    'settings.qa_thresholds',
  ],
  qa_reviewer: [
    'dashboard.view',
    'chats.view',
    'chats.translate',
    'qa.reevaluate',
    'qa.review',
    'reports.view',
    'reports.export',
  ],
  // Team leaders are additionally restricted to their own team's data by the data-access layer.
  team_leader: ['dashboard.view', 'chats.view', 'chats.translate', 'reports.view', 'reports.export'],
  viewer: ['dashboard.view_summary_only', 'reports.view'],
};

/** Roles whose data access is limited to their own team. */
export const TEAM_SCOPED_ROLES: readonly Role[] = ['team_leader'];

export function hasPermission(
  role: Role,
  permission: Permission,
  matrix: Record<Role, readonly Permission[]> = DEFAULT_ROLE_PERMISSIONS,
): boolean {
  return matrix[role].includes(permission);
}
