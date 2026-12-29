-- Take two leftover "credit on account" rows out of Check Deposits, and tie Debbie Havens'
-- December check to its bank deposit (data correction, owner decision 2026-12-29).
--
-- When a check pays more than one invoice can take, the billing run splits the extra into its own
-- payment row (method check, "Remainder from split payment ... held as cash on account"). On
-- 2026-12-20 two such rows were made, and Check Deposits treated each as a new paper check:
--   D.H. $71.86  LLC-0001  part of CEPS check 1439830 ($1,464.80: $892.94 + $500.00 for another
--                resident + this $71.86), mobile deposited 2026-12-07 (deposit eda7289e..., still
--                unclaimed). Tie all three rows of the check to that deposit, then remove the item.
--   S.F. $50.00  LLC-0010  part of check 60087546 ($1,444.07), already deposited 2026-04-07 and
--                linked to its other row. Remove the item only.
-- Same steps as 20261227023500: public.reconcile_deposit_to_payments__impl for the tie, then the
-- check_deposit_remove() pattern and the open task cancelled. No amount, invoice, balance or status
-- of any payment changes. Each part is its own sub-transaction; anything no longer as checked is
-- skipped with a WARNING. Re-running changes nothing.
do $mig$
declare
  v_reason constant text := 'Leftover credit from a split payment, not a new check; the check was already deposited (owner decision 2026-12-29)';
  v_dep constant uuid := 'eda7289e-3bdb-4d96-8581-e6a6b83659a7';
  v_pay constant uuid[] := array['2721b6d3-5526-4e74-9955-272fe95c038c','7986d28c-f7f3-431c-89b6-a5bc998c038e','8a4cad76-0f9f-4e23-b8ee-e7be02c2b1e6']::uuid[];
  v_items constant jsonb := '[{"q":"4a4b359c-529e-407b-aab0-69444a445369","p":"7986d28c-f7f3-431c-89b6-a5bc998c038e","a":"71.86","tie":true},
                               {"q":"9746a25d-8b9f-42ef-a9a5-8cb7d98cb743","p":"1accb894-5a4b-4d70-8846-a27528b75e56","a":"50.00","tie":false}]';
  e jsonb; v jsonb; v_q uuid; v_task uuid; n_ok int := 0; n_skip int := 0;
begin
  for e in select * from jsonb_array_elements(v_items) loop
    v_q := (e->>'q')::uuid;
    begin
      -- the queue item: still to deposit, holding exactly this one leftover row
      if not exists (select 1 from public.check_deposit cd where cd.id = v_q and cd.status = 'to_deposit')
         or (select count(*) from public.check_deposit_payment c where c.deposit_id = v_q) <> 1
         or not exists (select 1 from public.check_deposit_payment c
                          join public.accounting_payment ap on ap.id = c.payment_id
                         where c.deposit_id = v_q and ap.id = (e->>'p')::uuid
                           and ap.amount = (e->>'a')::numeric and ap.invoice_id is null
                           and ap.posted_by_email = 'system:recurring-billing'
                           and ap.notes like 'Remainder from split payment%'
                           and ap.bank_transaction_id is null
                           and coalesce(ap.is_soft_deleted, false) = false) then
        raise warning 'item % skipped: no longer as checked', v_q;
        n_skip := n_skip + 1; continue;
      end if;

      if (e->>'tie')::boolean then
        if (select count(*) from public.accounting_payment ap
             where ap.id = any(v_pay) and ap.reference_number = '1439830' and ap.llc_id = 'LLC-0001'
               and ap.method = 'check' and ap.bank_transaction_id is null
               and coalesce(ap.is_soft_deleted, false) = false and coalesce(ap.cash_not_deposited, false) = false
               and coalesce(ap.status, '') <> 'reversed') <> 3
           or (select sum(amount) from public.accounting_payment where id = any(v_pay)) <> 1464.80
           or not exists (select 1 from public.bank_transaction b
                           where b.id = v_dep and b.direction = 'credit' and b.status = 'pending_coding'
                             and coalesce(b.has_matched_payments, false) = false
                             and b.amount = 1464.80 and b.llc_id = 'LLC-0001'
                             and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
                             and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
                             and not exists (select 1 from public.pni_transaction t where t.bank_transaction_id = b.id)) then
          raise warning 'check 1439830 skipped: payments or deposit no longer as checked';
          n_skip := n_skip + 1; continue;
        end if;
        v := public.reconcile_deposit_to_payments__impl(v_dep, v_pay, '{}'::uuid[]);
        if not coalesce((v->>'ok')::boolean, false) then
          raise exception 'reconcile refused: %', v->>'error';
        end if;
      end if;

      update public.check_deposit
         set status = 'removed', removed_at = now(), removed_reason = v_reason, updated_at = now()
       where id = v_q and status = 'to_deposit'
      returning task_id into v_task;
      if not found then
        raise exception 'queue item % was no longer to_deposit', v_q;
      end if;
      insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
      values (v_q, 'removed', null, jsonb_build_object('reason', v_reason));

      if v_task is not null then
        update public.task
           set status = 'cancelled', closed_at = coalesce(closed_at, now()), last_activity_at = now(),
               review_note = 'Closed automatically - taken out of Check Deposits: ' || v_reason
         where id = v_task and status in ('pending', 'rework', 'submitted');
        if found then
          insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
          values (v_task, 'cancelled', 'pending', 'cancelled', null, 'Taken out of Check Deposits: ' || v_reason);
        end if;
      end if;
      n_ok := n_ok + 1;
    exception when others then
      raise warning 'item % failed, nothing kept for it: %', v_q, sqlerrm;
      n_skip := n_skip + 1;
    end;
  end loop;
  raise notice 'leftover split checks: % removed from Check Deposits, % skipped, of 2', n_ok, n_skip;
end
$mig$;
