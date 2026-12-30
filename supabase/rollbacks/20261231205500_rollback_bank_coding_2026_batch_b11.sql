-- Undo batch B11 (2026 bank coding): puts its lines back to uncoded.
-- Removes only allocations whose note starts with the B11 tag, and only on lines
-- whose every allocation is a B11 one. Run by hand (copy into a new migration).
do $rb$
declare n int;
begin
  with t as (
    select a.bank_transaction_id id from public.transaction_allocation a
       join public.bank_transaction b on b.id = a.bank_transaction_id
     where b.status = 'coded'
     group by 1 having bool_and(coalesce(a.notes like '2026 bank coding batch B11 -%', false))
  ), d as (
    delete from public.transaction_allocation a using t where a.bank_transaction_id = t.id returning a.bank_transaction_id
  )
  update public.bank_transaction b set status = 'pending_coding'
    where b.id in (select bank_transaction_id from d) and b.status = 'coded';
  get diagnostics n = row_count;
  raise notice 'B11 rollback: % lines back to pending_coding', n;
end
$rb$;
