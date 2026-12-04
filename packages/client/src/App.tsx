import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './hooks/useAuth';
import { SetupPage } from './pages/SetupPage';
import { LoginPage } from './pages/LoginPage';
import { MainLayout } from './pages/MainLayout';
import { ProxyDetectionToast } from './components/ProxyDetectionToast';
import { useT } from './i18n';

export function App() {
  const t = useT();
  const { user, loading, needsSetup, embedded } = useAuth();
  const { search } = useLocation();

  if (loading || needsSetup === null) {
    return (
      <div className="flex items-center justify-center h-screen bg-surface">
        <div className="text-text-secondary text-lg">{t('Loading...')}</div>
      </div>
    );
  }

  // Embedded in Roost: the host owns authentication. Never render the login/setup pages; if the
  // identity header is missing the instance is unreachable from the host's iframe, so say so.
  if (embedded) {
    if (!user) {
      return (
        <div className="flex items-center justify-center h-screen bg-surface">
          <div className="max-w-md mx-4 text-center">
            <h1 className="text-lg font-semibold text-text-primary mb-2">
              {t('Unable to connect to Roost workspace')}
            </h1>
            <p className="text-sm text-text-secondary">
              {t('OwlGate is embedded in Roost but no authenticated host session was found. Reopen the Hosts section from Roost.')}
            </p>
          </div>
        </div>
      );
    }
    return (
      <>
        <ProxyDetectionToast />
        <Routes>
          {/* No local login: sending /login back to the app keeps the URL clean. */}
          <Route path="/login" element={<Navigate to="/" replace />} />
          <Route path="/*" element={<MainLayout />} />
        </Routes>
      </>
    );
  }

  if (needsSetup) {
    return (
      <Routes>
        <Route path="*" element={<SetupPage />} />
      </Routes>
    );
  }

  if (!user) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        {/* Keep the query string: the SSO callback lands on /?sso_error=… and LoginPage reads it */}
        <Route path="*" element={<Navigate to={{ pathname: '/login', search }} replace />} />
      </Routes>
    );
  }

  // When logged in, redirect "/login" → Root / so the URL doesn't stay as "/login" after auth
  return (
    <>
      <ProxyDetectionToast />
      <Routes>
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route path="/*" element={<MainLayout />} />
      </Routes>
    </>
  );
}
