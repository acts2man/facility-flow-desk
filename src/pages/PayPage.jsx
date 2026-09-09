// ============================================================================
// PayPage — the family-facing hosted checkout at /pay/<token>.
//
// ISOLATION IS THE POINT. This page is reached by a module-scope branch in
// App.jsx and lazy-loaded, so it never mounts the CRM provider tree: no auth
// context, no React Query, no router, no shadcn kit, not even the Supabase JS
// client (it talks to one anonymous edge function over plain fetch). A family
// paying a bill should not be downloading a care-operations CRM, and nothing on
// this page should be able to reach CRM data if it did.
//
// PRIVACY. The page shows the invoice number, the clean facility name, the
// resident's FIRST INITIAL + LAST NAME, and an amount. No full first name, no
// DOB, no clinical or placement data — this URL is a bearer token that may be
// forwarded, printed, or left open on a shared screen.
//
// ── WHY THIS IS A TWO-STEP FLOW ─────────────────────────────────────────────
// The fee depends on whether the card is CREDIT, and that is unknowable until a
// payment method has actually been entered. So:
//
//   Screen 1  amount + payment method + the fee POLICY (no number yet)
//   Screen 2  the exact fee for THIS method, with an explicit confirm and a way
//             back to change method
//   Screen 3  success, with a receipt whose surcharge is its own line
//
// ── TWO WAYS TO SAY HOW MUCH (screen 1) ─────────────────────────────────────
// The link is issued for ONE invoice, but the payer usually owes more than that
// invoice — and the page used to cap them at it. It now shows the whole account
// and offers both routes:
//
//   SIMPLE (the default)  pay this invoice, pay the account balance, or type an
//     amount. Anything above this invoice is applied by the DATABASE to the
//     oldest unpaid invoices for the same payer; the page splits nothing. The
//     typed amount is capped at the account balance rather than left open,
//     because past that line an amount is a typo — "150000" in an uncapped box
//     is a $150,000 card charge.
//
//   CHOOSE INVOICES  a checkbox and an editable amount per invoice, for the
//     payer who needs to name the months. That selection is sent as
//     `allocations` and written by `record_portal_payment` in one transaction.
//
// Every figure and every rule here is re-derived server-side from the token on
// every action. Nothing on this page can widen what may be charged.
//
// The browser never computes the fee and never sends one. It sends a
// ConfirmationToken id; the server retrieves that token from Stripe, reads the
// funding type off Stripe's response, and computes the fee itself — twice, once
// for screen 2 and again at charge time. See supabase/functions/pay-portal.
//
// ── AUTOPAY OPT-IN (screen 1, below the payment method) ─────────────────────
// A family paying an invoice can also save the method for automatic monthly
// payments. It is strictly OPTIONAL and strictly SECONDARY: the flag rides
// along on the `pay` call, and a failure to enroll never fails the payment — the
// success screen reports the enrollment separately from the money. Nothing on
// this page ever charges a saved method; the recurring charge is a later PR.
//
// The block only appears once a payment method has actually been entered
// (PaymentElement reports complete), because there is nothing to save before
// then and offering to save it reads as a second, confusing payment option.
// ============================================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadStripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { callPortal, money, reportClientError } from '@/lib/payPortalClient';
import PayErrorBoundary from '@/components/hostedpay/PayErrorBoundary';
import AutopayOptIn, { EMPTY_AUTOPAY } from '@/components/hostedpay/AutopayOptIn';
import InvoiceChooser from '@/components/hostedpay/InvoiceChooser';
import { paySummary, PENDING_CLEARING_NOTE } from '@/lib/pendingPayments';
import {
  accountInvoices,
  accountSummary,
  allocationsPayload,
  appliedInvoicesSentence,
  initialSelection,
  SAME_MONEY_NOTE,
  selectionError,
  selectionTotalCents,
} from '@/lib/payAccount';

/** The token is the whole identity: /pay/<40 hex chars>. */
function tokenFromPath() {
  const match = /^\/pay\/([0-9a-f]{40})\/?$/.exec(window.location.pathname);
  return match ? match[1] : null;
}

// ── Small presentational pieces (no UI kit — see the isolation note above) ───

// The header names the BILLER, and the biller is the invoice's LLC — not one
// fixed org. Each LLC bills under its own name and its own Stripe account, so a
// hardcoded name here would tell a Legacy Lane family they were paying someone
// else. biller_name comes from the quote; when there is no quote yet (loading,
// or a dead link) we say something neutral rather than naming any entity.
function Shell({ billerName, children }) {
  const heading = String(billerName || '').trim() || 'Invoice payment';
  return (
    <div className="min-h-screen bg-slate-50 py-8 px-4">
      <div className="mx-auto w-full max-w-lg">
        <div className="rounded-2xl bg-white shadow-sm ring-1 ring-slate-200 overflow-hidden">
          <div className="bg-[#2D6C4D] px-6 py-5">
            <h1 className="text-white text-lg font-semibold">{heading}</h1>
            <p className="text-white/80 text-sm">Secure invoice payment</p>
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

// ── The pending line ────────────────────────────────────────────────────────
// "Balance due" stays the invoice's real balance — it is the accounting truth
// and an in-flight ACH has not changed it. What the extra rows add is the
// sentence the page was missing: we have your payment, it is clearing, here is
// what is left. Without it a family who paid $1.00 against $1,024.20 reloads,
// still sees $1,024.20, and reasonably pays again.
//
// When nothing is pending the two rows are not rendered at all — no empty
// labels, no zero row — so the block is byte-for-byte what it was before.
function InvoiceSummary({ quote }) {
  const { pendingCents, remainingCents } = paySummary(quote);
  // What is owed across the WHOLE account, not just this invoice. Shown
  // whenever there is more than this invoice behind it, because a payer who
  // cannot see their arrears will not pay them — the same reasoning as the
  // arrears block on the invoice itself (supabase/functions/_shared/
  // invoiceArrears.ts). Scoped by the server to this resident and this payer.
  const { accountCents, invoiceCount, hasArrears } = accountSummary(quote);
  return (
    <dl className="rounded-lg bg-slate-50 ring-1 ring-slate-200 px-4 py-3 text-sm">
      <div className="flex justify-between py-1">
        <dt className="text-slate-500">Invoice</dt>
        <dd className="font-medium text-slate-900">{quote.invoice_number || '—'}</dd>
      </div>
      <div className="flex justify-between py-1">
        <dt className="text-slate-500">Facility</dt>
        <dd className="font-medium text-slate-900 text-right">{quote.facility_clean_name || '—'}</dd>
      </div>
      <div className="flex justify-between py-1">
        <dt className="text-slate-500">Resident</dt>
        <dd className="font-medium text-slate-900">{quote.resident_initial_lastname}</dd>
      </div>
      <div className="flex justify-between py-1 border-t border-slate-200 mt-1 pt-2">
        <dt className="text-slate-500">Balance due</dt>
        <dd className="font-semibold text-slate-900">{money(quote.balance_cents)}</dd>
      </div>
      {pendingCents > 0 ? (
        <>
          <div className="flex justify-between py-1 gap-3">
            <dt className="text-slate-500">
              Pending bank payment
              <span className="block text-xs text-slate-400">{PENDING_CLEARING_NOTE}</span>
            </dt>
            <dd className="font-medium text-slate-900 whitespace-nowrap">-{money(pendingCents)}</dd>
          </div>
          <div className="flex justify-between py-1 border-t border-slate-200 mt-1 pt-2">
            <dt className="text-slate-500">Remaining</dt>
            <dd className="font-semibold text-slate-900">{money(remainingCents)}</dd>
          </div>
        </>
      ) : null}
      {hasArrears ? (
        <div className="flex justify-between py-1 gap-3 border-t border-slate-200 mt-1 pt-2">
          <dt className="text-slate-500">
            Total owed on this account
            <span className="block text-xs text-slate-400">
              {invoiceCount} invoice{invoiceCount === 1 ? '' : 's'}
            </span>
          </dt>
          <dd className="font-semibold text-slate-900 whitespace-nowrap">{money(accountCents)}</dd>
        </div>
      ) : null}
    </dl>
  );
}

// ── Where a payment lands ───────────────────────────────────────────────────
// One payment can settle several invoices — the payer chose them, or the
// database's cascade applied the surplus to the oldest unpaid ones. Naming each
// one is the whole point: "you paid $15,850" tells a payer nothing about which
// months are now clear.
//
// ⚠️ The lines are ONE total broken up, not several payments received. Said in
// as many words, because somebody reconciling a bank deposit against this list
// would otherwise go hunting for money that never arrived separately.
function AppliedInvoices({ rows, settled = true }) {
  if (!Array.isArray(rows) || rows.length < 2) return null;
  return (
    <div className="rounded-lg bg-slate-50 ring-1 ring-slate-200 px-4 py-3">
      <p className="text-xs font-semibold text-slate-600 mb-2">
        {settled ? 'Applied to' : 'Will be applied to'}
      </p>
      <dl className="text-sm">
        {rows.map((row, i) => (
          <div key={`${row.invoice_id || row.invoice_number}-${i}`} className="flex justify-between gap-3 py-0.5">
            <dt className="text-slate-600 break-all">{row.invoice_number || '(unnumbered)'}</dt>
            <dd className="font-medium text-slate-900 whitespace-nowrap">{money(row.amount_cents)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-xs text-slate-500">{SAME_MONEY_NOTE}</p>
    </div>
  );
}

// ── Step 1 + 2: the payment form ─────────────────────────────────────────────

function PaymentForm({ token, quote, amountCents, setAmountCents, onPaid }) {
  const stripe = useStripe();
  const elements = useElements();

  // 'entry'  — choosing an amount and a payment method
  // 'review' — the fee is known and must be explicitly confirmed
  const [step, setStep] = useState('entry');
  const [prepared, setPrepared] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // Every error the payer is shown is also reported, with the SAME string, so
  // the office can see what the browser saw. Reporting is fire-and-forget.
  const showError = (stage, message, errorCode) => {
    setError(message);
    reportClientError({ token, payableType: 'invoice', stage, message, errorCode });
  };

  // { on, day, consentText } — see AutopayOptIn. consentText is the server's
  // own wording, fetched by that component and handed back unmodified.
  const [autopay, setAutopay] = useState(EMPTY_AUTOPAY);
  // PaymentElement says when a method is actually filled in. The autopay block
  // is hidden until then: nothing exists to save yet.
  const [methodComplete, setMethodComplete] = useState(false);
  // autopay_eligible is the server's verdict on whether THIS invoice's payer may
  // be autopaid at all — a program/insurer invoice is not autopayable, because a
  // family card must never stand behind a balance MasterCare or CalAIM owes.
  // `?? autopay_available` reads the older key when this bundle is talking to a
  // pay-portal that predates it; the server now sets both to the same verdict,
  // so the fallback narrows rather than widens.
  const autopayEligible = quote.autopay_eligible ?? quote.autopay_available;
  const autopayOn = autopayEligible && autopay.on && Boolean(autopay.consentText);

  // ── What is already in flight ───────────────────────────────────────────
  // remainingCents is balance MINUS anything pending — the figure the page
  // suggests they pay now. It is a PRESENTATION number only: the server still
  // caps a payment at the live balance (pay-portal's resolveAmount), because a
  // bounced ACH puts the whole balance back on the table and the server must
  // not refuse a payer trying to settle it.
  const { pendingCents, remainingCents } = paySummary(quote);
  // Everything owed is already in flight. Defaulting "pay in full" to $0.00
  // here would be nonsense, and defaulting it back to the balance would invite
  // the double payment this whole line exists to prevent — so say plainly that
  // nothing more is due, and keep a way through for anyone who still wants to
  // pay (a card instead of the bank debit, say). The server allows it.
  const fullyCovered = pendingCents > 0 && remainingCents < quote.min_payment_cents;
  const [payAnyway, setPayAnyway] = useState(false);

  // Free-text amount, kept as a string so the field can be empty mid-typing.
  const [amountInput, setAmountInput] = useState(() => (fullyCovered ? '' : (remainingCents / 100).toFixed(2)));
  const [payingFull, setPayingFull] = useState(!fullyCovered);

  // ── The account, and the two modes ──────────────────────────────────────
  // `hasArrears` is the whole switch: with nothing behind this invoice there is
  // no account balance to offer and nothing to choose between, so the page
  // renders exactly what it rendered before any of this existed.
  const { accountCents, maxPaymentCents, hasArrears } = useMemo(
    () => accountSummary(quote), [quote],
  );
  const invoices = useMemo(() => accountInvoices(quote), [quote]);
  // 'simple'  — one amount; the database places anything above this invoice
  // 'choose'  — the payer names the invoices and the amounts
  const [mode, setMode] = useState('simple');
  const [selection, setSelection] = useState(() => initialSelection(accountInvoices(quote), quote));
  const choosing = mode === 'choose' && invoices.length > 1;
  const selectionCents = selectionTotalCents(selection);
  const chooserError = useMemo(
    () => (choosing ? selectionError(selection, invoices, quote.min_payment_cents) : null),
    [choosing, selection, invoices, quote.min_payment_cents],
  );

  // The chooser drives the charge while it is open, so the amount the Elements
  // group is told and the amount the server is sent stay one number.
  useEffect(() => {
    if (choosing) setAmountCents(selectionCents);
  }, [choosing, selectionCents, setAmountCents]);

  // Elements is mounted in deferred mode, so it has to be told the amount for
  // payment-method eligibility. This is DISPLAY ONLY — the amount that is
  // actually charged is recomputed server-side from the live invoice balance.
  //
  // ── setupFutureUsage RIDES ALONG, AND IT IS NOT DISPLAY-ONLY ──────────────
  // createConfirmationToken({ elements }) stamps the Elements group's CURRENT
  // setupFutureUsage onto the token, and Stripe then requires the PaymentIntent
  // it is confirmed against to carry the SAME value. The Elements group is the
  // ONLY place this can be declared: createConfirmationToken's `params` accepts
  // payment_method_data / shipping / return_url and nothing else (verified
  // against the @stripe/stripe-js typings, both the pinned 5.10.0 and current
  // 9.14.0). So it is set here, next to the amount, rather than at mount —
  // mount happens before the family has ticked anything, and a hardcoded
  // 'off_session' would put a recurring mandate in front of every plain card
  // and plain ACH payer and break both.
  //
  // For us_bank_account this is what made ACH+autopay fail outright: the server
  // set setup_future_usage='off_session' on the intent while the browser minted
  // the token without it. Card tolerated the gap; a bank debit did not.
  //
  // null (not undefined) when the tick is off: null CLEARS the value on the
  // group, undefined would leave whatever was there from a previous tick.
  useEffect(() => {
    if (!elements) return;
    const next = { setupFutureUsage: autopayOn ? 'off_session' : null };
    if (amountCents >= quote.min_payment_cents) next.amount = amountCents;
    elements.update(next);
  }, [elements, amountCents, quote.min_payment_cents, autopayOn]);

  const applyAmount = useCallback((raw, isFull) => {
    setPayingFull(isFull);
    setAmountInput(raw);
    const parsed = Math.round(parseFloat(raw) * 100);
    if (Number.isFinite(parsed)) setAmountCents(parsed);
  }, [setAmountCents]);

  // ── The cap is the ACCOUNT, not the invoice — and not infinity ──────────
  // Anything above this invoice is fine: the database applies it to the oldest
  // unpaid invoices for this payer. Anything above the whole account balance is
  // a typo, and an uncapped box turns "150000" into a $150,000 card charge. The
  // server enforces the same ceiling (pay-portal's resolveAmount) — this is the
  // copy that lets the payer see it before a round trip.
  const amountError = useMemo(() => {
    if (choosing) return chooserError;
    if (!Number.isFinite(amountCents)) return 'Enter an amount.';
    if (amountCents < quote.min_payment_cents) return `The smallest payment we can take is ${money(quote.min_payment_cents)}.`;
    if (amountCents > maxPaymentCents) return `That's more than the ${money(maxPaymentCents)} owed on this account.`;
    return null;
  }, [choosing, chooserError, amountCents, quote.min_payment_cents, maxPaymentCents]);

  // ── Entry → review ────────────────────────────────────────────────────────
  // elements.submit() validates and tokenizes what the family typed;
  // createConfirmationToken then produces the id the SERVER uses to look up the
  // real funding type. Note we send no fee and no card details of any kind.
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
      // ONE of the two shapes, never both. `allocations` present is what puts
      // the server on the chosen path; without it the server takes the amount
      // and lets the database's cascade place anything above this invoice.
      const result = await callPortal('prepare', {
        token,
        confirmation_token_id: confirmationToken.id,
        ...(choosing
          ? { allocations: allocationsPayload(selection) }
          : { amount_to_pay_cents: amountCents }),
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
      const result = await callPortal('pay', {
        token,
        confirmation_token_id: prepared.confirmation_token_id,
        ...(choosing
          ? { allocations: allocationsPayload(selection) }
          : { amount_to_pay_cents: amountCents }),
        // Optional extras. The server validates all three and ignores the set
        // entirely if any is missing or malformed — it never guesses a day and
        // never enrols without wording behind the tick.
        save_for_autopay: autopayOn,
        charge_day_of_month: autopayOn ? autopay.day : undefined,
        consent_text: autopayOn ? autopay.consentText : undefined,
      });

      if (!result.ok) {
        showError('confirm', result.message || 'That payment did not go through. Please try again.', result.error);
        // A declined card is fixable in place — go back so they can edit or
        // switch method rather than reloading the page.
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
          // The enrollment could not be settled before the challenge, because
          // whether the saved method is usable depended on how the challenge
          // went. Ask the server now — it re-reads the intent from Stripe
          // rather than taking this browser's word for the outcome.
          let autopayResult = result.autopay ?? null;
          if (result.autopay_pending) {
            const finalized = await callPortal('autopay_finalize', {
              token,
              payment_intent_id: paymentIntent.id,
              charge_day_of_month: autopay.day,
            });
            autopayResult = finalized?.ok ? finalized.autopay : null;
          }
          onPaid({
            ...result,
            ...prepared,
            status: paymentIntent.status,
            payment_intent_id: paymentIntent.id,
            requires_action: false,
            autopay: autopayResult,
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
        <InvoiceSummary quote={quote} />

        <div className="rounded-lg ring-1 ring-slate-200 divide-y divide-slate-200">
          <div className="flex justify-between px-4 py-3 text-sm">
            <span className="text-slate-600">Care payment</span>
            <span className="font-medium text-slate-900">{money(prepared.care_amount_cents)}</span>
          </div>
          {/* The fee is ALWAYS its own line — a surcharge folded into the total
              is not a disclosed surcharge. When there is no fee we say so
              rather than hiding the row. */}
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

        {/* Where this money lands, on the LAST screen before it moves — not
            only afterwards on the receipt. A payer sending more than the
            invoice asked for should see which months it clears while they can
            still change their mind. */}
        <AppliedInvoices rows={prepared.applied_invoices} />

        <p className="text-xs text-slate-500">
          Paying with {prepared.method_label}.
          {hasFee && prepared.fee_kind === 'card_surcharge'
            ? ' This surcharge applies to credit cards only and is not greater than our cost of accepting the card. Debit and prepaid cards are never surcharged.'
            : ''}
        </p>

        {/* Restated on the confirm screen, because the tick happened a screen
            ago and this is the last point at which it can be undone.

            UN-TICKING HERE DOES NOT RE-MINT THE TOKEN, and does not need to.
            The ConfirmationToken was created a screen ago carrying
            setup_future_usage='off_session' and is immutable; re-minting it
            would mean re-collecting payment details the PaymentElement no
            longer has mounted. Instead the server builds the PaymentIntent's
            setup_future_usage from the TOKEN, so the two still agree and the
            payment clears, while save_for_autopay:false suppresses the
            enrollment. The method ends up attached to the Stripe Customer with
            no resident_autopay row behind it — inert, because a charge requires
            an 'active' row. */}
        {autopayOn ? (
          <div className="rounded-lg bg-emerald-50 ring-1 ring-emerald-200 px-4 py-3 space-y-2">
            <p className="text-xs text-emerald-900">
              <span className="font-semibold">Automatic monthly payments will be set up.</span>{' '}
              {autopay.consentText}
            </p>
            <button
              type="button"
              onClick={() => setAutopay({ ...autopay, on: false })}
              disabled={busy}
              className="text-xs font-medium text-emerald-900 underline disabled:opacity-60"
            >
              Don't set up automatic payments
            </button>
          </div>
        ) : null}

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
          onClick={() => {
            setStep('entry');
            setPrepared(null);
            setError(null);
            // The PaymentElement remounts empty, so the "a method has been
            // entered" flag that reveals the autopay block has to go with it.
            setMethodComplete(false);
          }}
          disabled={busy}
          className="w-full rounded-lg bg-white px-4 py-2.5 text-slate-700 font-medium ring-1 ring-slate-300 disabled:opacity-60"
        >
          Use a different payment method
        </button>
      </div>
    );
  }

  // ── Nothing left to pay while the bank payment clears ─────────────────────
  if (fullyCovered && !payAnyway) {
    return (
      <div className="space-y-5">
        <InvoiceSummary quote={quote} />
        <Notice tone="info" title="Your payment is on its way">
          We have your bank payment of {money(pendingCents)} and it is {PENDING_CLEARING_NOTE}.
          Nothing more is due on this invoice right now — please do not pay again.
          We will email a receipt once it settles.
        </Notice>
        <button
          type="button"
          onClick={() => setPayAnyway(true)}
          className="w-full rounded-lg bg-white px-4 py-2.5 text-slate-700 font-medium ring-1 ring-slate-300"
        >
          Make another payment anyway
        </button>
      </div>
    );
  }

  // ── Entry screen ──────────────────────────────────────────────────────────
  return (
    <form onSubmit={handleContinue} className="space-y-5">
      <InvoiceSummary quote={quote} />

      <div>
        <span className="block text-sm font-medium text-slate-700 mb-2">
          {choosing ? 'Which invoices would you like to pay?' : 'How much would you like to pay?'}
        </span>

        {choosing ? (
          <InvoiceChooser
            invoices={invoices}
            selection={selection}
            onChange={setSelection}
            error={chooserError}
            disabled={busy}
          />
        ) : (
          <>
            {/* No "pay this invoice" button when the pending payment already
                covers it — there is no full amount left to offer, and a button
                reading "Pay this invoice ($0.00)" is not a choice. The
                free-text field below stands alone in that case. */}
            {!fullyCovered ? (
              // Stacked rather than side by side once there are three: on a
              // phone, three buttons in a row is three unreadable buttons.
              <div className={`mb-3 gap-2 ${hasArrears ? 'flex flex-col' : 'flex'}`}>
                <button
                  type="button"
                  onClick={() => applyAmount((remainingCents / 100).toFixed(2), true)}
                  className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium ring-1 ${payingFull && amountCents === remainingCents ? 'bg-[#2D6C4D] text-white ring-[#2D6C4D]' : 'bg-white text-slate-700 ring-slate-300'}`}
                >
                  {/* remainingCents === balance_cents when nothing is pending,
                      so with no arrears this reads exactly as it did before. */}
                  {hasArrears ? 'Pay this invoice' : 'Pay in full'} ({money(remainingCents)})
                </button>
                {/* The one the whole change exists for. Only offered when there
                    IS something behind this invoice. */}
                {hasArrears ? (
                  <button
                    type="button"
                    onClick={() => applyAmount((accountCents / 100).toFixed(2), true)}
                    className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium ring-1 ${payingFull && amountCents === accountCents ? 'bg-[#2D6C4D] text-white ring-[#2D6C4D]' : 'bg-white text-slate-700 ring-slate-300'}`}
                  >
                    Pay account balance ({money(accountCents)})
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => applyAmount(amountInput, false)}
                  className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium ring-1 ${payingFull ? 'bg-white text-slate-700 ring-slate-300' : 'bg-[#2D6C4D] text-white ring-[#2D6C4D]'}`}
                >
                  Pay another amount
                </button>
              </div>
            ) : null}
            {!payingFull ? (
              <div>
                <label htmlFor="pay-amount" className="sr-only">Amount to pay</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">$</span>
                  <input
                    id="pay-amount"
                    type="text"
                    inputMode="decimal"
                    value={amountInput}
                    onChange={(e) => applyAmount(e.target.value, false)}
                    className="w-full rounded-lg border border-slate-300 py-2.5 pl-7 pr-3 text-slate-900"
                  />
                </div>
                {/* Said BEFORE they pay, and composed by the server so the
                    sentence the payer reads and the behaviour the database
                    performs cannot drift apart. Someone paying more than the
                    amount shown deserves to know where the extra goes. */}
                {quote.cascade_note ? (
                  <p className="mt-1 text-xs text-slate-500">{quote.cascade_note}</p>
                ) : null}
                {amountError ? <p className="mt-1 text-xs text-red-600">{amountError}</p> : null}
              </div>
            ) : null}
          </>
        )}

        {/* The way between the two modes. Only offered when there is more than
            one invoice to choose between. */}
        {invoices.length > 1 ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              const next = choosing ? 'simple' : 'choose';
              setMode(next);
              if (next === 'choose') {
                // Start from the link's own invoice every time the chooser is
                // opened, rather than inheriting a typed amount that has no
                // per-invoice meaning.
                setSelection(initialSelection(invoices, quote));
              } else {
                applyAmount((remainingCents / 100).toFixed(2), true);
              }
            }}
            className="mt-3 text-sm font-medium text-[#2D6C4D] underline disabled:opacity-60"
          >
            {choosing ? 'Back to a single amount' : 'Choose which invoices to pay'}
          </button>
        ) : null}
      </div>

      <div>
        <span className="block text-sm font-medium text-slate-700 mb-2">Payment method</span>
        <PaymentElement
          options={{ layout: 'tabs' }}
          onChange={(e) => setMethodComplete(Boolean(e?.complete))}
          // stripe.js failing to mount the form (blocked script, Radar, a bad
          // key) is the failure that never reaches our server on its own.
          onLoadError={(e) => showError('stripe_elements', e?.error?.message || 'We could not load the secure payment form. Please reload the page or contact the billing office.', e?.error?.code)}
        />
      </div>

      {/* Autopay, offered only once there is a method to save AND only when the
          invoice's payer is one we may autopay. Hiding the checkbox is not the
          enforcement — pay-portal refuses save_for_autopay on an ineligible
          invoice regardless of what the browser sends — but a checkbox that is
          going to be refused should not be on screen offering a promise we will
          not keep. */}
      {autopayEligible && methodComplete ? (
        <AutopayOptIn
          token={token}
          minDay={quote.autopay_min_day}
          maxDay={quote.autopay_max_day}
          value={autopay}
          onChange={setAutopay}
          hint="If you pay by bank account, your bank may need to be verified once before automatic payments start."
        />
      ) : null}

      {/* Disclosure BEFORE payment, naming the card brands — required reading,
          not fine print tucked behind a link. */}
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

// ── Autopay outcome (success screen) ─────────────────────────────────────────
// Three honest states, and no fourth silent one:
//   enrolled + active  — it is set up; say which day and which method.
//   enrolled + paused  — the authorization is recorded but nothing will be
//                        charged yet (a bank account still verifying). The
//                        message says what is outstanding.
//   not enrolled       — only shown when the payer ASKED for autopay and it did
//                        not happen, with the reason. A payer who never asked
//                        sees nothing at all.
function AutopayOutcome({ autopay }) {
  if (!autopay) return null;

  if (autopay.enrolled && autopay.status === 'active') {
    return (
      <div className="rounded-lg bg-emerald-50 ring-1 ring-emerald-200 px-4 py-3 text-sm text-emerald-900">
        <p className="font-semibold">Automatic payments are set up.</p>
        <p className="text-xs mt-1">
          We'll charge {autopay.method_label} on day {autopay.charge_day_of_month} of each month for that
          month's balance. Contact the facility any time to cancel.
        </p>
      </div>
    );
  }

  if (autopay.enrolled) {
    return (
      <Notice tone="info" title="Automatic payments — one more step">
        {autopay.message || 'We saved your payment method. Automatic payments will start once it is verified.'}
      </Notice>
    );
  }

  if (!autopay.message) return null;
  return <Notice tone="info" title="Automatic payments were not set up">{autopay.message}</Notice>;
}

// ── Step 3: success ──────────────────────────────────────────────────────────

function SuccessPanel({ token, quote, receipt }) {
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState(null);
  // What the payment covered. `pay` answers with the list it carried onto the
  // PaymentIntent; the receipt call answers with what the database actually
  // did, which is better, so it replaces this the moment it comes back.
  const [applied, setApplied] = useState({
    rows: receipt.applied_invoices || [],
    // A card payment settles immediately; an ACH debit is still clearing and
    // the rows are what WILL be applied, not what has been.
    settled: receipt.status !== 'processing',
  });

  const downloadReceipt = async () => {
    setDownloading(true);
    setError(null);
    try {
      const result = await callPortal('receipt', {
        token,
        payment_intent_id: receipt.payment_intent_id,
      });
      if (!result.ok || !result.pdf_base64) {
        const message = 'We could not build your receipt. Please contact the billing office.';
        setError(message);
        reportClientError({ token, payableType: 'invoice', stage: 'receipt', message, errorCode: result.error });
        return;
      }
      // The server read this off the posted payment rows where they exist, so
      // it is what happened rather than what we predicted would happen.
      if (Array.isArray(result.applied_invoices) && result.applied_invoices.length > 0) {
        setApplied({ rows: result.applied_invoices, settled: Boolean(result.applied_settled) });
      }
      const bytes = Uint8Array.from(atob(result.pdf_base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = result.filename || 'receipt.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      const message = err?.message || 'We could not build your receipt.';
      setError(message);
      reportClientError({ token, payableType: 'invoice', stage: 'receipt', message, errorCode: err?.code || err?.name });
    } finally {
      setDownloading(false);
    }
  };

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
          Invoice {receipt.invoice_number || quote.invoice_number} · {receipt.facility_clean_name || quote.facility_clean_name}
        </p>
        {/* The one-line version of the same fact the list below spells out, so
            a payer who screenshots the top of this page still has it. */}
        {applied.rows.length > 1 ? (
          <p className="mt-1 text-sm text-slate-600">
            {money(receipt.care_amount_cents)} {applied.settled ? 'applied to' : 'will be applied to'}{' '}
            {appliedInvoicesSentence(applied.rows)}
          </p>
        ) : null}
      </div>

      <div className="rounded-lg ring-1 ring-slate-200 divide-y divide-slate-200">
        <div className="flex justify-between px-4 py-3 text-sm">
          <span className="text-slate-600">Care payment</span>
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

      {/* EVERY invoice this payment covered, not only the one the link was
          issued for. A payer who cleared four months should be told which four.
          Rendered only when there is more than one — a single-invoice payment
          already says everything above. */}
      <AppliedInvoices rows={applied.rows} settled={applied.settled} />

      {receipt.settlement_note ? <Notice tone="info">{receipt.settlement_note}</Notice> : null}

      {/* The enrollment is reported SEPARATELY from the money, and never as an
          error banner: the payment succeeded either way, and conflating the two
          would tell a family whose card cleared that something went wrong. */}
      <AutopayOutcome autopay={receipt.autopay} />

      {error ? <Notice>{error}</Notice> : null}

      <button
        type="button"
        onClick={downloadReceipt}
        disabled={downloading || !receipt.payment_intent_id}
        className="w-full rounded-lg bg-white px-4 py-3 text-slate-800 font-semibold ring-1 ring-slate-300 disabled:opacity-60"
      >
        {downloading ? 'Preparing…' : 'Download receipt (PDF)'}
      </button>

      <p className="text-center text-xs text-slate-500">
        Only the care payment is applied to the invoice balance.
      </p>
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────

export default function PayPage() {
  const token = useMemo(tokenFromPath, []);
  // The boundary sits OUTSIDE everything that can render, so a crash anywhere
  // below is shown as a notice and reported, rather than a blank screen.
  return (
    <PayErrorBoundary token={token} payableType="invoice">
      <PayPageBody token={token} />
    </PayErrorBoundary>
  );
}

function PayPageBody({ token }) {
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
      reportClientError({ token, payableType: 'invoice', stage, message, errorCode });
    };
    if (!token) {
      fail('load', 'This link is not valid', 'Please use the payment link in your invoice email.', 'missing_token');
      return undefined;
    }
    (async () => {
      let result;
      try {
        result = await callPortal('quote', { token });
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
          result.error === 'invoice_paid' || result.error === 'invoice_closed' ? 'Nothing is due' : 'We could not open this payment link',
          result.message || 'Please contact the billing office.',
          result.error,
        );
        return;
      }
      // One Stripe instance, created with THIS LLC's publishable key. Each LLC
      // is a separate standalone Stripe account, so the key must come from the
      // quote — there is no single platform key to fall back on.
      //
      // If stripe.js itself cannot load (blocked by an extension or a network
      // filter), the form would otherwise sit there with a Continue button that
      // does nothing. Show a notice instead — and report it.
      stripePromiseRef.current = loadStripe(result.publishable_key).catch((err) => {
        if (!cancelled) {
          fail('load', 'We could not open the payment form', 'The secure payment form could not be loaded in this browser. Please try another browser or contact the billing office.', err?.message);
        }
        return null;
      });
      // Seed the amount with what is left AFTER anything already in flight.
      // With nothing pending this is result.balance_cents, unchanged.
      setAmountCents(paySummary(result).remainingCents);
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

  if (!quote) return <Shell><Spinner label="Loading your invoice…" /></Shell>;

  if (receipt) {
    return <Shell billerName={quote.biller_name}><SuccessPanel token={token} quote={quote} receipt={receipt} /></Shell>;
  }

  return (
    <Shell billerName={quote.biller_name}>
      <Elements
        stripe={stripePromiseRef.current}
        options={{
          mode: 'payment',
          currency: 'usd',
          // The largest charge this page can produce, so payment-method
          // eligibility is computed for it. Display only — the amount actually
          // charged is re-derived server-side from live balances.
          amount: Math.max(quote.min_payment_cents, accountSummary(quote).maxPaymentCents),
          // Explicit rather than automatic: these are the only two methods the
          // fee rules cover, and pay-portal refuses anything else outright.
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
