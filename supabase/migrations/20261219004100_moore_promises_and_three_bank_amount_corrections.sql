-- Two independent, guarded data changes approved by Leadership on 2026-12-18 (initials only in the public repo).
--
-- (A) Two promises to pay, due 2026-12-22, for A.M. (LLC-0001, MasterCare Long-Term): October invoice
--     LLC0001-INV-2026-0207 and November invoice LLC0001-INV-2026-0251, $6,517.97 each. Same shape the Collections
--     screen writes (AddPTPDialog): one row per invoice, one shared promise group, status 'pending', payer from the
--     invoice; an 'active' case moves to 'payment_plan'. Nothing else changes.
--
-- (B) Three payments recorded on 11/24/26 for MORE than the bank deposit (checked against the 11/24 deposit list):
--     D.P. (LLC-0003) Feb invoice 11200631-DP   payment 5,400.00 -> 2,700.00 (bank 2,700.00; leaves 2,700.00 open)
--     L.M. (LLC-0003) Aug invoice LLC0003-INV-2026-0098 payment 5,457.60 -> 4,457.40 (the August increase of 1,000.20
--          arrived as its own deposit, which had been put on the June invoice; that 1,000.20 row moves to August, keeping
--          its bank match, so August is paid in full and June's 1,000.20 increase is open)
--     R.P. (LLC-0002) Sep invoice LLC0002-INV-2026-0041 payment 5,318.54 -> 4,963.97 (bank 4,963.97; leaves 354.57 open)
--     Total payments reduced: 4,054.77. Amount changes use the house function edit_payment_amount__impl (soft-voids the
--     old row, inserts the corrected row, recomputes the invoice from its live payments); nothing is hard-deleted.
--     One billing_audit_log row per change, performed_by 'System'. Open collection cases for these resident/payer pairs
--     are re-totalled from open invoice balances.
--
-- Each block checks exact row ids, amounts and states first; any mismatch rolls back ONLY that block with a WARNING
-- (never fails the deploy; re-running writes nothing). Nothing here bills, schedules, emails or changes a billing profile.

-- ─────────────────────────────── (A) promises ───────────────────────────────
do $ptp$
declare
  c_case constant uuid := 'e5fd18be-5718-416f-a296-b902a7cf42bd';
  c_res  constant uuid := '2571ae70-cd58-4d11-80b0-494f1a328f59';
  c_mclt constant uuid := '70391de7-21d5-4c81-b4b4-7f87b6a7b02b';
  v_group text := gen_random_uuid()::text;
  inv record; v_n int := 0;
begin
  for inv in
    select * from accounting_invoice
     where id in ('65657baf-cb0a-49ad-a8a2-ab211fac32ad','f9affd83-72f1-4c9f-bdaa-474e69e0a34a')
     order by period_start
     for update
  loop
    if inv.number not in ('LLC0001-INV-2026-0207','LLC0001-INV-2026-0251') or inv.llc_id <> 'LLC-0001'
       or inv.resident_id <> c_res or inv.payer_alias_id <> c_mclt then
      raise exception 'ABORT invoice % does not match', inv.number; end if;
    if inv.status not in ('open','overdue') or coalesce(inv.is_soft_deleted,false) or inv.voided_at is not null
       or inv.balance <> 6517.97 then
      raise exception 'ABORT invoice % is % with balance %', inv.number, inv.status, inv.balance; end if;
    if exists (select 1 from promise_to_pay p where p.invoice_id = inv.id and p.status = 'pending') then
      raise exception 'ABORT invoice % already has a pending promise', inv.number; end if;

    insert into promise_to_pay (collection_case_id, resident_id, payer_alias_id, payer_name, llc_id, invoice_id,
                                amount, promise_date, status, notes, promise_group_id, created_by)
    values (c_case, inv.resident_id, inv.payer_alias_id, 'MasterCare Long-Term', inv.llc_id, inv.id,
            6517.97, '2026-12-22', 'pending',
            'Promise to pay '||inv.number||' by 12/22/26. Entered by System (approved by Leadership 2026-12-18).',
            v_group, 'system');
    v_n := v_n + 1;
  end loop;
  if v_n <> 2 then raise exception 'ABORT expected 2 invoices, found %', v_n; end if;

  if not exists (select 1 from collection_case where id = c_case and resident_id = c_res and payer_alias_id = c_mclt) then
    raise exception 'ABORT collection case missing'; end if;
  update collection_case set status = 'payment_plan', last_activity_at = now()
   where id = c_case and status = 'active';
  -- Its stored balance is stale; re-total it from open invoice balances (same rule as the payment trigger).
  update collection_case
     set balance_due = (select greatest(coalesce(sum(ai.balance),0),0) from accounting_invoice ai
                         where ai.resident_id = c_res and ai.payer_alias_id = c_mclt
                           and ai.status not in ('paid','void') and not coalesce(ai.is_soft_deleted,false)
                           and ai.voided_at is null)
   where id = c_case;

  if coalesce(current_setting('app.moore_ptp_dry_run', true),'') = 'on' then
    raise exception 'DRY RUN (rolled back): % promises', v_n; end if;
  raise notice 'Recorded % promises to pay for 2026-12-22', v_n;
exception when others then
  raise warning 'A.M. promises to pay skipped, nothing written: %', sqlerrm;
end $ptp$;

-- ─────────────────────── (B) three bank-amount corrections ───────────────────────
do $fix$
declare
  c_mclt constant uuid := '70391de7-21d5-4c81-b4b4-7f87b6a7b02b';
  -- D.P.
  c_dp_pay constant uuid := 'fa036cec-763a-46de-8294-bff4d01d8556';
  c_dp_inv constant uuid := '35d60a8f-b9ce-466a-8a44-f7c3efd84911';
  -- L.M.
  c_lm_aug_pay  constant uuid := 'ca770743-cc29-48fe-aefa-d0b3697f80e2';
  c_lm_aug_inv  constant uuid := 'd54d991c-2cb9-481c-91a4-b3429ef64e2c';
  c_lm_jun_inv  constant uuid := '7e2d9cdc-a415-455d-a348-b4769c4b6863';
  c_lm_incr_pay constant uuid := 'f9f575a6-9700-426a-9962-60cba61ca0a2';
  c_lm_jun_pay  constant uuid := '28066447-9734-4875-adb2-c94b99a5ce17';
  -- R.P.
  c_rp_pay constant uuid := 'a0ed07e3-4f47-4dba-916a-a853d85d34e4';
  c_rp_inv constant uuid := 'ac101f4d-cbef-494f-98b6-c1dbcb4c276b';
  c_note constant text := 'approved by Leadership 2026-12-18';
  p record; i record; r jsonb; c record;
  v_before numeric; v_after numeric; v_paid numeric; v_bal numeric; v_open numeric;
  v_dp_new uuid; v_lm_new uuid; v_rp_new uuid;
begin
  -- Guards: each payment exactly as read on live 2026-12-19.
  for p in
    select x.*, ap.invoice_id ai, ap.amount amt, ap.status st, coalesce(ap.is_soft_deleted,false) del, ap.payment_date d,
           ap.payer_alias_id pa, ap.bank_transaction_id bt, coalesce(ap.payment_kind,'care') kind
      from (values (c_dp_pay, c_dp_inv, 5400.00, '11200631-DP', 'LLC-0003', false),
                   (c_lm_aug_pay, c_lm_aug_inv, 5457.60, 'LLC0003-INV-2026-0098', 'LLC-0003', false),
                   (c_lm_incr_pay, c_lm_jun_inv, 1000.20, 'LLC0003-INV-2026-0023', 'LLC-0003', true),
                   (c_lm_jun_pay, c_lm_jun_inv, 4457.40, 'LLC0003-INV-2026-0023', 'LLC-0003', true),
                   (c_rp_pay, c_rp_inv, 5318.54, 'LLC0002-INV-2026-0041', 'LLC-0002', false))
           as x(pid, iid, amount, num, llc, matched)
      left join accounting_payment ap on ap.id = x.pid
  loop
    if p.ai is distinct from p.iid or p.amt is distinct from p.amount or p.st <> 'completed' or p.del
       or p.pa <> c_mclt or p.kind <> 'care' or (p.bt is not null) <> p.matched
       or (p.pid <> c_lm_jun_pay and p.d <> '2026-11-24') then
      raise exception 'ABORT payment % on % is not as expected', p.pid, p.num; end if;
    select * into i from accounting_invoice where id = p.iid for update;
    if i.number <> p.num or i.llc_id <> p.llc or i.status <> 'paid' or i.balance <> 0 or i.payer_alias_id <> c_mclt
       or coalesce(i.credits_applied,0) <> 0 or coalesce(i.write_offs_applied,0) <> 0 then
      raise exception 'ABORT invoice % is not as expected', p.num; end if;
  end loop;
  -- Each invoice must hold exactly the live rows named above (no other live payment).
  if (select count(*) from accounting_payment
       where invoice_id in (c_dp_inv, c_lm_aug_inv, c_lm_jun_inv, c_rp_inv)
         and not coalesce(is_soft_deleted,false) and coalesce(status,'completed') <> 'reversed') <> 5 then
    raise exception 'ABORT unexpected live payment on one of the invoices'; end if;

  select coalesce(sum(amount),0) into v_before from accounting_payment
   where invoice_id in (c_dp_inv, c_lm_aug_inv, c_lm_jun_inv, c_rp_inv)
     and not coalesce(is_soft_deleted,false) and coalesce(status,'completed') <> 'reversed';

  -- D.P.
  r := edit_payment_amount__impl(c_dp_pay, 2700.00,
         'Bank deposit 11/24/26 was 2,700.00, not 5,400.00 ('||c_note||')');
  if not coalesce((r->>'ok')::boolean,false) then raise exception 'ABORT D.P. edit: %', r->>'error'; end if;
  v_dp_new := (r->>'payment_id')::uuid;

  -- R.P.
  r := edit_payment_amount__impl(c_rp_pay, 4963.97,
         'Bank deposit 11/24/26 was 4,963.97, not 5,318.54 ('||c_note||')');
  if not coalesce((r->>'ok')::boolean,false) then raise exception 'ABORT R.P. edit: %', r->>'error'; end if;
  v_rp_new := (r->>'payment_id')::uuid;

  -- L.M.: August row down to the base amount, then the separate 1,000.20 increase deposit moves from June to August.
  r := edit_payment_amount__impl(c_lm_aug_pay, 4457.40,
         'August base was 4,457.40; the 1,000.20 increase came as its own deposit ('||c_note||')');
  if not coalesce((r->>'ok')::boolean,false) then raise exception 'ABORT L.M. edit: %', r->>'error'; end if;
  v_lm_new := (r->>'payment_id')::uuid;

  update accounting_payment
     set invoice_id = c_lm_aug_inv,
         notes = coalesce(notes||E'\n','')||'[MOVED from invoice LLC0003-INV-2026-0023 to LLC0003-INV-2026-0098 by system on '
                 ||to_char((now() at time zone 'America/Los_Angeles')::date,'YYYY-MM-DD')
                 ||': this deposit is the August increase ('||c_note||')]'
   where id = c_lm_incr_pay and invoice_id = c_lm_jun_inv;
  if not found then raise exception 'ABORT L.M. move'; end if;

  -- Recompute June and August from their live payments (same rule as edit_payment_amount__impl).
  for i in select * from accounting_invoice where id in (c_lm_jun_inv, c_lm_aug_inv) for update loop
    select coalesce(sum(amount),0) into v_paid from accounting_payment
     where invoice_id = i.id and not coalesce(is_soft_deleted,false)
       and coalesce(status,'completed') <> 'reversed' and coalesce(payment_kind,'care') = 'care';
    v_bal := greatest(0, coalesce(i.total,0) - v_paid - coalesce(i.credits_applied,0) - coalesce(i.write_offs_applied,0));
    update accounting_invoice
       set amount_paid = v_paid, balance = v_bal,
           status = case when v_bal > 0 then case when i.status in ('open','overdue') then i.status else 'open' end
                         else case when i.status = 'write_off' then 'write_off' else 'paid' end end
     where id = i.id;
  end loop;

  -- Audit rows.
  insert into billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
  select ap.resident_id::text, 'Payment', x.eid::text, 'payment_bank_correction', x.fc, 'System', now(), x.n
    from (values
      (v_dp_new, c_dp_pay, 'amount 5400.00 -> 2700.00',
       'Payment '||c_dp_pay||' 5,400.00 -> 2,700.00 on 11200631-DP to match the 11/24/26 bank deposit ('||c_note||'). New row '||v_dp_new||'.'),
      (v_rp_new, c_rp_pay, 'amount 5318.54 -> 4963.97',
       'Payment '||c_rp_pay||' 5,318.54 -> 4,963.97 on LLC0002-INV-2026-0041 to match the 11/24/26 bank deposit ('||c_note||'). New row '||v_rp_new||'.'),
      (v_lm_new, c_lm_aug_pay, 'amount 5457.60 -> 4457.40',
       'Payment '||c_lm_aug_pay||' 5,457.60 -> 4,457.40 on LLC0003-INV-2026-0098; the August increase was a separate deposit ('||c_note||'). New row '||v_lm_new||'.'),
      (c_lm_incr_pay, c_lm_incr_pay, 'invoice LLC0003-INV-2026-0023 -> LLC0003-INV-2026-0098',
       'Payment '||c_lm_incr_pay||' (1,000.20, 11/24/26, bank match kept) moved from June to August; June increase 1,000.20 now open ('||c_note||').')
    ) as x(eid, src, fc, n)
    join accounting_payment ap on ap.id = x.src;

  -- Re-total open collection cases for these resident/payer pairs.
  for c in
    select distinct cc.id, cc.resident_id, cc.payer_alias_id
      from collection_case cc
      join accounting_invoice ai on ai.resident_id = cc.resident_id and ai.payer_alias_id = cc.payer_alias_id
     where ai.id in (c_dp_inv, c_lm_aug_inv, c_lm_jun_inv, c_rp_inv) and cc.status <> 'closed'
  loop
    select coalesce(sum(ai.balance),0) into v_open from accounting_invoice ai
     where ai.resident_id = c.resident_id and ai.payer_alias_id = c.payer_alias_id
       and ai.status not in ('paid','void') and not coalesce(ai.is_soft_deleted,false) and ai.voided_at is null;
    update collection_case set balance_due = greatest(v_open,0), last_activity_at = now() where id = c.id;
  end loop;

  -- Post-checks.
  select coalesce(sum(amount),0) into v_after from accounting_payment
   where invoice_id in (c_dp_inv, c_lm_aug_inv, c_lm_jun_inv, c_rp_inv)
     and not coalesce(is_soft_deleted,false) and coalesce(status,'completed') <> 'reversed';
  if v_before - v_after <> 4054.77 then raise exception 'ABORT post-check: reduced by %', v_before - v_after; end if;
  if exists (select 1 from accounting_payment where cascaded_from_payment_id in (v_dp_new, v_rp_new, v_lm_new)) then
    raise exception 'ABORT post-check: a correction cascaded'; end if;
  if (select balance from accounting_invoice where id = c_dp_inv) <> 2700.00
     or (select balance from accounting_invoice where id = c_rp_inv) <> 354.57
     or (select balance from accounting_invoice where id = c_lm_jun_inv) <> 1000.20
     or (select balance from accounting_invoice where id = c_lm_aug_inv) <> 0
     or (select status from accounting_invoice where id = c_lm_aug_inv) <> 'paid'
     or exists (select 1 from accounting_invoice where id in (c_dp_inv, c_rp_inv, c_lm_jun_inv) and status <> 'open') then
    raise exception 'ABORT post-check: invoice balances'; end if;
  if (select bank_transaction_id from accounting_payment where id = c_lm_incr_pay) is null then
    raise exception 'ABORT post-check: bank match lost'; end if;

  if coalesce(current_setting('app.bank_fix_dry_run', true),'') = 'on' then
    raise exception 'DRY RUN (rolled back): reduced %', v_before - v_after; end if;
  raise notice 'Corrected three overstated payments, reduced %', v_before - v_after;
exception when others then
  raise warning 'Bank-amount corrections (D.P., L.M., R.P.) skipped, nothing written: %', sqlerrm;
end $fix$;
