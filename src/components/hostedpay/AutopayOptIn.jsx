// ============================================================================
// AutopayOptIn — the autopay sign-up block, shared by the two hosted pages.
//
// Rendered on /pay/<token> underneath a chosen payment method, and on
// /enroll/<token> as the whole point of the page. Same three parts either way:
// a checkbox, a day-of-month picker, and the authorization sentence.
//
// ── THE CONSENT SENTENCE IS NOT WRITTEN HERE ────────────────────────────────
// It is fetched from pay-portal (`autopay_consent`) for the selected day, and
// pay-portal composes it with the SAME function that writes it onto the
// enrollment row. That round trip is the point: it makes "what the payer read"
// and "what we stored as their authorization" the same string by construction,
// instead of two copies of a sentence in two languages that drift the first
// time someone edits one of them.
//
// Consequences this component must honour, and does:
//   * Until the sentence has loaded, the checkbox is DISABLED. Nobody may
//     authorize a recurring debit before the authorization is on screen.
//   * Changing the day re-fetches. While that is in flight the opt-in is
//     cleared, because the words the payer agreed to named the OLD day.
//
// This component never talks to Stripe and never sees payment details. It
// reports { on, day, consentText } upward; the page sends those to the server.
// ============================================================================

import React, { useEffect, useRef, useState } from 'react';
import { callPortal } from '@/lib/payPortalClient';

export const EMPTY_AUTOPAY = { on: false, day: 1, consentText: '' };

/**
 * @param {object}   props
 * @param {string}   props.token        pay token or enroll token — the server accepts either
 * @param {number}   props.minDay       1, from the server
 * @param {number}   props.maxDay       31, from the server
 * @param {object}   props.value        { on, day, consentText }
 * @param {Function} props.onChange     receives the next value
 * @param {boolean} [props.required]    enroll page: the opt-in IS the form, so it starts on
 * @param {string}  [props.title]
 * @param {string}  [props.hint]        extra line under the title (e.g. the ACH verification warning)
 */
export default function AutopayOptIn({
  token,
  minDay = 1,
  maxDay = 31,
  value,
  onChange,
  required = false,
  title = 'Set up automatic monthly payments',
  hint = null,
}) {
  const [consentText, setConsentText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  // Guards against an out-of-order response overwriting a newer day's sentence.
  const requestSeq = useRef(0);

  const day = value?.day ?? minDay;
  const on = Boolean(value?.on);

  useEffect(() => {
    let cancelled = false;
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    (async () => {
      const result = await callPortal('autopay_consent', { token, charge_day_of_month: day });
      if (cancelled || seq !== requestSeq.current) return;
      setLoading(false);
      if (!result?.ok || !result.consent_text) {
        setConsentText('');
        setError('We could not load the authorization wording. Automatic payments are unavailable right now.');
        return;
      }
      setConsentText(result.consent_text);
    })();
    return () => { cancelled = true; };
  }, [token, day]);

  // Keep the parent's copy of the wording in step with what is on screen, and
  // never leave a stale sentence attached to a ticked box.
  useEffect(() => {
    if (consentText && value?.consentText !== consentText) {
      onChange({ on, day, consentText });
    }
    // Intentionally keyed on consentText alone: this effect exists to push a
    // newly ARRIVED sentence upward, not to re-run whenever the tick changes.
  }, [consentText]);

  const days = [];
  for (let d = minDay; d <= maxDay; d += 1) days.push(d);

  const ready = Boolean(consentText) && !loading;

  return (
    <div className="rounded-lg ring-1 ring-slate-200 bg-white px-4 py-4 space-y-3">
      <label className="flex items-start gap-3 cursor-pointer">
        <input
          type="checkbox"
          checked={on}
          disabled={!ready}
          onChange={(e) => onChange({ on: e.target.checked, day, consentText })}
          className="mt-0.5 h-4 w-4 rounded border-slate-400 accent-[#2D6C4D] disabled:opacity-50"
        />
        <span>
          <span className="block text-sm font-medium text-slate-900">{title}</span>
          <span className="block text-xs text-slate-500">
            {required
              ? 'Nothing is charged today. The first automatic payment is on the day you choose.'
              : "Optional. This does not change today's payment."}
          </span>
          {hint ? <span className="mt-1 block text-xs text-slate-500">{hint}</span> : null}
        </span>
      </label>

      {on ? (
        <div className="pl-7 space-y-3">
          <div>
            <label htmlFor="autopay-day" className="block text-sm font-medium text-slate-700 mb-1">
              Day of the month to pay
            </label>
            <select
              id="autopay-day"
              value={day}
              onChange={(e) => {
                // The wording on screen names the old day, so the opt-in is
                // withdrawn until the new sentence arrives and is re-ticked.
                const nextDay = Number(e.target.value);
                setConsentText('');
                onChange({ on: false, day: nextDay, consentText: '' });
              }}
              className="w-full rounded-lg border border-slate-300 py-2.5 px-3 text-slate-900 bg-white"
            >
              {days.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
            <p className="mt-1 text-xs text-slate-500">
              Payments run at about 1:00 PM Pacific. In a month without that day, we use the last day of the month.
            </p>
          </div>
        </div>
      ) : null}

      {/* The authorization itself. Always visible once loaded — before the box
          is ticked as much as after — because it is what the tick means. */}
      {loading ? (
        <p className="text-xs text-slate-400">Loading the authorization…</p>
      ) : consentText ? (
        <p className="rounded-md bg-slate-50 ring-1 ring-slate-200 px-3 py-2 text-xs text-slate-700">
          {consentText}
        </p>
      ) : null}

      {error ? <p className="text-xs text-red-600">{error}</p> : null}
    </div>
  );
}
