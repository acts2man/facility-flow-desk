import React from 'react';
import { BrowserRouter as Router } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from '@/components/ui/toaster';
import { queryClientInstance } from '@/lib/query-client';
import { AuthProvider, useAuth } from '@/lib/AuthContext';
import { MobileTitleProvider } from '@/contexts/MobileTitleContext';
import { MobileDrawerProvider } from '@/contexts/MobileDrawerContext';
import { PWAInstallProvider } from '@/contexts/PWAInstallContext';
import ErrorBoundary from '@/components/ui/ErrorBoundary';
import Login from '@/pages/Login';

const AuthenticatedRoutes = React.lazy(() => import('@/AuthenticatedRoutes'));

const AppLoadingScreen = () => (
  <div className="fixed inset-0 flex items-center justify-center bg-background">
    <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin" />
  </div>
);

const AuthGate = () => {
  const { isAuthenticated } = useAuth();

  // Render the Supabase login before importing the CRM route bundle. This keeps
  // the preview/editor from needing to build hundreds of authenticated-only
  // modules just to reach the sign-in screen.
  if (!isAuthenticated) return <Login />;

  return (
    <React.Suspense fallback={<AppLoadingScreen />}>
      <AuthenticatedRoutes />
    </React.Suspense>
  );
};

function App() {
  return (
    <AuthProvider>
      <QueryClientProvider client={queryClientInstance}>
        <MobileTitleProvider>
          <MobileDrawerProvider>
            <PWAInstallProvider>
              <Router>
                <ErrorBoundary
                  title="Something went wrong."
                  message="An unexpected error interrupted the page. Reload to recover."
                >
                  <AuthGate />
                </ErrorBoundary>
              </Router>
              <Toaster />
            </PWAInstallProvider>
          </MobileDrawerProvider>
        </MobileTitleProvider>
      </QueryClientProvider>
    </AuthProvider>
  );
}

export default App;