-- Tie four checks Leadership mobile-deposited on 2026-12-30 to their bank deposits (confirmation numbers on the
-- deposit receipts match the bank lines' REF numbers). Data correction only: no amount, invoice, balance or status
-- changes. Uses public.reconcile_deposit_to_payments__impl (the Deposit Matching path; it refuses unless the rows sum
-- exactly to the deposit). Two LLC-0001 rows of check #167 -> one $5,000 deposit; LLC-0003 check #761103 -> one $5,000
-- deposit; two $100 PNI-only checks -> two $100 LLC-0001 deposits. Any Check Deposits "to deposit" item whose payments
-- are then all tied is removed and its task cancelled. Each deposit is its own sub-transaction; anything that no longer
-- looks exactly as checked is skipped with a WARNING.

do $mig$
declare
  v_plan jsonb := $plan$[
{"d":"3172d791-f8a6-4300-92f8-71b8f2c9e60d","a":"5000","l":"LLC-0001","p":["e8cb4f13-7584-4d9d-929d-f1a7b7010648","daf5878e-9288-49f6-b61a-4f6b9a8c6745"],"t":[]},
{"d":"1b3a1727-aa93-4924-babd-c8de678916be","a":"5000","l":"LLC-0003","p":["5a61c040-9fa2-4a01-b132-f221527ed921"],"t":[]},
{"d":"cb5cd066-386c-448a-9e76-48df505b72f8","a":"100","l":"LLC-0001","p":[],"t":["5cd2b3eb-973f-4095-a798-2ff97b2e34c7"]},
{"d":"6a1d44ab-872c-4ce3-8242-e3d40b8e825f","a":"100","l":"LLC-0001","p":[],"t":["e14f484a-df6e-4999-a53e-3bebdf300a78"]}
]$plan$::jsonb;
  v_reason constant text := 'Already deposited; tied to its bank deposit (Leadership, mobile deposits of 2026-12-30)';
  e jsonb; v jsonb; v_dep uuid; v_amt numeric; v_llc text; v_pay uuid[]; v_pni uuid[];
  q record; n_ok int := 0; n_skip int := 0;
begin
  if jsonb_array_length(v_plan) <> 4
     or (select sum((x->>'a')::numeric) from jsonb_array_elements(v_plan) x) <> 10200.00 then
    raise warning 'tie checks: plan check failed, nothing changed';
    return;
  end if;

  for e in select * from jsonb_array_elements(v_plan) loop
    v_dep := (e->>'d')::uuid; v_amt := (e->>'a')::numeric; v_llc := e->>'l';
    select coalesce(array_agg(x::uuid), '{}') into v_pay from jsonb_array_elements_text(e->'p') x;
    select coalesce(array_agg(x::uuid), '{}') into v_pni from jsonb_array_elements_text(e->'t') x;
    begin
      if (select count(*) from public.accounting_payment ap
           where ap.id = any(v_pay) and ap.llc_id = v_llc and ap.bank_transaction_id is null
             and not coalesce(ap.is_soft_deleted, false) and not coalesce(ap.cash_not_deposited, false)
             and lower(coalesce(ap.method, '')) = 'check'
             and not exists (select 1 from public.bank_payment_match m where m.payment_id = ap.id)) <> cardinality(v_pay)
         or (select count(*) from public.pni_transaction t
              where t.id = any(v_pni) and t.llc_id = v_llc and t.bank_transaction_id is null
                and t.voided_at is null and t.deleted_at is null and t.txn_type = 'deposit') <> cardinality(v_pni)
         or not exists (select 1 from public.bank_transaction b
                         where b.id = v_dep and b.direction = 'credit' and b.status = 'pending_coding'
                           and coalesce(b.has_matched_payments, false) = false and b.amount = v_amt and b.llc_id = v_llc
                           and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
                           and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
                           and not exists (select 1 from public.pni_transaction t where t.bank_transaction_id = b.id)
                           and not exists (select 1 from public.bank_payment_match m where m.bank_transaction_id = b.id)) then
        raise warning 'deposit % skipped: no longer as checked', v_dep;
        n_skip := n_skip + 1; continue;
      end if;

      v := public.reconcile_deposit_to_payments__impl(v_dep, v_pay, v_pni);
      if not coalesce((v->>'ok')::boolean, false) then
        raise exception 'reconcile refused: %', v->>'error';
      end if;

      for q in
        select cd.id, cd.task_id from public.check_deposit cd
         where cd.status = 'to_deposit'
           and exists (select 1 from public.check_deposit_payment c2 where c2.deposit_id = cd.id and c2.payment_id = any(v_pay))
           and not exists (select 1 from public.check_deposit_payment c3 join public.accounting_payment ap on ap.id = c3.payment_id
                            where c3.deposit_id = cd.id and ap.bank_transaction_id is null and not coalesce(ap.is_soft_deleted, false))
      loop
        update public.check_deposit
           set status = 'removed', removed_at = now(), removed_reason = v_reason, updated_at = now()
         where id = q.id and status = 'to_deposit';
        insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
        values (q.id, 'removed', null, jsonb_build_object('reason', v_reason, 'bank_transaction_id', v_dep));
        if q.task_id is not null then
          update public.task
             set status = 'cancelled', closed_at = coalesce(closed_at, now()), last_activity_at = now(),
                 review_note = 'Closed automatically - taken out of Check Deposits: ' || v_reason
           where id = q.task_id and status in ('pending', 'rework', 'submitted');
          if found then
            insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
            values (q.task_id, 'cancelled', 'pending', 'cancelled', null, 'Taken out of Check Deposits: ' || v_reason);
          end if;
        end if;
      end loop;
      n_ok := n_ok + 1;
    exception when others then
      raise warning 'deposit % failed, nothing kept for it: %', v_dep, sqlerrm;
      n_skip := n_skip + 1;
    end;
  end loop;
  raise notice 'tie checks: % tied, % skipped, of 4', n_ok, n_skip;
end
$mig$;
