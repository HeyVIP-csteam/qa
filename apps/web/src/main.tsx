import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Navigate, RouterProvider, createBrowserRouter } from 'react-router';
import { AppShell } from './components/AppShell';
import { Placeholder } from './pages/Placeholder';
import { Setup } from './pages/Setup';
import { SystemStatus } from './pages/SystemStatus';
import './index.css';

const router = createBrowserRouter([
  {
    path: '/',
    element: <AppShell />,
    children: [
      { index: true, element: <Navigate to="/dashboard" replace /> },
      { path: 'dashboard', element: <Placeholder title="Dashboard" milestone={4} /> },
      { path: 'monitoring', element: <Placeholder title="Chat Monitoring" milestone={6} /> },
      { path: 'review', element: <Placeholder title="Review Queue" milestone={6} /> },
      { path: 'imports', element: <Placeholder title="Chat Import" milestone={5} /> },
      { path: 'sop', element: <Placeholder title="SOP Management" milestone={7} /> },
      { path: 'reports', element: <Placeholder title="QA Reports" milestone={10} /> },
      { path: 'agents', element: <Placeholder title="Agents & Teams" milestone={3} /> },
      { path: 'admin/users', element: <Placeholder title="Users & Roles" milestone={3} /> },
      { path: 'admin/usage', element: <Placeholder title="Free-tier Usage" milestone={4} /> },
      { path: 'admin/settings', element: <Placeholder title="Settings" milestone={4} /> },
      { path: 'system', element: <SystemStatus /> },
      { path: 'setup', element: <Setup /> },
      { path: '*', element: <Placeholder title="Not found" milestone={0} /> },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
