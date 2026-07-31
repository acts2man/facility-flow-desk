/**
 * resolveStripeWebhookSecret (shared Edge Function helper)
 *
 * Sibling of resolveStripeKey.ts, for the STANDALONE per-LLC Stripe model. Each
 * LLC registers its OWN webhook endpoint in its OWN standalone Stripe account,
 * which yields that endpoint's OWN signing secret (whsec_…). We store it as a
 * Supabase secret named after the LLC's TEXT code:
 *
 *   STRIPE_WEBHOOK_SECRET_<LLC code with '-' replaced by '_'>
 *   e.g.  LLC-0013  ->  STRIPE_WEBHOOK_SECRET_LLC_0013
 *
 * This is a DIFFERENT secret from the API key (STRIPE_SECRET_KEY_<code>): the API
 * key authenticates our outbound calls; the webhook secret verifies Stripe's
 * inbound signature (the `Stripe-Signature` header HMAC).
 *
 * The `?llc=` URL param on the shared webhook endpoint only SELECTS which secret
 * to verify against — it is untrusted. A forged param proves nothing: the raw
 * body must still cryptographically verify under the resolved secret, or the
 * request is rejected.
 *
 * @param llcId The LLC's TEXT code (e.g. "LLC-0001"). Strictly validated against
 *              /^LLC-\d{4}$/ before it is ever used to build an env var name —
 *              unvalidated input is never interpolated into an env lookup.
 * @returns The LLC's webhook signing secret, or null if the code is malformed or
 *          no secret is configured for that LLC.
 */
export function resolveStripeWebhookSecret(llcId: string): string | null {
  if (typeof llcId !== "string" || !/^LLC-\d{4}$/.test(llcId)) {
    return null;
  }
  const secretName = "STRIPE_WEBHOOK_SECRET_" + llcId.replace("-", "_");
  return Deno.env.get(secretName) ?? null;
}
