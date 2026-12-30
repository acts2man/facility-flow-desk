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
//
// ── /enroll/<token> — autopay sign-up with no invoice ───────────────────────
// Same posture, same reasoning, its own lazy chunk: a resident enrolling in
// automatic payments has no CRM login either, and the two pages are reached by
// different people at different times, so they do not share a bundle.
//
// ── /pay-pni/<token> — the same, for a personal-needs balance ───────────────
// Third public route, same posture, its own lazy chunk. The prefix is distinct
// from '/pay/' rather than nested under it, so a PNI token can never be routed
// to the invoice page (and the '/pay/' test below is unchanged — '/pay-pni/'
// does not start with '/pay/').
const path = typeof window !== 'undefined' ? window.location.pathname : '';
const IS_PAY_ROUTE = path.startsWith('/pay/');
const IS_PNI_PAY_ROUTE = path.startsWith('/pay-pni/');
const IS_ENROLL_ROUTE = path.startsWith('/enroll/');
// /privacy — the public Privacy Policy. Static text, no login, no Supabase.
// Matches '/privacy' and '/privacy/' only, so no other path can reach it.
const IS_PRIVACY_ROUTE = path === '/privacy' || path === '/privacy/';
// /tax-info/<token> — the electronic W-9 for a 1099 payee with no CRM login.
// The one-time link token is the only identity; the page talks to one edge
// function (tax-info-portal) over plain fetch and shows nothing stored.
const IS_TAX_INFO_ROUTE = path.startsWith('/tax-info/');

const PayPage = React.lazy(() => import('@/pages/PayPage'));
const PniPayPage = React.lazy(() => import('@/pages/PniPayPage'));
const EnrollAutopayPage = React.lazy(() => import('@/pages/EnrollAutopayPage'));
const PrivacyPolicy = React.lazy(() => import('@/pages/PrivacyPolicy'));
const TaxInfoPage = React.lazy(() => import('@/pages/TaxInfoPage'));

export default function App() {
  if (!IS_PAY_ROUTE && !IS_PNI_PAY_ROUTE && !IS_ENROLL_ROUTE && !IS_PRIVACY_ROUTE && !IS_TAX_INFO_ROUTE) return <PreAuthBoot />;

  return (
    <Suspense fallback={<div style={{ minHeight: '100vh', background: '#f8fafc' }} />}>
      {IS_TAX_INFO_ROUTE ? (
        <TaxInfoPage />
      ) : IS_PRIVACY_ROUTE ? (
        <PrivacyPolicy />
      ) : IS_PAY_ROUTE ? (
        <PayPage />
      ) : IS_PNI_PAY_ROUTE ? (
        <PniPayPage />
      ) : (
        <EnrollAutopayPage />
      )}
    </Suspense>
  );
}
