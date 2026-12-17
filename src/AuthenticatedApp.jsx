import React from 'react';
import { BrowserRouter as Router } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from '@/components/ui/toaster';
import { queryClientInstance } from '@/lib/query-client';
import { AuthProvider } from '@/lib/AuthContext';
import { ThemeProvider } from '@/lib/ThemeContext';
import { MobileTitleProvider } from '@/contexts/MobileTitleContext';
import { MobileDrawerProvider } from '@/contexts/MobileDrawerContext';
import { PWAInstallProvider } from '@/contexts/PWAInstallContext';
import { FacilityProvider } from '@/lib/FacilityContext';
import ErrorBoundary from '@/components/ui/ErrorBoundary';
import ViewerWatermark from '@/components/security/ViewerWatermark';

const AuthenticatedRoutes = React.lazy(() => import('@/AuthenticatedRoutes'));

const AppLoadingScreen = () => (
  <div className="fixed inset-0 flex items-center justify-center bg-background">
    <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin" />
  </div>
);

// Heavy provider tree + authenticated route bundle. Only mounted by
// PreAuthBoot once a Supabase session exists, so the login screen never has
// to wait on any of this to compile.
export default function AuthenticatedApp() {
  return (
    <AuthProvider>
      <ThemeProvider>
        <QueryClientProvider client={queryClientInstance}>
          <MobileTitleProvider>
            <MobileDrawerProvider>
              <PWAInstallProvider>
                <Router>
                  <ErrorBoundary
                    title="Something went wrong."
                    message="An unexpected error interrupted the page. Reload to recover."
                  >
                    {/* FacilityProvider lives above the router outlet so the
                        active-home selection survives navigation. It reads the
                        URL (useSearchParams) so it must be inside <Router>. */}
                    <FacilityProvider>
                      <ViewerWatermark />
                      <React.Suspense fallback={<AppLoadingScreen />}>
                        <AuthenticatedRoutes />
                      </React.Suspense>
                    </FacilityProvider>
                  </ErrorBoundary>
                </Router>
                <Toaster />
              </PWAInstallProvider>
            </MobileDrawerProvider>
          </MobileTitleProvider>
        </QueryClientProvider>
      </ThemeProvider>
    </AuthProvider>
  );
}