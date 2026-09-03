-- ============================================================================
-- The two RPCs that WRITE PAYMENT ROWS must not be callable with the anon key.
--
-- ── WHAT IS WRONG ───────────────────────────────────────────────────────────
-- Postgres grants EXECUTE on a new public-schema function to PUBLIC by default,
-- which in a Supabase project means `anon` — the role behind the publishable
-- key that ships inside every browser bundle. Both of these are SECURITY
-- DEFINER and both insert into accounting_payment:
--
--   record_portal_payment(jsonb, numeric, text, text, date, text, boolean)
--   cascade_payment_to_oldest(uuid, boolean)
--
-- So anyone holding the public key could post payments against invoices and
-- mark residents' balances settled. Neither function is called from client code
-- — record_portal_payment is called by stripe-webhook (service_role) after
-- Stripe confirms money settled, and cascade_payment_to_oldest is called only
-- from the trg_payment_clears_collections trigger — so nothing legitimate is
-- using the anon grant.
--
-- This is a pre-existing default, not something the pay portal introduced. It
-- is closed here because the portal's account-balance payment is the first
-- feature to depend on record_portal_payment, and shipping that on top of an
-- open write path would be shipping the hole.
--
-- ── WHY THE TRIGGER STILL WORKS ─────────────────────────────────────────────
-- payment_clears_collections_queue() is itself SECURITY DEFINER and owned by
-- postgres, so the cascade call inside it executes as postgres regardless of
-- what the calling role may execute directly. Revoking here removes the direct
-- path and nothing else.
--
-- `public, anon` matches the convention every other privileged function in this
-- schema follows (see 20260808120000, 20260829120000). `authenticated` is left
-- as it is: narrowing a role the CRM actually signs in as belongs in its own
-- change, with its own testing.
-- ============================================================================

revoke execute on function public.record_portal_payment(jsonb, numeric, text, text, date, text, boolean) from public, anon;
grant  execute on function public.record_portal_payment(jsonb, numeric, text, text, date, text, boolean) to service_role;

revoke execute on function public.cascade_payment_to_oldest(uuid, boolean) from public, anon;
grant  execute on function public.cascade_payment_to_oldest(uuid, boolean) to service_role;
