// ============================================================================
// PniPayPage — the family-facing hosted checkout at /pay-pni/<token>, for a
// resident's personal-needs (PNI) balance.
//
// The sibling of PayPage.jsx and built the same way: reached by a module-scope
// branch in App.jsx, lazy-loaded, and mounting NONE of the CRM provider tree —
// no auth context, no React Query, no router, no shadcn kit, not even the
// Supabase client. It talks to one anonymous edge function over plain fetch.
//
// PRIVACY. Facility name, the resident's FIRST INITIAL + LAST NAME, and an
// amount. This URL is a bearer token that may be forwarded, printed inside a
// statement PDF, or left open on a shared screen.
//
// ── WHAT IS DIFFERENT FROM THE INVOICE PAGE ─────────────────────────────────
//   • A RUNNING ACCOUNT, NOT AN INVOICE. There is no invoice number and no due
//     date. The amount shown is what is owed AT PAGE LOAD (purchases minus
//     deposits, from get_pni_outstanding) — a statement is a snapshot, and by
//     the time a family opens one a new purchase may have posted.
//   • NO AUTOPAY. PNI amounts vary month to month and there is no billing
//     profile to bind an authorization to, so there is no checkbox to show.
//   • NO PENDING LINE. There is no pending-payment view on this rail yet.
//
// ── WHAT IS THE SAME, AND MUST STAY THE SAME ────────────────────────────────
// The two-step flow and the reason for it: the fee depends on whether the card
// is CREDIT, which is unknowable until a method has been entered. So screen 1
// takes an amount and a method and shows the fee POLICY; screen 2 shows the
// exact fee for THAT method with an explicit confirm; screen 3 is the receipt.
// The browser never computes a fee and never sends one — it sends a
// ConfirmationToken id and the server reads the funding type off Stripe itself.
//
// Partial payments are allowed, same minimum as the invoice rail.
// ============================================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadStripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { callPortal, money, reportClientError } from '@/lib/payPortalClient';
import PayErrorBoundary from '@/components/hostedpay/PayErrorBoundary';

/** The token is the whole identity: /pay-pni/<40 hex chars>. */
function tokenFromPath() {
  const match = /^\/pay-pni\/([0-9a-f]{40})\/?$/.exec(window.location.pathname);
  return match ? match[1] : null;
}

// The header names the BILLER — the LLC that actually holds the account and its
// own Stripe account. A hardcoded org name would misattribute the charge.
function Shell({ billerName, children }) {
  const heading = String(billerName || '').trim() || 'Personal needs account';
  return (
    <div className="min-h-screen bg-slate-50 py-8 px-4">
      <div className="mx-auto w-full max-w-lg">
        <div className="rounded-2xl bg-white shadow-sm ring-1 ring-slate-200 overflow-hidden">
          <div className="bg-[#2D6C4D] px-6 py-5">
            <h1 className="text-white text-lg font-semibold">{heading}</h1>
            <p className="text-white/80 text-sm">Personal needs account payment</p>
          </div>
          <div className="px-6 py-6">{children}</div>
        </div>
        <p className="mt-4 text-center text-xs text-slate-500">
          Payments are processed by Stripe. We never see or store your full card number.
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

// "Balance owed" rather than "Balance due": this is an account, not a bill with
// a due date, and saying otherwise would invent a deadline nobody set.
function AccountSummary({ quote }) {
  return (
    <dl className="rounded-lg bg-slate-50 ring-1 ring-slate-200 px-4 py-3 text-sm">
      <div className="flex justify-between py-1">
        <dt className="text-slate-500">Resident</dt>
        <dd className="font-medium text-slate-900">{quote.resident_initial_lastname}</dd>
      </div>
      <div className="flex justify-between py-1">
        <dt className="text-slate-500">Home</dt>
        <dd className="font-medium text-slate-900 text-right">{quote.facility_clean_name || '—'}</dd>
      </div>
      <div className="flex justify-between py-1 border-t border-slate-200 mt-1 pt-2">
        <dt className="text-slate-500">Balance owed</dt>
        <dd className="font-semibold text-slate-900">{money(quote.balance_cents)}</dd>
      </div>
    </dl>
  );
}

// ── Step 1 + 2: the payment form ─────────────────────────────────────────────

function PaymentForm({ token, quote, amountCents, setAmountCents, onPaid }) {
  const stripe = useStripe();
  const elements = useElements();

  const [step, setStep] = useState('entry');   // 'entry' | 'review'
  const [prepared, setPrepared] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // Every error the payer is shown is also reported, with the SAME string, so
  // the office can see what the browser saw. Reporting is fire-and-forget.
  const showError = (stage, message, errorCode) => {
    setError(message);
    reportClientError({ token, payableType: 'pni', stage, message, errorCode });
  };

  const [amountInput, setAmountInput] = useState(() => (quote.balance_cents / 100).toFixed(2));
  const [payingFull, setPayingFull] = useState(true);

  // Elements is mounted in deferred mode, so it has to be told the amount for
  // payment-method eligibility. DISPLAY ONLY — the server recomputes the charge
  // against the live balance.
  //
  // setupFutureUsage is never set on this rail: there is no autopay on PNI, so
  // nothing here should mint a token carrying a recurring mandate.
  useEffect(() => {
    if (!elements) return;
    if (amountCents >= quote.min_payment_cents) elements.update({ amount: amountCents });
  }, [elements, amountCents, quote.min_payment_cents]);

  const applyAmount = useCallback((raw, isFull) => {
    setPayingFull(isFull);
    setAmountInput(raw);
    const parsed = Math.round(parseFloat(raw) * 100);
    if (Number.isFinite(parsed)) setAmountCents(parsed);
  }, [setAmountCents]);

  const amountError = useMemo(() => {
    if (!Number.isFinite(amountCents)) return 'Enter an amount.';
    if (amountCents < quote.min_payment_cents) return `The smallest payment we can take is ${money(quote.min_payment_cents)}.`;
    if (amountCents > quote.balance_cents) return `That's more than the ${money(quote.balance_cents)} currently owed on this account.`;
    return null;
  }, [amountCents, quote.min_payment_cents, quote.balance_cents]);

  // ── Entry → review ────────────────────────────────────────────────────────
  const handleContinue = async (e) => {
    e.preventDefault();
    if (!stripe || !elements || amountError) return;
    setBusy(true);
    setError(null);
    try {
      const submitResult = await elements.submit();
      if (submitResult.error) {
        showError('stripe_elements', submitResult.error.message || 'Please check your payment details.', submitResult.error.code);
        return;
      }
      const { confirmationToken, error: ctError } = await stripe.createConfirmationToken({ elements });
      if (ctError || !confirmationToken?.id) {
        showError('stripe_elements', ctError?.message || 'We could not read your payment details. Please try again.', ctError?.code);
        return;
      }
      const result = await callPortal('pni_prepare', {
        token,
        confirmation_token_id: confirmationToken.id,
        amount_to_pay_cents: amountCents,
      });
      if (!result.ok) {
        showError('prepare', result.message || 'We could not work out the fee for that payment method. Please try another.', result.error);
        return;
      }
      setPrepared({ ...result, confirmation_token_id: confirmationToken.id });
      setStep('review');
    } catch (err) {
      showError('prepare', err?.message || 'Something went wrong. Please try again.', err?.code || err?.name);
    } finally {
      setBusy(false);
    }
  };

  // ── Review → charge ───────────────────────────────────────────────────────
  const handleConfirm = async () => {
    if (!prepared || !stripe) return;
    setBusy(true);
    setError(null);
    try {
      const result = await callPortal('pni_pay', {
        token,
        confirmation_token_id: prepared.confirmation_token_id,
        amount_to_pay_cents: amountCents,
      });

      if (!result.ok) {
        showError('confirm', result.message || 'That payment did not go through. Please try again.', result.error);
        // A declined card is fixable in place — go back rather than reloading.
        setStep('entry');
        setPrepared(null);
        return;
      }

      // 3DS / bank verification. The server released its in-flight claim before
      // returning this, so the family can complete the challenge at their pace.
      if (result.requires_action && result.client_secret) {
        const { paymentIntent, error: actionError } = await stripe.handleNextAction({
          clientSecret: result.client_secret,
        });
        if (actionError) {
          showError('next_action', actionError.message || 'Your bank did not approve that payment. Please try again or use another method.', actionError.decline_code || actionError.code);
          setStep('entry');
          setPrepared(null);
          return;
        }
        if (paymentIntent && ['succeeded', 'processing'].includes(paymentIntent.status)) {
          onPaid({
            ...result,
            ...prepared,
            status: paymentIntent.status,
            payment_intent_id: paymentIntent.id,
            requires_action: false,
            settlement_note: paymentIntent.status === 'processing'
              ? "Bank payments take 3–5 business days to clear. We'll apply it to the account once it settles."
              : null,
          });
          return;
        }
        showError('next_action', 'That payment did not complete. Please try again.', paymentIntent?.status);
        setStep('entry');
        setPrepared(null);
        return;
      }

      onPaid(result);
    } catch (err) {
      showError('confirm', err?.message || 'Something went wrong. Please try again.', err?.code || err?.name);
    } finally {
      setBusy(false);
    }
  };

  // ── Review screen ─────────────────────────────────────────────────────────
  if (step === 'review' && prepared) {
    const hasFee = Number(prepared.fee_cents) > 0;
    return (
      <div className="space-y-5">
        <AccountSummary quote={quote} />

        <div className="rounded-lg ring-1 ring-slate-200 divide-y divide-slate-200">
          <div className="flex justify-between px-4 py-3 text-sm">
            <span className="text-slate-600">Payment to the account</span>
            <span className="font-medium text-slate-900">{money(prepared.care_amount_cents)}</span>
          </div>
          {/* The fee is ALWAYS its own line — a surcharge folded into the total
              is not a disclosed surcharge. When there is none we say so. */}
          {hasFee ? (
            <div className="flex justify-between px-4 py-3 text-sm">
              <span className="text-slate-600">{prepared.fee_label}</span>
              <span className="font-medium text-slate-900">{money(prepared.fee_cents)}</span>
            </div>
          ) : (
            <div className="flex justify-between px-4 py-3 text-sm">
              <span className="text-emerald-700">{prepared.no_fee_reason || 'No fee'}</span>
              <span className="font-medium text-emerald-700">{money(0)}</span>
            </div>
          )}
          <div className="flex justify-between px-4 py-3">
            <span className="font-semibold text-slate-900">Total charged today</span>
            <span className="font-semibold text-slate-900">{money(prepared.total_cents)}</span>
          </div>
        </div>

        <p className="text-xs text-slate-500">
          Paying with {prepared.method_label}.
          {hasFee && prepared.fee_kind === 'card_surcharge'
            ? ' This surcharge applies to credit cards only and is not greater than our cost of accepting the card. Debit and prepaid cards are never surcharged.'
            : ''}
        </p>

        {error ? <Notice>{error}</Notice> : null}

        <button
          type="button"
          onClick={handleConfirm}
          disabled={busy}
          className="w-full rounded-lg bg-[#2D6C4D] px-4 py-3 text-white font-semibold disabled:opacity-60"
        >
          {busy ? 'Processing…' : `Confirm and pay ${money(prepared.total_cents)}`}
        </button>
        <button
          type="button"
          onClick={() => { setStep('entry'); setPrepared(null); setError(null); }}
          disabled={busy}
          className="w-full rounded-lg bg-white px-4 py-2.5 text-slate-700 font-medium ring-1 ring-slate-300 disabled:opacity-60"
        >
          Use a different payment method
        </button>
      </div>
    );
  }

  // ── Entry screen ──────────────────────────────────────────────────────────
  return (
    <form onSubmit={handleContinue} className="space-y-5">
      <AccountSummary quote={quote} />

      <div>
        <span className="block text-sm font-medium text-slate-700 mb-2">How much would you like to pay?</span>
        <div className="flex gap-2 mb-3">
          <button
            type="button"
            onClick={() => applyAmount((quote.balance_cents / 100).toFixed(2), true)}
            className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium ring-1 ${payingFull ? 'bg-[#2D6C4D] text-white ring-[#2D6C4D]' : 'bg-white text-slate-700 ring-slate-300'}`}
          >
            Pay in full ({money(quote.balance_cents)})
          </button>
          <button
            type="button"
            onClick={() => applyAmount(amountInput, false)}
            className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium ring-1 ${payingFull ? 'bg-white text-slate-700 ring-slate-300' : 'bg-[#2D6C4D] text-white ring-[#2D6C4D]'}`}
          >
            Pay another amount
          </button>
        </div>
        {!payingFull ? (
          <div>
            <label htmlFor="pni-pay-amount" className="sr-only">Amount to pay</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">$</span>
              <input
                id="pni-pay-amount"
                type="text"
                inputMode="decimal"
                value={amountInput}
                onChange={(e) => applyAmount(e.target.value, false)}
                className="w-full rounded-lg border border-slate-300 py-2.5 pl-7 pr-3 text-slate-900"
              />
            </div>
            {amountError ? <p className="mt-1 text-xs text-red-600">{amountError}</p> : null}
          </div>
        ) : null}
      </div>

      <div>
        <span className="block text-sm font-medium text-slate-700 mb-2">Payment method</span>
        <PaymentElement
          options={{ layout: 'tabs' }}
          // stripe.js failing to mount the form is the failure that never
          // reaches our server on its own.
          onLoadError={(e) => showError('stripe_elements', e?.error?.message || 'We could not load the secure payment form. Please reload the page or contact the billing office.', e?.error?.code)}
        />
      </div>

      {/* Disclosure BEFORE payment, naming the card brands — required reading,
          not fine print behind a link. Identical wording to the invoice page:
          it is the same fee policy, computed by the same function. */}
      <div className="rounded-lg bg-amber-50 ring-1 ring-amber-200 px-4 py-3">
        <p className="text-xs text-amber-900">{quote.fee_policy_text}</p>
      </div>

      {error ? <Notice>{error}</Notice> : null}

      <button
        type="submit"
        disabled={busy || !stripe || !!amountError}
        className="w-full rounded-lg bg-[#2D6C4D] px-4 py-3 text-white font-semibold disabled:opacity-60"
      >
        {busy ? 'Checking…' : 'Continue — see your total'}
      </button>
      <p className="text-center text-xs text-slate-500">
        You will see the exact fee, if any, before anything is charged.
      </p>
    </form>
  );
}

// ── Step 3: success ──────────────────────────────────────────────────────────

function SuccessPanel({ quote, receipt }) {
  const hasFee = Number(receipt.fee_cents) > 0;
  return (
    <div className="space-y-5">
      <div className="text-center py-2">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100">
          <svg viewBox="0 0 24 24" className="h-6 w-6 text-emerald-700" fill="none" stroke="currentColor" strokeWidth="2.5">
            <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <h2 className="text-lg font-semibold text-slate-900">
          {receipt.status === 'processing' ? 'Payment submitted' : 'Thank you — payment received'}
        </h2>
        <p className="text-sm text-slate-500">
          Personal needs account · {receipt.facility_clean_name || quote.facility_clean_name}
        </p>
      </div>

      <div className="rounded-lg ring-1 ring-slate-200 divide-y divide-slate-200">
        <div className="flex justify-between px-4 py-3 text-sm">
          <span className="text-slate-600">Payment to the account</span>
          <span className="font-medium text-slate-900">{money(receipt.care_amount_cents)}</span>
        </div>
        <div className="flex justify-between px-4 py-3 text-sm">
          <span className="text-slate-600">{hasFee ? receipt.fee_label : 'Fee'}</span>
          <span className="font-medium text-slate-900">{money(receipt.fee_cents)}</span>
        </div>
        <div className="flex justify-between px-4 py-3">
          <span className="font-semibold text-slate-900">Total charged</span>
          <span className="font-semibold text-slate-900">{money(receipt.total_cents)}</span>
        </div>
      </div>

      {receipt.settlement_note ? <Notice tone="info">{receipt.settlement_note}</Notice> : null}

      <p className="text-center text-xs text-slate-500">
        Only the payment to the account reduces the balance. Please keep this page or a
        screenshot for your records — contact the home if you need a written receipt.
      </p>
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────

export default function PniPayPage() {
  const token = useMemo(tokenFromPath, []);
  // The boundary sits OUTSIDE everything that can render, so a crash anywhere
  // below is shown as a notice and reported, rather than a blank screen.
  return (
    <PayErrorBoundary token={token} payableType="pni">
      <PniPayPageBody token={token} />
    </PayErrorBoundary>
  );
}

function PniPayPageBody({ token }) {
  const [quote, setQuote] = useState(null);
  const [failure, setFailure] = useState(null);
  const [amountCents, setAmountCents] = useState(0);
  const [receipt, setReceipt] = useState(null);
  const stripePromiseRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    // Same string on screen and in the report, always.
    const fail = (stage, title, message, errorCode) => {
      setFailure({ title, message });
      reportClientError({ token, payableType: 'pni', stage, message, errorCode });
    };
    if (!token) {
      fail('load', 'This link is not valid', 'Please use the payment link you were sent.', 'missing_token');
      return undefined;
    }
    (async () => {
      let result;
      try {
        result = await callPortal('pni_quote', { token });
      } catch (err) {
        // fetch itself failed (offline, blocked, DNS) — the page used to spin
        // forever here with nothing on our side. Say so, and report it.
        if (cancelled) return;
        fail('quote', 'We could not open this payment link', err?.message || 'Please check your connection and try again.', err?.name);
        return;
      }
      if (cancelled) return;
      if (!result.ok) {
        fail(
          'quote',
          result.error === 'pni_paid' ? 'Nothing is owed' : 'We could not open this payment link',
          result.message || 'Please contact the home.',
          result.error,
        );
        return;
      }
      // One Stripe instance, created with THIS LLC's publishable key — each LLC
      // is a separate standalone Stripe account, so the key comes from the quote.
      // If stripe.js itself cannot load, show a notice rather than a dead form —
      // and report it.
      stripePromiseRef.current = loadStripe(result.publishable_key).catch((err) => {
        if (!cancelled) {
          fail('load', 'We could not open the payment form', 'The secure payment form could not be loaded in this browser. Please try another browser or contact the home.', err?.message);
        }
        return null;
      });
      setAmountCents(result.balance_cents);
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

  if (!quote) return <Shell><Spinner label="Loading the account…" /></Shell>;

  if (receipt) {
    return <Shell billerName={quote.biller_name}><SuccessPanel quote={quote} receipt={receipt} /></Shell>;
  }

  return (
    <Shell billerName={quote.biller_name}>
      <Elements
        stripe={stripePromiseRef.current}
        options={{
          mode: 'payment',
          currency: 'usd',
          amount: Math.max(quote.min_payment_cents, quote.balance_cents),
          // Explicit rather than automatic, and it MUST match the list
          // pay-portal declares on the PaymentIntent — Stripe stamps this group's
          // types onto the ConfirmationToken and rejects any intent that
          // declares a different set. See the pni_pay comment in pay-portal.
          paymentMethodTypes: ['card', 'us_bank_account'],
          appearance: { theme: 'stripe', variables: { colorPrimary: '#2D6C4D' } },
        }}
      >
        <PaymentForm
          token={token}
          quote={quote}
          amountCents={amountCents}
          setAmountCents={setAmountCents}
          onPaid={setReceipt}
        />
      </Elements>
    </Shell>
  );
}
