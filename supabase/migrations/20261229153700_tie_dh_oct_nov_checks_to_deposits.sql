-- Tie D.H.'s October and November CEPS checks to their bank deposits (data correction, owner
-- decision 2026-12-29). Same shape as 20261229150700 (her December check).
--
-- Each CEPS check is $1,464.80 = $892.94 + $71.86 for D.H. (her $964.80 share, split across two
-- months by the oldest-first credit) + $500.00 for another resident. Each was mobile deposited to
-- LLC-0001 and the deposit never claimed:
--   check 1433568 -> deposit c68a381a... 2026-10-07 $1,464.80
--   check 1436762 -> deposit 111e8f15... 2026-11-09 $1,464.80
-- Tie through public.reconcile_deposit_to_payments__impl. No amount, invoice, balance or status of
-- any payment changes. Neither check has a Check Deposits item. Each check is its own
-- sub-transaction; anything no longer as checked is skipped with a WARNING. Re-running changes nothing.
do $mig$
declare
  v_items constant jsonb := '[
    {"ref":"1433568","dep":"c68a381a-5d15-47a9-ab6c-b6747f84b98f",
     "pays":["5384df8f-b19f-4a10-a85f-fa7c73c086f7","1a26db5f-43ab-48ca-887f-d2029b4be57e","7c04ab96-fcd1-49ca-be4b-423dafb43bf2"]},
    {"ref":"1436762","dep":"111e8f15-44df-4bfe-a38a-c0d9aae1d55b",
     "pays":["9d488b08-e786-4a22-96c7-46a95f5cb0f2","f6706501-7bcf-460e-b52c-d2a2e79824e9","4d42c975-dab9-41f8-a2b8-12cf1dc5748e"]}]';
  e jsonb; v jsonb; v_dep uuid; v_pay uuid[]; n_ok int := 0; n_skip int := 0;
begin
  for e in select * from jsonb_array_elements(v_items) loop
    v_dep := (e->>'dep')::uuid;
    v_pay := array(select jsonb_array_elements_text(e->'pays'))::uuid[];
    begin
      if (select count(*) from public.accounting_payment ap
           where ap.id = any(v_pay) and trim(ap.reference_number) = e->>'ref' and ap.llc_id = 'LLC-0001'
             and ap.method = 'check' and ap.bank_transaction_id is null and ap.invoice_id is not null
             and coalesce(ap.is_soft_deleted, false) = false and coalesce(ap.cash_not_deposited, false) = false
             and coalesce(ap.status, '') = 'completed') <> 3
         or (select sum(amount) from public.accounting_payment where id = any(v_pay)) <> 1464.80
         or not exists (select 1 from public.bank_transaction b
                         where b.id = v_dep and b.direction = 'credit' and b.status = 'pending_coding'
                           and coalesce(b.has_matched_payments, false) = false
                           and b.amount = 1464.80 and b.llc_id = 'LLC-0001'
                           and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
                           and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
                           and not exists (select 1 from public.pni_transaction t where t.bank_transaction_id = b.id)) then
        raise warning 'check % skipped: payments or deposit no longer as checked', e->>'ref';
        n_skip := n_skip + 1; continue;
      end if;
      v := public.reconcile_deposit_to_payments__impl(v_dep, v_pay, '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then
        raise exception 'reconcile refused: %', v->>'error';
      end if;
      n_ok := n_ok + 1;
    exception when others then
      raise warning 'check % failed, nothing kept for it: %', e->>'ref', sqlerrm;
      n_skip := n_skip + 1;
    end;
  end loop;
  raise notice 'D.H. Oct/Nov checks: % tied, % skipped, of 2', n_ok, n_skip;
end
$mig$;
