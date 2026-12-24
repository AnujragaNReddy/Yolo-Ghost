import { lazy, Suspense } from 'react';
import { createBrowserRouter, createRoutesFromElements, Navigate, Outlet, Route, RouterProvider } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { ThemeProvider } from './context/ThemeContext.jsx';
import { SocketProvider } from './context/SocketContext.jsx';
import { GhostProvider } from './context/GhostContext.jsx';
import Layout from './components/Layout.jsx';
import LoginPage from './pages/LoginPage.jsx';
import RegisterPage from './pages/RegisterPage.jsx';
import Dashboard from './pages/Dashboard.jsx';
import AgentsPage from './pages/AgentsPage.jsx';
import WorkflowsPage from './pages/WorkflowsPage.jsx';
import RunsPage from './pages/RunsPage.jsx';
import RunDetail from './pages/RunDetail.jsx';
import ApprovalsPage from './pages/ApprovalsPage.jsx';
import DevicesPage from './pages/DevicesPage.jsx';
import SettingsPage from './pages/SettingsPage.jsx';
import TasksPage from './pages/TasksPage.jsx';
import SkillsPage from './pages/SkillsPage.jsx';

// The canvas library is big; load it only when the builder opens.
const WorkflowBuilder = lazy(() => import('./pages/builder/WorkflowBuilder.jsx'));

function RequireAuth({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="loading-screen">Loading…</div>;
  if (!user) return <Navigate to="/login" replace />;
  return children;
}

function RedirectIfAuthed({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="loading-screen">Loading…</div>;
  if (user) return <Navigate to="/" replace />;
  return children;
}

function Root() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <Outlet />
      </AuthProvider>
    </ThemeProvider>
  );
}

const router = createBrowserRouter(
  createRoutesFromElements(
    <Route element={<Root />}>
      <Route path="/login" element={<RedirectIfAuthed><LoginPage /></RedirectIfAuthed>} />
      <Route path="/register" element={<RedirectIfAuthed><RegisterPage /></RedirectIfAuthed>} />
      {/* Where Yolo-Auth sends the browser back; AuthProvider reads the code. */}
      <Route path="/auth/done" element={<Navigate to="/" replace />} />
      <Route
        element={
          <RequireAuth>
            <SocketProvider>
              <GhostProvider>
                <Layout />
              </GhostProvider>
            </SocketProvider>
          </RequireAuth>
        }
      >
        <Route index element={<Dashboard />} />
        <Route path="agents" element={<AgentsPage />} />
        <Route path="workflows" element={<WorkflowsPage />} />
        <Route path="workflows/:id" element={<Suspense fallback={<div className="loading-screen">Loading builder…</div>}><WorkflowBuilder /></Suspense>} />
        <Route path="runs" element={<RunsPage />} />
        <Route path="runs/:id" element={<RunDetail />} />
        <Route path="approvals" element={<ApprovalsPage />} />
        <Route path="tasks" element={<TasksPage />} />
        <Route path="skills" element={<SkillsPage />} />
        <Route path="devices" element={<DevicesPage />} />
        <Route path="settings" element={<SettingsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Route>
  ),
  { future: { v7_relativeSplatPath: true } }
);

export default function App() {
  return <RouterProvider router={router} future={{ v7_startTransition: true }} />;
}
