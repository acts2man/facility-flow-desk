// Shared gate for the Stripe diagnostic functions (stripe-pi-diagnostic,
// stripe-radar-diagnostic). Pure — unit-tested in __tests__/diagToken.test.ts.
//
// The token comes from the edge secret STRIPE_DIAG_TOKEN (set by hand in the
// Supabase dashboard → Edge Functions → Secrets). It is never in source. When
// the secret is unset or empty the gate is CLOSED: every request is refused.
// Refusals answer 404 "not found" so the endpoint does not advertise itself.

export const DIAG_TOKEN_ENV = "STRIPE_DIAG_TOKEN";
export const DIAG_TOKEN_HEADER = "x-diag-token";

/** Minimum length for the configured secret; shorter values keep the gate closed. */
export const MIN_DIAG_TOKEN_LENGTH = 32;

/** Constant-time string comparison (length is not secret). */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True only when a strong secret is configured AND the header matches it. */
export function diagTokenOk(provided: string | null | undefined, configured: string | null | undefined): boolean {
  if (!configured || configured.length < MIN_DIAG_TOKEN_LENGTH) return false;
  if (!provided) return false;
  return timingSafeEqual(provided, configured);
}
