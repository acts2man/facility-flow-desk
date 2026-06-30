/**
 * resolveStripeKey (shared Edge Function helper)
 *
 * STANDALONE per-LLC Stripe model. Each LLC has its OWN standalone Stripe
 * account with its OWN secret key (sk_live_…), stored as a separate Supabase
 * secret named after the LLC's TEXT code:
 *
 *   STRIPE_SECRET_KEY_<LLC code with '-' replaced by '_'>
 *   e.g.  LLC-0013  ->  STRIPE_SECRET_KEY_LLC_0013
 *
 * There is NO Stripe Connect, NO single global platform key, and NO
 * "Stripe-Account" impersonation header. Each LLC authenticates Stripe API
 * calls with its own key directly.
 *
 * The PRESENCE of the secret is what enables Stripe for that LLC: an LLC with
 * no configured secret resolves to null, and callers must treat that as a
 * graceful no-op (deliver the invoice with no pay link) — never an error.
 *
 * @param llcId The LLC's TEXT code (e.g. "LLC-0001"). Strictly validated
 *              against /^LLC-\d{4}$/ before it is ever used to build an env
 *              var name — unvalidated input is never interpolated into an env
 *              lookup.
 * @returns The LLC's Stripe secret key, or null if the code is malformed or no
 *          secret is configured for that LLC.
 */
export function resolveStripeKey(llcId: string): string | null {
  if (typeof llcId !== "string" || !/^LLC-\d{4}$/.test(llcId)) {
    return null;
  }
  const secretName = "STRIPE_SECRET_KEY_" + llcId.replace("-", "_");
  return Deno.env.get(secretName) ?? null;
}
