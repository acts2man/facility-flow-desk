-- Vendor activity flag: standardise on `is_active`, retire `active`.
--
-- THE PROBLEM: public.vendor carries TWO boolean activity flags and they
-- disagree. As of this migration, of 243 vendor rows:
--     active    = true on 171 rows   (false on 71)
--     is_active = true on 240 rows   (false on 3)
--     the two columns disagree on 70 rows
--
-- Only `is_active` has ever been written by the application — every vendor
-- create/update path sets it and nothing sets `active`:
--     src/pages/Vendors.jsx                     (form + list filter + badge)
--     src/pages/BulkVendorSetup.jsx             (is_active: true)
--     src/lib/provisionVendorFromStaff.js       (is_active: true)
--     src/components/finance/VendorCombobox.jsx (is_active !== false)
--     src/pages/CheckRegister.jsx               (is_active !== false)
-- `active` is a leftover from the Base44-era import; its 71 falses are stale
-- and would silently hide ~68 legitimately-active vendors from any picker that
-- read the wrong column.
--
-- WHY RENAME AND NOT DROP: a rename is a safety window. Anything still reading
-- `vendor.active` fails loudly and immediately (column does not exist) instead
-- of quietly reading a stale value, and the data is still there to inspect or
-- roll back. Drop it in a follow-up once the live app has run a full cycle:
--     ALTER TABLE public.vendor DROP COLUMN active_deprecated;
--
-- Verified before writing this migration: no view, no RLS policy (vendor has a
-- single `authenticated_all` policy with qual `true`), and no SECURITY DEFINER
-- function references vendor.active. apply_vendor_rules and
-- auto_code_transactions both touch `vendor`, but only for
-- default_expense_category_id / default_facility_id / name; the `active` they
-- read belongs to vendor_rule, a different table, untouched here.
--
-- APPLY THIS MANUALLY: migrations in this repo are NOT auto-applied. Run it in
-- the Supabase SQL editor before publishing the frontend. Idempotent — safe to
-- re-run.

BEGIN;

-- 1. is_active becomes the sole, well-defined flag. It is currently NULLable;
--    the UI reads `is_active !== false`, so a NULL already means "active".
--    Make that explicit so nothing has to guess.
UPDATE public.vendor SET is_active = true WHERE is_active IS NULL;

ALTER TABLE public.vendor ALTER COLUMN is_active SET DEFAULT true;
ALTER TABLE public.vendor ALTER COLUMN is_active SET NOT NULL;

COMMENT ON COLUMN public.vendor.is_active IS
  'Authoritative vendor activity flag. The ONLY flag the app reads or writes. '
  'Inactive vendors are hidden from every payee picker but never deleted.';

-- 2. Retire `active`. Guarded so a re-run (or a database where the follow-up
--    DROP has already happened) is a no-op rather than an error.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'vendor' AND column_name = 'active'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'vendor' AND column_name = 'active_deprecated'
  ) THEN
    EXECUTE 'ALTER TABLE public.vendor RENAME COLUMN active TO active_deprecated';
    -- It was NOT NULL DEFAULT true. Nothing writes it any more, so drop both
    -- so a future insert that omits it can never be blocked by a dead column.
    EXECUTE 'ALTER TABLE public.vendor ALTER COLUMN active_deprecated DROP NOT NULL';
    EXECUTE 'ALTER TABLE public.vendor ALTER COLUMN active_deprecated DROP DEFAULT';
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'vendor' AND column_name = 'active_deprecated'
  ) THEN
    EXECUTE $c$
      COMMENT ON COLUMN public.vendor.active_deprecated IS
        'DEPRECATED (renamed from "active" 2026-07-31). Stale Base44-era flag that '
        'disagreed with is_active on ~70 rows. Never read it. Use is_active. '
        'Safe to DROP once the live app has run a full cycle against this rename.'
    $c$;
  END IF;
END $$;

COMMIT;
