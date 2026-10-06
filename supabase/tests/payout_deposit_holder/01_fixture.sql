-- Fixture for 20261006204454_staff_payout_deposit_holder.sql.
--
-- Loaded AFTER supabase/tests/form_1099/01_fixture.sql and the 1099 migration
-- (20261002194233), so get_form_1099_report() is the real function over the
-- same seed payees. This adds two more people to staff:
--
--   Hana Holder — a spouse who is ALSO a paid worker with her own vendor and
--                 ledger row. If the deposit link ever leaked into 1099
--                 attribution, Ana's money would move onto Hana's row (or the
--                 other way round) and the totals would change.
--   Hal Holder  — a holder with no vendor and no money, so deleting the row is
--                 allowed and the ON DELETE SET NULL can be proven.
--
-- Nothing here touches the live database.
\set ON_ERROR_STOP on

insert into public.staff (id, first_name, last_name) values
  ('00000000-0000-0000-0000-0000000000aa', 'Hana', 'Holder'),
  ('00000000-0000-0000-0000-0000000000ab', 'Hal',  'Holder');

insert into public.vendor (id, name, display_name, payee_type, is_1099, staff_id) values
  ('00000000-0000-0000-0000-0000000000a9', 'Hana Holder', 'Hana Holder', '1099_contractor', true, '00000000-0000-0000-0000-0000000000aa');

insert into public.contractor_payment (staff_id, vendor_id, llc_id, pay_date, net_amount, taxable_1099, check_register_id, status) values
  ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000a9', 'LLC-0001', '2026-04-10', 2200.00, true, null, 'recorded');
