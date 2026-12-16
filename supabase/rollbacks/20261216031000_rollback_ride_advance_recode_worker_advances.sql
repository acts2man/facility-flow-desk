-- Rollback for 20261216031000_ride_advance_recode_worker_advances.sql.
-- Puts the 15 recoded ride-charge allocations back on Transportation (240)
-- with no worker, exactly as they were on 2026-12-16 (resident_id was null on
-- all 15 before the recode). Run by hand only, in a transaction, and only for
-- these 15 allocation ids.
begin;
update public.transaction_allocation
   set expense_category_id = (select id from public.expense_category where code = '240' and active),
       staff_id = null
 where id in (
  'e05d2439-62b0-4e02-8dc0-cf2adb6287b4','ab1f98d0-8fad-4edb-9fff-c2bdc677272d',
  'fa720710-064a-4cae-b4ff-cb3a1fe8f679','7295ed99-08ea-4b18-92c9-0ea706935b15',
  'f14c70c8-4396-4548-8b5e-c3a7c63a3508','0b6166bc-7c4e-4df8-9b7b-431662aff174',
  '40441d03-c5ca-48b5-94c5-0ab32d569bd1','b80bcb14-69e4-4cc1-bdea-d4444b95e0f5',
  '5c24b4c5-1a2b-4a98-a12c-43d2aa55beb6','34a43eb4-c0c1-4e3c-853d-863fe93f59f0',
  '5f68ccff-64c5-49d1-b261-ee39827f93f2','210338d1-5223-41a0-81c4-61c2a1a8e48e',
  'ba9f2bdb-36f1-4cc0-9321-1ba5cef8f6e4','bf6e4ab0-68fb-4abb-bd79-8d06b433f12e',
  'e9d2eced-cb9a-4cd9-bf40-36507efd7da3'
 );
-- expect 15 rows, then: commit;
