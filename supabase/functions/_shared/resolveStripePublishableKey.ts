/**
 * resolveStripePublishableKey (shared Edge Function helper)
 *
 * The publishable-key twin of resolveStripeKey.ts, and it exists for exactly one
 * reason: Stripe Elements runs in the FAMILY'S BROWSER, and Elements must be
 * initialised with the publishable key of the SAME standalone Stripe account the
 * PaymentIntent will be created on. Each LLC has its own account, so each LLC
 * has its own pk_live_… — there is no single platform key to fall back on.
 *
 * Per-LLC secret name, identical convention to the secret key:
 *
 *   STRIPE_PUBLISHABLE_KEY_<LLC code with '-' replaced by '_'>
 *   e.g.  LLC-0013  ->  STRIPE_PUBLISHABLE_KEY_LLC_0013
 *
 * A publishable key is not a secret — it ships to the browser by design — but it
 * is still stored as a Supabase secret rather than hardcoded, because WHICH key
 * is correct depends on the LLC and getting that wrong would create the
 * PaymentIntent on one account while the browser tokenised the card on another.
 *
 * @param llcId The LLC's TEXT code (e.g. "LLC-0013"), strictly validated against
 *              /^LLC-\d{4}$/ before it is ever interpolated into an env lookup.
 * @returns The LLC's Stripe publishable key, or null when the code is malformed
 *          or no key is configured — in which case hosted checkout is simply not
 *          available for that LLC and the caller must say so rather than guess.
 */
export function resolveStripePublishableKey(llcId: string): string | null {
  if (typeof llcId !== "string" || !/^LLC-\d{4}$/.test(llcId)) {
    return null;
  }
  const secretName = "STRIPE_PUBLISHABLE_KEY_" + llcId.replace("-", "_");
  return Deno.env.get(secretName) ?? null;
}
