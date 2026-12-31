import type { Permission } from '@icx/shared';
import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Navigate, RouterProvider, createBrowserRouter } from 'react-router';
import { AppShell, RequirePermission } from './components/AppShell';
import { AuthProvider } from './lib/auth';
import { installDemoApi } from './demo/mock';
import { Account } from './pages/Account';
import { Agents } from './pages/Agents';
import { Dashboard } from './pages/Dashboard';
import { Login } from './pages/Login';
import { NotFound } from './pages/Placeholder';
import { SetPassword } from './pages/SetPassword';
import { Setup } from './pages/Setup';
import { SystemStatus } from './pages/SystemStatus';
import { AuditLogs } from './pages/admin/AuditLogs';
import { Monitoring } from './pages/monitoring/Monitoring';
import { SopDocument } from './pages/sop/SopDocument';
import { SopList } from './pages/sop/SopList';
import { Reports } from './pages/reports/Reports';
import { QaReportBuilder } from './pages/reports/QaReportBuilder';
import { QaOverview } from './pages/reports/QaOverview';
import { SettingsHub } from './pages/admin/SettingsHub';
import { Permissions } from './pages/admin/Permissions';

import { Usage } from './pages/admin/Usage';
import { Users } from './pages/admin/Users';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans/700.css';
import './index.css';
import { applyTheme, storedTheme } from './lib/theme';

// Apply the saved theme before the first paint.
applyTheme(storedTheme(), false);

// Preview build with sample data (VITE_DEMO=1); removed from the real build.
if (import.meta.env.VITE_DEMO === '1') installDemoApi();

const guard = (anyOf: Permission[], el: ReactNode) => <RequirePermission anyOf={anyOf}>{el}</RequirePermission>;

const router = createBrowserRouter([
  // Public pages
  { path: '/login', element: <Login /> },
  { path: '/activate', element: <SetPassword mode="activate" /> },
  { path: '/reset', element: <SetPassword mode="reset" /> },
  { path: '/setup', element: <Setup /> },
  // Signed-in pages
  {
    path: '/',
    element: <AppShell />,
    children: [
      { index: true, element: <Navigate to="/dashboard" replace /> },
      { path: 'dashboard', element: guard(['dashboard.view', 'dashboard.view_summary_only'], <Dashboard />) },
      { path: 'monitoring', element: guard(['chats.view'], <Monitoring mode="all" />) },
      { path: 'monitoring/:chatId', element: guard(['chats.view'], <Monitoring mode="all" />) },
      // The Review Queue was merged into Chat Monitoring (filter "Needs human review"); old links still open it.
      { path: 'review', element: guard(['qa.review'], <Monitoring mode="review" />) },
      { path: 'review/:chatId', element: guard(['qa.review'], <Monitoring mode="review" />) },
      { path: 'sop', element: guard(['sop.manage_documents', 'sop.manage_rules', 'sop.approve_rules'], <SopList />) },
      { path: 'sop/:docId', element: guard(['sop.manage_documents', 'sop.manage_rules', 'sop.approve_rules'], <SopDocument />) },
      { path: 'reports', element: guard(['reports.view'], <Reports />) },
      { path: 'reports/qa-report', element: guard(['chats.view'], <QaReportBuilder />) },
      { path: 'reports/overview', element: guard(['chats.view'], <QaOverview />) },
      { path: 'agents', element: guard(['agents.manage', 'chats.view', 'dashboard.view'], <Agents />) },
      { path: 'admin/users', element: guard(['users.manage'], <Users />) },
      { path: 'admin/permissions', element: guard(['permissions.manage'], <Permissions />) },
      { path: 'admin/audit-logs', element: guard(['audit.view'], <AuditLogs />) },
      // ICX Connection and Notifications are tabs of Settings now.
      { path: 'admin/icx', element: <Navigate to="/admin/settings?tab=icx" replace /> },
      { path: 'admin/notifications', element: <Navigate to="/admin/settings?tab=notifications" replace /> },
      { path: 'admin/integrations', element: <Navigate to="/admin/settings?tab=icx" replace /> },
      { path: 'admin/usage', element: guard(['usage.view'], <Usage />) },
      { path: 'admin/settings', element: guard(['settings.usage_limits', 'settings.qa_thresholds', 'integrations.manage'], <SettingsHub />) },
      { path: 'account', element: <Account /> },
      { path: 'system', element: <SystemStatus /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  </StrictMode>,
);
