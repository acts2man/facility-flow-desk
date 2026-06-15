import React, { useEffect, useState, useRef, Suspense } from 'react';
import { supabase } from '@/lib/supabaseClient';
import Login from '@/pages/Login';
import ResetPassword from '@/pages/ResetPassword';
import MfaVerify from '@/pages/MfaVerify';
import ForceMfaEnroll from '@/pages/ForceMfaEnroll';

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
  // undefined = still checking, true = aal2 required, false = good to proceed
  const [mfaRequired, setMfaRequired] = useState(undefined);
  // undefined = not yet checked, true = user must enroll TOTP before continuing,
  // false = no forced enrollment (no verified factor but profile flag is off,
  // or profile read failed — fail-open).
  const [mfaEnrollRequired, setMfaEnrollRequired] = useState(undefined);
  // Bump to force the AAL/profile gate to re-run (e.g. right after a forced
  // enrollment completes, before onAuthStateChange has fired).
  const [gateNonce, setGateNonce] = useState(0);
  // When Supabase fires PASSWORD_RECOVERY we must show the reset form even
  // though a (recovery) session exists — otherwise the user gets dropped into
  // the authenticated app without ever setting a new password.
  const [recovery, setRecovery] = useState(() => {
    const hash = typeof window !== 'undefined' ? window.location.hash || '' : '';
    return hash.includes('type=recovery') || hash.includes('error');
  });

  // The Supabase user id the MFA gate was last evaluated for. Used to ignore the
  // auth events supabase-js re-emits on tab refocus / background token refresh
  // (TOKEN_REFRESHED, and in some versions a repeat SIGNED_IN / INITIAL_SESSION)
  // for the SAME user — those must not re-run the gate. See the handler below.
  const lastGatedUserId = useRef(undefined);

  useEffect(() => {
    let mounted = true;

    supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return;
      const initial = data?.session ?? null;
      lastGatedUserId.current = initial?.user?.id ?? null;
      setSession(initial);
    }).catch(() => {
      if (!mounted) return;
      lastGatedUserId.current = null;
      setSession(null);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === 'PASSWORD_RECOVERY') setRecovery(true);

      const nextUserId = nextSession?.user?.id ?? null;

      // supabase-js re-emits auth events (TOKEN_REFRESHED, and in some versions
      // SIGNED_IN / INITIAL_SESSION) every time the tab regains focus or the
      // background auto-refresh ticker runs. None of these change the user's MFA
      // assurance level. Resetting the gate state to `undefined` on them flips
      // the render gate below to <Spinner/>, which UNMOUNTS the entire
      // authenticated app — destroying any open dialog (e.g. Create Legacy
      // Invoice) and all of its unsaved data the instant the user switches tabs
      // and comes back. So only re-run the gate when the user identity actually
      // changes: a genuine sign-in, sign-out, or account switch. (MFA
      // verification flips mfaRequired itself via MfaVerify's onVerified.)
      if (nextUserId === lastGatedUserId.current) return;

      lastGatedUserId.current = nextUserId;
      setSession(nextSession ?? null);
      setMfaRequired(undefined);
      setMfaEnrollRequired(undefined);
    });

    return () => {
      mounted = false;
      subscription?.unsubscribe();
    };
  }, []);

  // Whenever we have a session, check the assurance level. If the account has
  // a verified TOTP factor (nextLevel === 'aal2') and the current session is
  // still aal1, the user must complete the second step before we render the
  // authenticated app. This guard runs for BOTH the just-signed-in case and
  // the refresh / deep-link case — there is no path into AuthenticatedApp
  // that bypasses it.
  useEffect(() => {
    let cancelled = false;
    if (!session) {
      setMfaRequired(false);
      setMfaEnrollRequired(false);
      return;
    }
    (async () => {
      try {
        const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        if (cancelled) return;
        if (error) {
          // Fail safe: don't block the app on a transient AAL probe error.
          setMfaRequired(false);
          setMfaEnrollRequired(false);
          return;
        }
        const current = data?.currentLevel;
        const next = data?.nextLevel;
        if (current === 'aal2') {
          setMfaRequired(false);
          setMfaEnrollRequired(false);
          return;
        }
        if (current === 'aal1' && next === 'aal2') {
          // Has a verified factor — needs to enter a code.
          setMfaRequired(true);
          setMfaEnrollRequired(false);
          return;
        }
        // aal1 / aal1 — no verified factor. Check if the user's profile
        // flags forced enrollment. Fail-open on any read error so a profile
        // hiccup never traps a user out of the app.
        setMfaRequired(false);
        try {
          const userId = session?.user?.id;
          if (!userId) {
            setMfaEnrollRequired(false);
            return;
          }
          const { data: profile, error: profileErr } = await supabase
            .from('user_profile')
            .select('mfa_required')
            .eq('id', userId)
            .maybeSingle();
          if (cancelled) return;
          if (profileErr) {
            setMfaEnrollRequired(false);
            return;
          }
          setMfaEnrollRequired(profile?.mfa_required === true);
        } catch {
          if (!cancelled) setMfaEnrollRequired(false);
        }
      } catch {
        if (!cancelled) {
          setMfaRequired(false);
          setMfaEnrollRequired(false);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [session, gateNonce]);

  if (session === undefined) return <Spinner />;
  if (recovery) return <ResetPassword onDone={() => setRecovery(false)} />;
  if (!session) return <Login />;
  if (mfaRequired === undefined) return <Spinner />;
  if (mfaRequired) {
    return (
      <MfaVerify
        onVerified={() => setMfaRequired(false)}
        onCancel={() => { /* signOut already fired; onAuthStateChange will clear session */ }}
      />
    );
  }
  if (mfaEnrollRequired === undefined) return <Spinner />;
  if (mfaEnrollRequired) {
    return (
      <ForceMfaEnroll
        onEnabled={() => {
          setMfaRequired(undefined);
          setMfaEnrollRequired(undefined);
          setGateNonce((n) => n + 1);
        }}
      />
    );
  }

  return (
    <Suspense fallback={<Spinner />}>
      <AuthenticatedApp />
    </Suspense>
  );
}