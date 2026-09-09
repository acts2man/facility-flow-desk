// ============================================================================
// payPortalClient — the one fetch wrapper the family-facing hosted pages use.
//
// Shared by /pay/<token> (PayPage) and /enroll/<token> (EnrollAutopayPage) and
// by the autopay opt-in they both render. It exists so those pages agree on how
// the portal is called, and so neither of them has a reason to import anything
// from the CRM: this module pulls in the project's coordinates and nothing
// else — no Supabase client, no auth, no React Query, no UI kit.
//
// pay-portal always answers JSON, success or failure, so callers read the
// body's `ok` flag rather than guessing from the HTTP status.
// ============================================================================

import { SUPABASE_FUNCTIONS_URL } from '@/lib/supabaseConfig';

export const PAY_PORTAL_URL = `${SUPABASE_FUNCTIONS_URL}/pay-portal`;

export async function callPortal(action, payload) {
  const res = await fetch(PAY_PORTAL_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...payload }),
  });
  return await res.json().catch(() => ({ ok: false, error: 'unreadable_response' }));
}

export const money = (cents) =>
  `$${(Number(cents || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// ── Client-side failure telemetry ────────────────────────────────────────────
// Reports the EXACT string a pay page just showed the payer to pay-portal's
// `client_error` action, which records it in pay_portal_client_error. A failure
// in the payer's browser (a Stripe Elements error, a thrown exception, a render
// crash) otherwise leaves no trace on our side — this is the trace.
//
// FIRE AND FORGET. It is never awaited, never throws, and nothing it does can
// reach the payer: a reporting failure is swallowed here. `keepalive` lets the
// request outlive a page that is being torn down. Send only what the table is
// allowed to hold (see the migration): stage, message, a Stripe code, the UA.
export function reportClientError({ token, payableType, stage, message, errorCode }) {
  try {
    const body = JSON.stringify({
      action: 'client_error',
      token: token || null,
      payable_type: payableType,
      stage,
      message: String(message ?? ''),
      error_code: errorCode ? String(errorCode) : undefined,
      user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
    });
    fetch(PAY_PORTAL_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* reporting must never surface to the payer */
  }
}
