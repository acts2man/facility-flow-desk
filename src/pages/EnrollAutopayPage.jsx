// ============================================================================
// EnrollAutopayPage — the standalone autopay sign-up at /enroll/<token>.
//
// For a resident who wants automatic monthly payments but is NOT paying an
// invoice today. Staff mint the link (mint_autopay_enroll_link) and send it;
// the token is the only identity, exactly as on /pay/<token>.
//
// ── THIS PAGE TAKES NO MONEY ────────────────────────────────────────────────
// There is no amount field, no fee, no total, and no Confirm-and-pay button,
// because there is nothing to pay. Stripe is mounted in SETUP mode: it collects
// and verifies a payment method and creates the recurring mandate without a
// charge. Nothing on this page can move a dollar, and it should stay that way —
// a page that can charge without an invoice behind it has no balance to check
// itself against.
//
// ── ACH TAKES A DETOUR ──────────────────────────────────────────────────────
// A bank account must be verified once before it can be debited off-session.
// Bank-login verification finishes inside this page; microdeposit verification
// takes a day or two and finishes in the payer's own email. The enrollment is
// RECORDED either way — the server writes the row 'paused' with a note — so
// closing this tab mid-verification does not lose the authorization. The screen
// says which of the two happened rather than claiming success for both.
//
// Same isolation rules as PayPage: no CRM providers, no Supabase client, no UI
// kit. It talks to one anonymous edge function over plain fetch.
// ============================================================================

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { loadStripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { callPortal } from '@/lib/payPortalClient';
import AutopayOptIn, { EMPTY_AUTOPAY } from '@/components/hostedpay/AutopayOptIn';

/** The token is the whole identity: /enroll/<40 hex chars>. */
function tokenFromPath() {
  const match = /^\/enroll\/([0-9a-f]{40})\/?$/.exec(window.location.pathname);
  return match ? match[1] : null;
}

function Shell({ billerName, children }) {
  const heading = String(billerName || '').trim() || 'Automatic payments';
  return (
    <div className="min-h-screen bg-slate-50 py-8 px-4">
      <div className="mx-auto w-full max-w-lg">
        <div className="rounded-2xl bg-white shadow-sm ring-1 ring-slate-200 overflow-hidden">
          <div className="bg-[#2D6C4D] px-6 py-5">
            <h1 className="text-white text-lg font-semibold">{heading}</h1>
            <p className="text-white/80 text-sm">Set up automatic monthly payments</p>
          </div>
          <div className="px-6 py-6">{children}</div>
        </div>
        <p className="mt-4 text-center text-xs text-slate-500">
          Payment methods are stored by Stripe. We never see or store your full card or account number.
        </p>
      </div>
    </div>
  );
}

function Spinner({ label }) {
  return (
    <div className="flex flex-col items-center justify-center py-12 gap-3">
      <div className="h-8 w-8 rounded-full border-4 border-slate-200 border-t-slate-700 animate-spin" />
      {label ? <p className="text-sm text-slate-500">{label}</p> : null}
    </div>
  );
}

function Notice({ tone = 'error', title, children }) {
  const tones = {
    error: 'bg-red-50 text-red-800 ring-red-200',
    info: 'bg-slate-50 text-slate-700 ring-slate-200',
  };
  return (
    <div className={`rounded-lg px-4 py-3 text-sm ring-1 ${tones[tone]}`}>
      {title ? <p className="font-semibold mb-1">{title}</p> : null}
      <div>{children}</div>
    </div>
  );
}

// ── The form ─────────────────────────────────────────────────────────────────

function EnrollForm({ token, quote, onDone }) {
  const stripe = useStripe();
  const elements = useElements();

  const [autopay, setAutopay] = useState(EMPTY_AUTOPAY);
  const [methodComplete, setMethodComplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const ready = Boolean(stripe) && methodComplete && autopay.on && Boolean(autopay.consentText);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const submitResult = await elements.submit();
      if (submitResult.error) {
        setError(submitResult.error.message || 'Please check your payment details.');
        return;
      }
      // Same trust boundary as the pay page: the browser hands over a
      // ConfirmationToken id and nothing else. The server retrieves it from
      // Stripe and reads the method type off Stripe's own response.
      const { confirmationToken, error: ctError } = await stripe.createConfirmationToken({ elements });
      if (ctError || !confirmationToken?.id) {
        setError(ctError?.message || 'We could not read your payment details. Please try again.');
        return;
      }

      const result = await callPortal('enroll_only', {
        token,
        confirmation_token_id: confirmationToken.id,
        charge_day_of_month: autopay.day,
        consent_text: autopay.consentText,
      });
      if (!result.ok) {
        setError(result.message || 'We could not save that payment method. Please try again or use another one.');
        return;
      }

      // 3DS, bank login, or microdeposit setup. The row has already been
      // written 'paused' server-side, so an abandoned challenge loses the
      // convenience, never the authorization.
      if (result.requires_action && result.client_secret) {
        const { error: actionError } = await stripe.handleNextAction({ clientSecret: result.client_secret });
        if (actionError) {
          setError(actionError.message || 'Your bank did not approve that. Please try again or use another method.');
          return;
        }
        const finalized = await callPortal('enroll_finalize', {
          token,
          setup_intent_id: result.setup_intent_id,
        });
        onDone(finalized?.ok ? finalized.autopay : result.autopay);
        return;
      }

      onDone(result.autopay);
    } catch (err) {
      setError(err?.message || 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <dl className="rounded-lg bg-slate-50 ring-1 ring-slate-200 px-4 py-3 text-sm">
        <div className="flex justify-between py-1">
          <dt className="text-slate-500">Resident</dt>
          <dd className="font-medium text-slate-900">{quote.resident_initial_lastname}</dd>
        </div>
        <div className="flex justify-between py-1">
          <dt className="text-slate-500">Billed by</dt>
          <dd className="font-medium text-slate-900 text-right">{quote.biller_name}</dd>
        </div>
      </dl>

      {quote.existing_autopay ? (
        <Notice tone="info" title="Automatic payments are already set up">
          {quote.existing_autopay.method_label} on day {quote.existing_autopay.charge_day_of_month} of each month
          {quote.existing_autopay.status === 'paused' ? ' (not active yet — awaiting verification)' : ''}.
          Adding a new method below replaces it.
        </Notice>
      ) : null}

      <div>
        <span className="block text-sm font-medium text-slate-700 mb-2">Payment method to save</span>
        <PaymentElement
          options={{ layout: 'tabs' }}
          onChange={(e) => setMethodComplete(Boolean(e?.complete))}
        />
      </div>

      {methodComplete ? (
        <AutopayOptIn
          token={token}
          minDay={quote.autopay_min_day}
          maxDay={quote.autopay_max_day}
          value={autopay}
          onChange={setAutopay}
          required
          title="Yes — pay my monthly balance automatically"
          hint="If you save a bank account, we'll need to verify it once before automatic payments start."
        />
      ) : null}

      {/* The fee policy is disclosed here too: these are the fees the FUTURE
          automatic payments will carry, and a payer authorising a recurring
          debit is entitled to know what it will cost before they authorise it. */}
      <div className="rounded-lg bg-amber-50 ring-1 ring-amber-200 px-4 py-3">
        <p className="text-xs text-amber-900">{quote.fee_policy_text}</p>
      </div>

      {error ? <Notice>{error}</Notice> : null}

      <button
        type="submit"
        disabled={!ready || busy}
        className="w-full rounded-lg bg-[#2D6C4D] px-4 py-3 text-white font-semibold disabled:opacity-60"
      >
        {busy ? 'Saving…' : 'Save payment method'}
      </button>
      <p className="text-center text-xs text-slate-500">
        Nothing is charged today.
      </p>
    </form>
  );
}

// ── Done ─────────────────────────────────────────────────────────────────────

function DonePanel({ autopay }) {
  const active = autopay?.enrolled && autopay.status === 'active';
  return (
    <div className="space-y-5">
      <div className="text-center py-2">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100">
          <svg viewBox="0 0 24 24" className="h-6 w-6 text-emerald-700" fill="none" stroke="currentColor" strokeWidth="2.5">
            <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <h2 className="text-lg font-semibold text-slate-900">
          {active ? 'Automatic payments are set up' : 'Almost done'}
        </h2>
      </div>

      {active ? (
        <Notice tone="info">
          We'll charge {autopay.method_label} on day {autopay.charge_day_of_month} of each month for that month's
          balance, at about 1:00 PM Pacific. Nothing has been charged today. You can cancel any time by contacting
          the facility.
        </Notice>
      ) : (
        <Notice tone="info" title="One more step">
          {autopay?.message
            || 'We saved your payment method. Automatic payments will start once it is verified.'}
        </Notice>
      )}
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────

export default function EnrollAutopayPage() {
  const token = useMemo(tokenFromPath, []);
  const [quote, setQuote] = useState(null);
  const [failure, setFailure] = useState(null);
  const [done, setDone] = useState(null);
  const stripePromiseRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    if (!token) {
      setFailure({ title: 'This link is not valid', message: 'Please use the link the facility sent you.' });
      return undefined;
    }
    (async () => {
      const result = await callPortal('enroll_quote', { token });
      if (cancelled) return;
      if (!result.ok) {
        setFailure({
          title: 'We could not open this enrollment link',
          message: result.message || 'Please contact the billing office.',
        });
        return;
      }
      // This LLC's own publishable key — each LLC is a separate standalone
      // Stripe account and there is no platform key to fall back on.
      stripePromiseRef.current = loadStripe(result.publishable_key);
      setQuote(result);
    })();
    return () => { cancelled = true; };
  }, [token]);

  if (failure) {
    return (
      <Shell>
        <Notice title={failure.title}>{failure.message}</Notice>
      </Shell>
    );
  }

  if (!quote) return <Shell><Spinner label="Loading…" /></Shell>;

  if (done) {
    return <Shell billerName={quote.biller_name}><DonePanel autopay={done} /></Shell>;
  }

  return (
    <Shell billerName={quote.biller_name}>
      <Elements
        stripe={stripePromiseRef.current}
        options={{
          // SETUP, not payment. There is no amount here and there must not be.
          mode: 'setup',
          currency: 'usd',
          // The method will be charged with nobody present, which is what
          // off_session declares — and it is what makes Stripe collect the
          // recurring mandate wording for a bank debit.
          setupFutureUsage: 'off_session',
          paymentMethodTypes: ['card', 'us_bank_account'],
          appearance: { theme: 'stripe', variables: { colorPrimary: '#2D6C4D' } },
        }}
      >
        <EnrollForm token={token} quote={quote} onDone={setDone} />
      </Elements>
    </Shell>
  );
}
