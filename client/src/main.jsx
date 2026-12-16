import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import './app.css';
import './extra.css';
import './themes.css';
import { applyTheme, effectiveTheme } from './themes';
import { api } from './api';
import Layout, { AuthCtx } from './components/Layout';
import { ToastProvider, Loading } from './components/ui';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import { ProjectList, ProjectForm, ProjectView } from './pages/Projects';
import { ClientList, ClientForm, ClientView } from './pages/Clients';
import { TeamList, TeamForm } from './pages/Teams';
import { PeopleList, PersonForm } from './pages/People';
import BulkPeople from './pages/BulkPeople';
import FaceCallback from './pages/FaceCallback';
import { MyWork, Timesheet, Reports } from './pages/Work';
import Chat from './pages/Chat';
import { TaskView, AllTasks } from './pages/Tasks';
import Leave from './pages/Leave';
import { ChecklistList, ChecklistForm, ChecklistView, ChecklistRun } from './pages/Checklists';
import Support from './pages/Support';
import { SheetList, SheetView } from './pages/Sheets';
import Workload from './pages/Workload';
import Assistant from './pages/Assistant';
import { WorkflowList, WorkflowForm } from './pages/Workflows';
import { Profile, Notifications, NotFound } from './pages/Misc';

function App() {
  const [user, setUser] = useState(undefined);
  const refresh = useCallback(() => api.get('/auth/me').then((r) => setUser(r.user)).catch(() => setUser(null)), []);
  useEffect(() => {
    refresh();
    const out = () => setUser(null);
    const must = () => refresh();
    window.addEventListener('diq:logout', out); window.addEventListener('diq:mustchange', must);
    return () => { window.removeEventListener('diq:logout', out); window.removeEventListener('diq:mustchange', must); };
  }, [refresh]);
  useEffect(() => {                                   // signed in: own theme or company default; login page: company default
    if (user) applyTheme(effectiveTheme(user));
    else if (user === null) api.get('/auth/theme').then((r) => applyTheme(r.company_theme)).catch(() => {});
  }, [user]);
  const logout = async () => { await api.post('/auth/logout').catch(() => {}); setUser(null); };

  if (user === undefined) return <Loading />;
  if (window.location.pathname === '/face-callback') return <FaceCallback />;
  if (!user) return <Routes><Route path="*" element={<Login onLogin={setUser} />} /></Routes>;
  return <AuthCtx.Provider value={{ user, refresh }}>
    <Routes>
      <Route element={<Layout user={user} onLogout={logout} onUserChanged={refresh} />}>
        <Route index element={<Dashboard />} />
        <Route path="projects" element={<ProjectList />} />
        <Route path="projects/pool" element={<ProjectList pool />} />
        <Route path="projects/new" element={<ProjectForm />} />
        <Route path="projects/:id" element={<ProjectView />} />
        <Route path="projects/:id/edit" element={<ProjectForm />} />
        <Route path="clients" element={<ClientList />} />
        <Route path="clients/new" element={<ClientForm />} />
        <Route path="clients/:id" element={<ClientView />} />
        <Route path="clients/:id/edit" element={<ClientForm />} />
        <Route path="teams" element={<TeamList />} />
        <Route path="teams/new" element={<TeamForm />} />
        <Route path="teams/:id/edit" element={<TeamForm />} />
        <Route path="people" element={<PeopleList />} />
        <Route path="people/new" element={<PersonForm />} />
        <Route path="people/bulk" element={<BulkPeople />} />
        <Route path="people/:id/edit" element={<PersonForm />} />
        <Route path="workflows" element={<WorkflowList />} />
        <Route path="workflows/new" element={<WorkflowForm />} />
        <Route path="workflows/:id/edit" element={<WorkflowForm />} />
        <Route path="chat" element={<Chat />} />
        <Route path="my-work" element={<MyWork />} />
        <Route path="tasks" element={<AllTasks />} />
        <Route path="tasks/:id" element={<TaskView />} />
        <Route path="timesheet" element={<Timesheet />} />
        <Route path="checklists" element={<ChecklistList />} />
        <Route path="checklists/new" element={<ChecklistForm />} />
        <Route path="checklists/:id" element={<ChecklistView />} />
        <Route path="checklists/:id/edit" element={<ChecklistForm />} />
        <Route path="checklists/:id/run" element={<ChecklistRun />} />
        <Route path="support" element={<Support />} />
        <Route path="sheets" element={<SheetList />} />
        <Route path="sheets/:id" element={<SheetView />} />
        <Route path="workload" element={<Workload />} />
        <Route path="assistant" element={<Assistant />} />
        <Route path="leave" element={<Leave />} />
        <Route path="leave/:view" element={<Leave />} />
        <Route path="reports" element={<Reports />} />
        <Route path="profile" element={<Profile />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="login" element={<Navigate to="/" replace />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  </AuthCtx.Provider>;
}

createRoot(document.getElementById('root')).render(
  <StrictMode><BrowserRouter><ToastProvider><App /></ToastProvider></BrowserRouter></StrictMode>,
);
