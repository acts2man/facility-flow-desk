import React, { Suspense } from 'react';
import PreAuthBoot from '@/PreAuthBoot';

// Login-first boot: PreAuthBoot only loads Supabase + the Login page, then
// lazy-loads the full CRM provider tree once a session exists. This keeps the
// Lovable preview from having to compile the entire app before showing the
// sign-in screen.
//
// ── /pay/<token> — the family-facing hosted checkout ─────────────────────────
// Families paying an invoice have NO CRM login and must never touch the auth
// boot at all: PreAuthBoot's job is to find a session, and there is never going
// to be one here. So the branch is decided ONCE at module scope, before React
// renders, and the pay page is lazy — its bundle (Stripe Elements and all) is
// fetched only on this route, and the CRM provider tree (AuthenticatedApp) is
// never loaded on it.
//
// PreAuthBoot stays a STATIC import on purpose: making it lazy would put a
// second network round trip in front of the sign-in screen for every CRM user,
// which is exactly the cost this file was written to avoid. The else-branch
// behaviour is therefore byte-for-byte what it was before, and PreAuthBoot.jsx
// itself is untouched.
const IS_PAY_ROUTE =
  typeof window !== 'undefined' && window.location.pathname.startsWith('/pay/');

const PayPage = React.lazy(() => import('@/pages/PayPage'));

export default function App() {
  if (!IS_PAY_ROUTE) return <PreAuthBoot />;

  return (
    <Suspense fallback={<div style={{ minHeight: '100vh', background: '#f8fafc' }} />}>
      <PayPage />
    </Suspense>
  );
}
