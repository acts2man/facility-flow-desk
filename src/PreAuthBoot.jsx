import React, { useEffect, useState, Suspense } from 'react';
import { supabase } from '@/lib/supabaseClient';
import Login from '@/pages/Login';

// Stage 1 boot. Loads ONLY supabase + Login so the Lovable preview can paint
// the sign-in screen without compiling the entire CRM provider tree first.
// The heavy authenticated app is code-split and only fetched once a session
// exists.
const AuthenticatedApp = React.lazy(() => import('@/AuthenticatedApp'));

const Spinner = () => (
  <div
    style={{
      position: 'fixed',
      inset: 0,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: '#ffffff',
    }}
  >
    <div
      style={{
        width: 32,
        height: 32,
        border: '4px solid #e2e8f0',
        borderTopColor: '#1e293b',
        borderRadius: '50%',
        animation: 'preauth-spin 0.8s linear infinite',
      }}
    />
    <style>{`@keyframes preauth-spin { to { transform: rotate(360deg); } }`}</style>
  </div>
);

export default function PreAuthBoot() {
  // undefined = still checking, null = no session, object = signed in
  const [session, setSession] = useState(undefined);

  useEffect(() => {
    let mounted = true;

    supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return;
      setSession(data?.session ?? null);
    }).catch(() => {
      if (!mounted) return;
      setSession(null);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession ?? null);
    });

    return () => {
      mounted = false;
      subscription?.unsubscribe();
    };
  }, []);

  if (session === undefined) return <Spinner />;
  if (!session) return <Login />;

  return (
    <Suspense fallback={<Spinner />}>
      <AuthenticatedApp />
    </Suspense>
  );
}