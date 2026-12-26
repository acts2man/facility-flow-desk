-- Tie six already-deposited checks to their bank deposits and take them out of Check Deposits
-- (data correction, owner decision 2026-12-26).
--
-- Six checks sat in Esther's Check Deposits queue ("to deposit") although each had been mobile
-- deposited months earlier. They were posted late (12/16-12/17) or voided and posted again, so the
-- queue asked for them again. Each matching bank deposit is still unclaimed:
--   check 1430968  $200   LLC-0006  deposit 2026-09-08   (8 x $25 payment rows)
--   check 1433892  $200   LLC-0006  deposit 2026-10-07   (8 x $25)
--   check 1437078  $200   LLC-0006  deposit 2026-11-05   (8 x $25)
--   check 1433565  $50    LLC-0001  deposit 2026-10-07
--   check 1436761  $50    LLC-0001  deposit 2026-11-05   (see below)
--   check 759635   $4500  LLC-0001  deposit 2026-10-08
-- Checked read-only before writing: no other unlinked payment of the same amount in the same
-- company sits near any of these deposits.
--
-- Check 1436761 was first posted as a PNI deposit on 11/5 and reconciled to the 11/5 deposit,
-- then that PNI row was voided on 12/16 ("incorrectly posted") and the check posted again as a
-- payment. The deposit still pointed at the voided PNI row. It is un-reconciled first
-- (unreconcile_deposit__impl), then reconciled to the payment.
--
-- Each deposit goes through public.reconcile_deposit_to_payments__impl, the function the Deposit
-- Matching screen uses. Then each queue item whose payments are all linked is removed the same way
-- check_deposit_remove() / 20261226171900 do, and its open task is cancelled. No payment amount,
-- invoice, balance or status is changed. Each deposit is its own sub-transaction; anything that no
-- longer looks exactly as checked is skipped with a WARNING. Re-running changes nothing.
do $mig$
declare
  v_plan jsonb := $plan$[
{"d": "74b4159c-e091-4313-8935-f095692fb520", "q": "d73d6c67-9cfb-4760-b602-709d930b3e70", "ref": "1430968", "a": "200", "l": "LLC-0006", "n": 8},
{"d": "fa5cb43d-54e2-4475-b2f9-57626e4a4136", "q": "b7f0f691-51d6-4ffb-bed8-dace06301420", "ref": "1433892", "a": "200", "l": "LLC-0006", "n": 8},
{"d": "3f55ac6d-7d77-4d95-822c-941a6706dc63", "q": "a522f9b8-8dc8-489a-9b99-f4bc265733e3", "ref": "1437078", "a": "200", "l": "LLC-0006", "n": 8},
{"d": "d1dfbef7-edf4-46db-ac6c-6958c16e617b", "q": "42d53cad-914e-4057-adda-9945cd951727", "ref": "1433565", "a": "50", "l": "LLC-0001", "n": 1},
{"d": "ad3cf88c-c221-4fdb-948c-b7754fcd3fc9", "q": "5fab975e-b17f-4376-a605-eb189668bb31", "ref": "1436761", "a": "50", "l": "LLC-0001", "n": 1, "voided_pni": "db99b058-52ca-4e47-a7ac-4e7f51762e17"},
{"d": "cd5bcf57-a4bd-4677-998a-cef3a4335fd6", "q": "52f762c6-b537-4fb6-9ced-19fb8f975fd4", "ref": "759635", "a": "4500", "l": "LLC-0001", "n": 1}
]$plan$::jsonb;
  v_reason constant text := 'Already mobile deposited before it was posted again; tied to its bank deposit (owner decision 2026-12-26)';
  e jsonb; v jsonb; v_dep uuid; v_q uuid; v_amt numeric; v_llc text; v_pni uuid;
  v_pay uuid[]; v_task uuid; n_ok int := 0; n_skip int := 0; n_removed int := 0;
begin
  if jsonb_array_length(v_plan) <> 6 or (select sum((x->>'a')::numeric) from jsonb_array_elements(v_plan) x) <> 5200 then
    raise warning 'tie Esther checks: plan check failed, nothing changed';
    return;
  end if;

  for e in select * from jsonb_array_elements(v_plan) loop
    v_dep := (e->>'d')::uuid; v_q := (e->>'q')::uuid; v_amt := (e->>'a')::numeric; v_llc := e->>'l';
    v_pni := nullif(e->>'voided_pni', '')::uuid;
    begin
      -- the payments: exactly the queue item's rows, all this check, unlinked, live, same company
      select array_agg(ap.id order by ap.id) into v_pay
        from public.check_deposit_payment cdp
        join public.accounting_payment ap on ap.id = cdp.payment_id
       where cdp.deposit_id = v_q;
      if v_pay is null or cardinality(v_pay) <> (e->>'n')::int
         or (select count(*) from public.accounting_payment ap
              where ap.id = any(v_pay) and ap.reference_number = e->>'ref' and ap.llc_id = v_llc
                and ap.bank_transaction_id is null and coalesce(ap.is_soft_deleted, false) = false
                and coalesce(ap.cash_not_deposited, false) = false and ap.method = 'check'
                and coalesce(ap.status, '') <> 'reversed') <> cardinality(v_pay)
         or (select sum(ap.amount) from public.accounting_payment ap where ap.id = any(v_pay)) <> v_amt
         or not exists (select 1 from public.check_deposit cd where cd.id = v_q and cd.status = 'to_deposit') then
        raise warning 'check % skipped: queue item or its payments no longer as checked', e->>'ref';
        n_skip := n_skip + 1; continue;
      end if;

      if v_pni is not null then
        -- deposit still reconciled only to the voided PNI row of this same check
        if not exists (select 1 from public.bank_transaction b
                        where b.id = v_dep and b.direction = 'credit' and b.status = 'reconciled'
                          and coalesce(b.has_matched_payments, false) = false
                          and b.amount = v_amt and b.llc_id = v_llc
                          and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
                          and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id))
           or (select count(*) from public.pni_transaction t where t.bank_transaction_id = v_dep) <> 1
           or not exists (select 1 from public.pni_transaction t
                           where t.id = v_pni and t.bank_transaction_id = v_dep and t.voided_at is not null
                             and t.reference_number = e->>'ref' and t.amount = v_amt) then
          raise warning 'check % skipped: deposit no longer tied only to the voided PNI row', e->>'ref';
          n_skip := n_skip + 1; continue;
        end if;
        v := public.unreconcile_deposit__impl(v_dep);
        if not coalesce((v->>'ok')::boolean, false) or (v->>'pni_unlinked')::int <> 1 or (v->>'payments_unlinked')::int <> 0 then
          raise exception 'unreconcile of % did not do exactly one PNI unlink: %', v_dep, v;
        end if;
      end if;

      if not exists (select 1 from public.bank_transaction b
                      where b.id = v_dep and b.direction = 'credit' and b.status = 'pending_coding'
                        and coalesce(b.has_matched_payments, false) = false
                        and b.amount = v_amt and b.llc_id = v_llc
                        and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
                        and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
                        and not exists (select 1 from public.pni_transaction t where t.bank_transaction_id = b.id)) then
        raise exception 'deposit % is not an unmatched pending credit of %', v_dep, v_amt;
      end if;

      v := public.reconcile_deposit_to_payments__impl(v_dep, v_pay, '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then
        raise exception 'reconcile refused: %', v->>'error';
      end if;

      update public.check_deposit
         set status = 'removed', removed_at = now(), removed_reason = v_reason, updated_at = now()
       where id = v_q and status = 'to_deposit'
      returning task_id into v_task;
      if not found then
        raise exception 'queue item % was no longer to_deposit', v_q;
      end if;
      insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
      values (v_q, 'removed', null, jsonb_build_object('reason', v_reason, 'bank_transaction_id', v_dep));
      n_removed := n_removed + 1;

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
      raise warning 'check % failed, nothing kept for it: %', e->>'ref', sqlerrm;
      n_skip := n_skip + 1;
    end;
  end loop;

  raise notice 'tie Esther checks: % tied and removed from Check Deposits (% items), % skipped, of 6', n_ok, n_removed, n_skip;
end
$mig$;
