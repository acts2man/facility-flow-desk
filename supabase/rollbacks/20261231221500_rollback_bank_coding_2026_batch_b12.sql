-- Undo batch B12 (2026 bank coding). Run by hand (copy into a new migration).
-- 1) Puts its lines back to uncoded: removes only allocations whose note starts with the B12 tag, and only
--    on lines whose every allocation is a B12 one.
-- 2) Voids (never deletes) the payout rows B12 added (notes contain ', batch B12.'), so they leave the 1099.
do $rb$
declare n int; m int;
begin
  with t as (
    select a.bank_transaction_id id from public.transaction_allocation a
      join public.bank_transaction b on b.id = a.bank_transaction_id
     where b.status = 'coded'
     group by 1 having bool_and(coalesce(a.notes like '2026 bank coding batch B12 -%', false))
  ), d as (
    delete from public.transaction_allocation a using t where a.bank_transaction_id = t.id returning a.bank_transaction_id
  )
  update public.bank_transaction b set status = 'pending_coding'
    where b.id in (select bank_transaction_id from d) and b.status = 'coded';
  get diagnostics n = row_count;
  update public.contractor_payment set status = 'voided', notes = notes || ' VOIDED: batch B12 rolled back.'
   where notes like '%, batch B12.%' and status <> 'voided';
  get diagnostics m = row_count;
  raise notice 'B12 rollback: % lines back to pending_coding, % payout rows voided', n, m;
end
$rb$;
