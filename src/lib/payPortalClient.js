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
