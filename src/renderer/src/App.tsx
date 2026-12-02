import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthCtx, useAuth, useAuthProvider } from './api/hooks';
import { Rail } from './components/Rail';
import { PiiScanner } from './components/PiiScanner';
import { SetupPage } from './pages/Setup';
import { LoginPage } from './pages/Login';
import { GuidesPage } from './pages/Guides';
import { EditorPage } from './pages/Editor';
import { ReaderPage } from './pages/Reader';
import { SettingsPage } from './pages/Settings';
import { WorkspacesPage } from './pages/Workspaces';
import { CapturePage } from './pages/Capture';
import { VideoPlayerPage } from './pages/VideoPlayer';
import { AnalyticsPage } from './pages/Analytics';
import { InviteAcceptPage } from './pages/InviteAccept';
import { OrgAdminPage } from './pages/OrgAdmin';
import { AuditLogPage } from './pages/AuditLog';
import { PrivacyPage } from './pages/Privacy';
import type { ReactNode } from 'react';

function Protected({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  return (
    <div className="shell">
      <Rail />
      <PiiScanner />
      <main className="main">{children}</main>
    </div>
  );
}

function Router() {
  const { loading, needsSetup, user } = useAuth();
  if (loading || needsSetup === null) {
    return (
      <div className="auth-page">
        <div className="panel auth-card">
          <div className="skeleton" />
          <div className="skeleton" />
          <div className="skeleton" />
        </div>
      </div>
    );
  }
  if (needsSetup) return <SetupPage />;
  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/guides" replace /> : <LoginPage />} />
      <Route
        path="/guides"
        element={
          <Protected>
            <GuidesPage />
          </Protected>
        }
      />
      <Route
        path="/guides/:id/edit"
        element={
          <Protected>
            <EditorPage />
          </Protected>
        }
      />
      <Route
        path="/guides/:id"
        element={
          <Protected>
            <ReaderPage />
          </Protected>
        }
      />
      <Route
        path="/workspaces"
        element={
          <Protected>
            <WorkspacesPage />
          </Protected>
        }
      />
      <Route
        path="/capture"
        element={
          <Protected>
            <CapturePage />
          </Protected>
        }
      />
      <Route
        path="/videos/:id"
        element={
          <Protected>
            <VideoPlayerPage />
          </Protected>
        }
      />
      <Route
        path="/analytics"
        element={
          <Protected>
            <AnalyticsPage />
          </Protected>
        }
      />
      <Route path="/invite/:token" element={<InviteAcceptPage />} />
      <Route
        path="/org"
        element={
          <Protected>
            <OrgAdminPage />
          </Protected>
        }
      />
      <Route
        path="/audit"
        element={
          <Protected>
            <AuditLogPage />
          </Protected>
        }
      />
      <Route
        path="/privacy"
        element={
          <Protected>
            <PrivacyPage />
          </Protected>
        }
      />
      <Route
        path="/settings/:section?"
        element={
          <Protected>
            <SettingsPage />
          </Protected>
        }
      />
      <Route path="*" element={<Navigate to="/guides" replace />} />
    </Routes>
  );
}

export function App() {
  const auth = useAuthProvider();
  return (
    <AuthCtx.Provider value={auth}>
      <HashRouter>
        <Router />
      </HashRouter>
    </AuthCtx.Provider>
  );
}
