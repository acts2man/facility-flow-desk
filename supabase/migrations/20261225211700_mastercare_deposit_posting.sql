-- MasterCare deposits from the bank feed -> the resident's invoice.
--
-- A MasterCare (Bill.com ACH) deposit memo carries a Bill.com id and "Inv <first initial> <last name>" (bank feed rows
-- carry the whole surname; older CSV imports are often cut). This migration adds:
--   * mc_deposit_memo_parse(text)       pure parser (Bill.com id, invoice no., initial, surname, month).
--   * mc_deposit_plan(bank_transaction) what to do with one deposit: link_existing (a payment is already posted, just
--                                        tie it to the bank line), post_new (post a payment to one open invoice), or
--                                        hold (a person must decide) with the reason. Reads only.
--   * mc_deposit_queue()                 the plan for every open MasterCare deposit (screen: Deposit Matching >
--                                        MasterCare tab).
--   * mc_deposit_apply(id, plan_key, dry_run default true)  carry out one plan the person saw. Re-plans first and
--                                        refuses when the plan changed since it was shown.
--   * mc_deposit_autopost_run(dry_run default true)  posts only HIGH confidence plans, and only while
--                                        app_config 'mc_deposit_autopost' = 'on'. Ships OFF; cron job ships INACTIVE.
--
-- Why "link_existing" comes first: many MasterCare deposits were already posted by hand without a bank link.
-- Posting again would count them twice.
--
-- Money rules kept: one payment row = one invoice; the payment is inserted while the invoice still shows its full
-- balance (so the overpayment cascade moves nothing; re-read and refused if it did); the invoice is recomputed from
-- scratch (total - paid - credits - write-offs); open collection cases re-totalled the same way
-- payment_clears_collections_queue does; posts only into an invoice of the SAME company as the bank account (money
-- that landed in another company's account is held for an intercompany transfer). Nothing bills, schedules or
-- emails. Attribution: "System" for the automatic run, the effective actor otherwise.
--
-- Who: money_rpc_caller_ok('money') (the billing money seats, service role, cron). The plan function and the auto run
-- are not callable by signed-in users.

create or replace function public.mc_deposit_norm(p text)
returns text language sql immutable set search_path = public, pg_temp as $$
  select nullif(regexp_replace(lower(coalesce(p, '')), '[^a-z]', '', 'g'), '')
$$;

create or replace function public.mc_deposit_memo_parse(p_desc text)
returns jsonb language plpgsql immutable set search_path = public, pg_temp as $$
declare
  m text[]; v_bid text; v_mon text; v_month int;
begin
  if p_desc is null or p_desc !~* 'mastercare' then
    return jsonb_build_object('is_mastercare', false);
  end if;
  -- 3 digits then 12 letters/digits with at least one letter (an all-digit run is a trace number).
  v_bid := (regexp_match(p_desc, '\m([0-9]{3}(?=[A-Z0-9]{0,11}[A-Z])[A-Z0-9]{12})\M'))[1];
  m := regexp_match(p_desc, 'Inv\s+(?:([0-9]{2,})\s+)?([A-Z])\.?\s+([A-Za-z''-]{2,})(?:\s*-?\s*([A-Za-z]{3,9}))?');
  if m is not null and m[4] is not null then
    v_mon := lower(left(m[4], 3));
    v_month := array_position(array['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'], v_mon);
    if v_month is not null and lower(m[4]) not in (
         'jan','january','feb','february','mar','march','apr','april','may','jun','june','jul','july',
         'aug','august','sep','sept','september','oct','october','nov','november','dec','december') then
      v_month := null;
    end if;
  end if;
  return jsonb_build_object(
    'is_mastercare', true,
    'billcom_id', v_bid,
    'invoice_no', m[1],
    'initial', upper(m[2]),
    'surname', m[3],
    'surname_norm', public.mc_deposit_norm(m[3]),
    'month', v_month);
end $$;

-- What to do with one deposit. Reads only. SECURITY DEFINER so it sees every row; never granted to signed-in users
-- (they reach it through mc_deposit_queue / mc_deposit_apply, which check the caller first).
create or replace function public.mc_deposit_plan(p_bank_transaction_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  d bank_transaction%rowtype;
  v_memo jsonb; v_bid text; v_ini text; v_sur text; v_month int; v_invno text;
  v_res uuid[]; v_res_names text[]; v_res_id uuid; v_res_name text;
  v_pay_ids uuid[]; v_pay_sum numeric; v_pay_linked int; v_pay_bad int;
  v_inv record; v_ninv int; v_other_llc int; v_open text;
  v_base jsonb; v_exact boolean;
begin
  select * into d from bank_transaction where id = p_bank_transaction_id;
  if not found then
    return jsonb_build_object('action', 'hold', 'reason', 'Deposit not found.');
  end if;
  v_memo := public.mc_deposit_memo_parse(d.description);
  v_base := jsonb_build_object(
    'bank_transaction_id', d.id, 'date', d.transaction_date, 'amount', d.amount, 'llc_id', d.llc_id,
    'source', d.source, 'memo', v_memo);

  if not coalesce((v_memo->>'is_mastercare')::boolean, false) or d.direction <> 'credit' then
    return v_base || jsonb_build_object('action', 'hold', 'reason', 'Not a MasterCare deposit.');
  end if;
  if coalesce(d.has_matched_payments, false) or d.status in ('coded', 'reconciled')
     or exists (select 1 from transaction_allocation a where a.bank_transaction_id = d.id) then
    return v_base || jsonb_build_object('action', 'done', 'reason', 'Already matched or coded.');
  end if;
  if coalesce(d.pending, false) then
    return v_base || jsonb_build_object('action', 'hold', 'reason', 'The bank still shows this deposit as pending.');
  end if;

  v_bid := v_memo->>'billcom_id';
  v_ini := v_memo->>'initial';
  v_sur := v_memo->>'surname_norm';
  v_month := (v_memo->>'month')::int;
  v_invno := v_memo->>'invoice_no';

  -- 1. The same Bill.com id on another bank line = a repeat import or a true duplicate; a person decides.
  if v_bid is not null and exists (
       select 1 from bank_transaction o
        where o.id <> d.id and o.direction = 'credit' and o.description like '%' || v_bid || '%') then
    return v_base || jsonb_build_object('action', 'hold',
      'reason', 'The same Bill.com payment id is on another bank deposit. Check for a duplicate before posting.');
  end if;

  -- 2. A payment already posted with this Bill.com id as its reference.
  if v_bid is not null then
    select array_agg(p.id order by p.id), sum(p.amount),
           count(*) filter (where p.bank_transaction_id is not null),
           count(*) filter (where coalesce(p.cash_not_deposited, false) or coalesce(p.cascade_reduced, false)
                                  or p.cascaded_from_payment_id is not null),
           count(*) filter (where p.llc_id is distinct from d.llc_id)
      into v_pay_ids, v_pay_sum, v_pay_linked, v_pay_bad, v_other_llc
      from accounting_payment p
     where upper(btrim(p.reference_number)) = v_bid and not coalesce(p.is_soft_deleted, false)
       and coalesce(p.status, 'completed') not in ('reversed', 'returned', 'failed', 'chargeback', 'refund');
    if v_pay_ids is not null then
      if v_pay_linked > 0 then
        return v_base || jsonb_build_object('action', 'hold',
          'reason', 'A payment with this Bill.com id is already tied to a different bank deposit.',
          'payment_ids', to_jsonb(v_pay_ids));
      end if;
      if v_other_llc > 0 then
        return v_base || jsonb_build_object('action', 'hold',
          'reason', 'This Bill.com payment was posted in another company. The money landed in the wrong account and needs an intercompany transfer.',
          'payment_ids', to_jsonb(v_pay_ids));
      end if;
      if v_pay_bad = 0 and abs(v_pay_sum - d.amount) < 0.005 then
        select p.resident_id, r.first_name || ' ' || r.last_name into v_res_id, v_res_name
          from accounting_payment p left join resident r on r.id = p.resident_id where p.id = v_pay_ids[1];
        return v_base || jsonb_build_object('action', 'link_existing', 'confidence', 'high',
          'reason', 'Already posted with this Bill.com id; tie it to the bank deposit.',
          'payment_ids', to_jsonb(v_pay_ids), 'resident_id', v_res_id, 'resident_name', v_res_name,
          'plan_key', md5('link|' || d.id || '|' || array_to_string(v_pay_ids, ',')));
      end if;
      return v_base || jsonb_build_object('action', 'hold',
        'reason', 'Payments with this Bill.com id do not add up to the deposit.',
        'payment_ids', to_jsonb(v_pay_ids), 'payments_total', v_pay_sum);
    end if;
  end if;

  -- 3. Find the resident from the memo name.
  if v_ini is null or v_sur is null or length(v_sur) < 3 then
    return v_base || jsonb_build_object('action', 'hold', 'reason', 'The memo has no usable resident name.');
  end if;
  select array_agg(distinct r.id), array_agg(distinct r.first_name || ' ' || r.last_name)
    into v_res, v_res_names
    from resident r
   where upper(left(btrim(r.first_name), 1)) = v_ini
     and public.mc_deposit_norm(r.last_name) like v_sur || '%'
     and coalesce(r.is_soft_deleted, false) = false
     and exists (select 1 from accounting_invoice i join payer_alias pa on pa.id = i.payer_alias_id
                  where i.resident_id = r.id and pa.canonical like 'mastercare%');
  if v_res is null then
    return v_base || jsonb_build_object('action', 'hold',
      'reason', 'No MasterCare resident matches the memo name (it may be spelled differently in the CRM).');
  end if;
  if array_length(v_res, 1) > 1 then
    return v_base || jsonb_build_object('action', 'hold',
      'reason', 'More than one MasterCare resident matches the memo name.', 'candidates', to_jsonb(v_res_names));
  end if;
  v_res_id := v_res[1];
  v_res_name := v_res_names[1];
  -- A surname that only starts the CRM name ("Lee" for "Leeson") is never sure enough to post on its own.
  select public.mc_deposit_norm(r.last_name) = v_sur into v_exact from resident r where r.id = v_res_id;
  v_base := v_base || jsonb_build_object('resident_id', v_res_id, 'resident_name', v_res_name);

  -- 4. Posted by hand already (same resident, same amount, dated 7 days before to 15 days after, not tied to a bank
  --    line)? Payments already tied to a MasterCare bank line are dated within days of it. MasterCare pays the same amount every month, so a wider window grabs next month's payment.
  --    A payment whose reference is another Bill.com id belongs to that other deposit and is never taken.
  select array_agg(p.id order by p.payment_date, p.id) into v_pay_ids
    from accounting_payment p join payer_alias pa on pa.id = p.payer_alias_id
   where p.resident_id = v_res_id and pa.canonical like 'mastercare%'
     and not coalesce(p.is_soft_deleted, false) and p.cascaded_from_payment_id is null
     and not coalesce(p.cascade_reduced, false) and not coalesce(p.cash_not_deposited, false)
     and coalesce(p.status, 'completed') not in ('reversed', 'returned', 'failed', 'chargeback', 'refund')
     and p.bank_transaction_id is null and abs(p.amount - d.amount) < 0.005
     and p.payment_date between d.transaction_date - 7 and d.transaction_date + 15
     and not (upper(btrim(coalesce(p.reference_number, ''))) ~ '^[0-9]{3}[A-Z0-9]{12}$'
              and upper(btrim(p.reference_number)) is distinct from v_bid);
  -- The same payment could also be another open deposit's (same amount, same resident's memo, dates overlap):
  -- a person picks.
  if v_pay_ids is not null and exists (
       select 1 from bank_transaction o, accounting_payment p
        where p.id = any(v_pay_ids) and o.id <> d.id and o.direction = 'credit' and o.description ~* 'mastercare'
          and not coalesce(o.has_matched_payments, false) and o.status not in ('coded', 'reconciled')
          and abs(o.amount - d.amount) < 0.005
          and p.payment_date between o.transaction_date - 7 and o.transaction_date + 15
          and (public.mc_deposit_memo_parse(o.description)->>'surname_norm') = v_sur) then
    return v_base || jsonb_build_object('action', 'hold',
      'reason', 'Another open deposit of the same amount could be this hand-posted payment; tie the right one on the Queue tab.',
      'payment_ids', to_jsonb(v_pay_ids));
  end if;
  if v_pay_ids is not null and exists (select 1 from accounting_payment p where p.id = any(v_pay_ids)
                                         and p.llc_id is distinct from d.llc_id) then
    return v_base || jsonb_build_object('action', 'hold',
      'reason', 'A payment of this amount was posted by hand in another company. The money landed in the wrong account and needs an intercompany transfer.',
      'payment_ids', to_jsonb(v_pay_ids));
  end if;
  if v_pay_ids is not null then
    if array_length(v_pay_ids, 1) = 1 then
      return v_base || jsonb_build_object('action', 'link_existing', 'confidence', 'medium',
        'reason', 'A payment of this amount was already posted by hand for this resident; tie it to the bank deposit.',
        'payment_ids', to_jsonb(v_pay_ids),
        'plan_key', md5('link|' || d.id || '|' || array_to_string(v_pay_ids, ',')));
    end if;
    return v_base || jsonb_build_object('action', 'hold',
      'reason', 'More than one hand-posted payment of this amount; pick the right one on the Queue tab.',
      'payment_ids', to_jsonb(v_pay_ids));
  end if;

  -- 5. The open invoice it pays: same resident, MasterCare, open balance equal to the deposit, same company.
  select count(*) into v_other_llc
    from accounting_invoice i join payer_alias pa on pa.id = i.payer_alias_id
   where i.resident_id = v_res_id and pa.canonical like 'mastercare%' and i.status in ('open', 'overdue')
     and not coalesce(i.is_soft_deleted, false) and i.voided_at is null and abs(i.balance - d.amount) < 0.005
     and i.llc_id is distinct from d.llc_id;

  select count(*) into v_ninv
    from accounting_invoice i join payer_alias pa on pa.id = i.payer_alias_id
   where i.resident_id = v_res_id and pa.canonical like 'mastercare%' and i.status in ('open', 'overdue')
     and not coalesce(i.is_soft_deleted, false) and i.voided_at is null and abs(i.balance - d.amount) < 0.005
     and i.llc_id = d.llc_id;

  if v_ninv = 0 then
    select string_agg(i.number || ' ' || to_char(i.period_start, 'Mon YYYY') || ' $' || i.balance, '; '
                      order by i.period_start)
      into v_open
      from accounting_invoice i join payer_alias pa on pa.id = i.payer_alias_id
     where i.resident_id = v_res_id and pa.canonical like 'mastercare%' and i.status in ('open', 'overdue')
       and not coalesce(i.is_soft_deleted, false) and i.voided_at is null and i.balance > 0;
    return v_base || jsonb_build_object('action', 'hold',
      'reason', case when v_other_llc > 0
                  then 'The matching invoice is in another company. The money landed in the wrong account and needs an intercompany transfer.'
                  else 'No open MasterCare invoice for this resident has exactly this balance.' end,
      'open_invoices', v_open);
  end if;

  -- Pick: invoice number from the memo, then the memo month, then the oldest.
  select i.id, i.number, i.period_start, i.period_end, i.balance, i.total,
         coalesce(v_invno is not null and (i.legacy_qb_invoice_number = v_invno or i.number like '%-' || v_invno), false) as by_no,
         coalesce(v_month is not null and extract(month from i.period_start)::int = v_month, false) as by_month
    into v_inv
    from accounting_invoice i join payer_alias pa on pa.id = i.payer_alias_id
   where i.resident_id = v_res_id and pa.canonical like 'mastercare%' and i.status in ('open', 'overdue')
     and not coalesce(i.is_soft_deleted, false) and i.voided_at is null and abs(i.balance - d.amount) < 0.005
     and i.llc_id = d.llc_id
   order by coalesce(v_invno is not null and (i.legacy_qb_invoice_number = v_invno or i.number like '%-' || v_invno), false) desc,
            coalesce(v_month is not null and extract(month from i.period_start)::int = v_month, false) desc,
            i.period_start, i.id
   limit 1;

  select string_agg(i.number || ' ' || to_char(i.period_start, 'Mon YYYY') || ' $' || i.balance, '; '
                    order by i.period_start)
    into v_open
    from accounting_invoice i join payer_alias pa on pa.id = i.payer_alias_id
   where i.resident_id = v_res_id and pa.canonical like 'mastercare%' and i.status in ('open', 'overdue')
     and not coalesce(i.is_soft_deleted, false) and i.voided_at is null and i.balance > 0;

  return v_base || jsonb_build_object('action', 'post_new',
    'confidence', case when coalesce(v_exact, false) and (v_ninv = 1 or v_inv.by_no) then 'high' else 'medium' end,
    'name_match', case when coalesce(v_exact, false) then 'exact' else 'start of name only' end,
    'open_invoices', v_open,
    'reason', case when v_ninv = 1 then 'One open invoice for this resident has exactly this balance.'
                   when v_inv.by_no then 'The memo names this invoice.'
                   when v_inv.by_month then v_ninv || ' open invoices have this balance; the memo month picks this one.'
                   else v_ninv || ' open invoices have this balance; the oldest is picked.' end,
    'invoice_id', v_inv.id, 'invoice_number', v_inv.number, 'period_start', v_inv.period_start,
    'period_end', v_inv.period_end, 'invoice_balance', v_inv.balance, 'matching_invoices', v_ninv,
    'plan_key', md5('post|' || d.id || '|' || v_inv.id || '|' || v_inv.balance));
end $$;

revoke all on function public.mc_deposit_plan(uuid) from public, anon, authenticated;
revoke all on function public.mc_deposit_memo_parse(text) from public, anon;
revoke all on function public.mc_deposit_norm(text) from public, anon;

-- Every open MasterCare deposit with its plan, newest first.
create or replace function public.mc_deposit_queue(p_since date default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_since date := coalesce(p_since, (now() at time zone 'America/Los_Angeles')::date - 90);
begin
  if not public.money_rpc_caller_ok('money') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(public.mc_deposit_plan(bt.id) order by bt.transaction_date desc, bt.id)
      from bank_transaction bt
     where bt.direction = 'credit' and bt.description ~* 'mastercare' and bt.transaction_date >= v_since
       and not coalesce(bt.has_matched_payments, false) and bt.status not in ('coded', 'reconciled')
       and not exists (select 1 from transaction_allocation a where a.bank_transaction_id = bt.id)
  ), '[]'::jsonb);
end $$;

revoke all on function public.mc_deposit_queue(date) from public, anon;
grant execute on function public.mc_deposit_queue(date) to authenticated;

-- Carry out one plan. p_auto = true only from mc_deposit_autopost_run (attribution "System", high confidence only).
create or replace function public.mc_deposit_apply__impl(p_bank_transaction_id uuid, p_plan_key text,
                                                         p_dry_run boolean, p_auto boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_plan jsonb; d bank_transaction%rowtype; inv accounting_invoice%rowtype;
  v_pid uuid; v_amt numeric; v_bal numeric; v_res jsonb; c record; v_open numeric;
  v_actor uuid; v_actor_email text; v_who text;
begin
  select * into d from bank_transaction where id = p_bank_transaction_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'Deposit not found.'); end if;
  perform pg_advisory_xact_lock(hashtext('mc_deposit_apply'));

  v_plan := public.mc_deposit_plan(p_bank_transaction_id);
  if v_plan->>'action' not in ('link_existing', 'post_new') then
    return jsonb_build_object('ok', false, 'error', coalesce(v_plan->>'reason', 'Nothing to do.'), 'plan', v_plan);
  end if;
  if p_plan_key is distinct from v_plan->>'plan_key' then
    return jsonb_build_object('ok', false, 'error', 'This deposit changed since it was shown. Reload and look again.',
                              'plan', v_plan);
  end if;
  if p_auto and v_plan->>'confidence' <> 'high' then
    return jsonb_build_object('ok', false, 'error', 'Not high confidence; left for a person.', 'plan', v_plan);
  end if;

  if p_auto then
    v_actor := null; v_actor_email := 'system'; v_who := 'System (automatic)';
  else
    v_actor := public.effective_actor_uuid(auth.uid());
    select up.email into v_actor_email from user_profile up where up.id = v_actor;
    v_who := 'CRM user';
  end if;

  if v_plan->>'action' = 'link_existing' then
    v_res := public.reconcile_deposit_to_payments__impl(
      p_bank_transaction_id,
      array(select jsonb_array_elements_text(v_plan->'payment_ids')::uuid), null);
    if not coalesce((v_res->>'ok')::boolean, false) then
      raise exception 'link failed: %', v_res->>'error';
    end if;
    insert into billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by,
                                   performed_by_email, performed_by_id, notes)
    values (v_plan->>'resident_id', 'bank_transaction', d.id::text, 'mc_deposit_linked', v_plan::text, v_who,
            v_actor_email, v_actor, 'MasterCare deposit tied to the payment already posted.');
  else
    select * into inv from accounting_invoice where id = (v_plan->>'invoice_id')::uuid for update;
    if inv.status not in ('open', 'overdue') or abs(inv.balance - d.amount) >= 0.005
       or inv.llc_id is distinct from d.llc_id then
      raise exception 'invoice % no longer matches', inv.number;
    end if;

    insert into accounting_payment
      (llc_id, facility_id, invoice_id, resident_id, customer_id, payer_alias_id, amount, payment_date, method,
       reference_number, status, notes, posted_by_email, created_by_id, payment_kind, bank_transaction_id)
    values (inv.llc_id, inv.facility_id, inv.id, inv.resident_id, inv.customer_id, inv.payer_alias_id, d.amount,
            d.transaction_date, 'ach',
            coalesce(v_plan->'memo'->>'billcom_id', 'BANK-' || left(d.id::text, 8)), 'completed',
            'MasterCare deposit ' || to_char(d.transaction_date, 'MM/DD/YY') || ' (bank feed), memo "Inv '
              || coalesce(v_plan->'memo'->>'initial', '') || ' ' || coalesce(v_plan->'memo'->>'surname', '')
              || '". Posted by ' || case when p_auto then 'System' else 'staff' end || ' from the bank deposit.',
            v_actor_email, v_actor::text, 'care', d.id)
    returning id into v_pid;

    select amount into v_amt from accounting_payment where id = v_pid;   -- re-read: the cascade must move nothing
    if abs(v_amt - d.amount) >= 0.005 then
      raise exception 'the overpayment cascade moved money off invoice %', inv.number;
    end if;

    v_bal := round(inv.total - (coalesce(inv.amount_paid, 0) + v_amt) - coalesce(inv.credits_applied, 0)
                   - coalesce(inv.write_offs_applied, 0), 2);
    update accounting_invoice
       set amount_paid = round(coalesce(amount_paid, 0) + v_amt, 2),
           balance = v_bal,
           status = case when v_bal <= 0 then 'paid' when status = 'overdue' then 'overdue' else 'open' end
     where id = inv.id;

    for c in
      select cc.id from collection_case cc
       where cc.resident_id = inv.resident_id and cc.payer_alias_id = inv.payer_alias_id and cc.status <> 'closed'
    loop
      select coalesce(sum(ai.balance), 0) into v_open from accounting_invoice ai
       where ai.resident_id = inv.resident_id and ai.payer_alias_id = inv.payer_alias_id
         and ai.status not in ('paid', 'void') and coalesce(ai.is_soft_deleted, false) = false and ai.voided_at is null;
      update collection_case set balance_due = greatest(v_open, 0), last_activity_at = now() where id = c.id;
      if v_open <= 0 then
        update collection_case set status = 'closed', closed_at = now(), balance_due = 0,
          notes = coalesce(notes || ' | ', '') || 'Closed automatically on '
                  || to_char(d.transaction_date, 'Mon DD YYYY') || ' - balance paid in full.'
         where id = c.id;
        update collection_payment_plan set status = 'completed', updated_at = now()
         where collection_case_id = c.id and status = 'active';
        update collections_worklist_item set status = 'done', completed_at = now()
         where collection_case_id = c.id and status = 'open';
      end if;
    end loop;

    update bank_transaction set status = 'reconciled', updated_at = now() where id = d.id;

    insert into billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by,
                                   performed_by_email, performed_by_id, notes)
    values (inv.resident_id::text, 'accounting_payment', v_pid::text,
            case when p_auto then 'mc_deposit_autopost' else 'mc_deposit_posted' end, v_plan::text, v_who,
            v_actor_email, v_actor,
            'MasterCare deposit posted to invoice ' || inv.number || ' from the bank deposit.');
  end if;

  if p_dry_run then
    raise exception using errcode = 'P0001', message = 'mc_deposit_dry_run',
      detail = jsonb_build_object('plan', v_plan, 'payment_id', v_pid)::text;
  end if;
  return jsonb_build_object('ok', true, 'action', v_plan->>'action', 'payment_id', v_pid, 'plan', v_plan);
end $$;

revoke all on function public.mc_deposit_apply__impl(uuid, text, boolean, boolean) from public, anon, authenticated;

-- Screen entry point. A dry run does every write, then rolls them back and returns what would have happened.
create or replace function public.mc_deposit_apply(p_bank_transaction_id uuid, p_plan_key text,
                                                   p_dry_run boolean default true)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_detail text;
begin
  if not public.money_rpc_caller_ok('money') then
    raise exception 'not authorized to post deposits' using errcode = '42501';
  end if;
  begin
    return public.mc_deposit_apply__impl(p_bank_transaction_id, p_plan_key, p_dry_run, false);
  exception when sqlstate 'P0001' then
    get stacked diagnostics v_detail = pg_exception_detail;
    if sqlerrm = 'mc_deposit_dry_run' then
      return jsonb_build_object('ok', true, 'dry_run', true) || v_detail::jsonb;
    end if;
    return jsonb_build_object('ok', false, 'error', sqlerrm);
  end;
end $$;

revoke all on function public.mc_deposit_apply(uuid, text, boolean) from public, anon;
grant execute on function public.mc_deposit_apply(uuid, text, boolean) to authenticated;

-- Automatic posting. Does nothing unless app_config 'mc_deposit_autopost' = 'on' (only executives can write
-- app_config). HIGH confidence only, and only rows from the live bank feed (source 'plaid'): older CSV imports carry
-- months of hand posting that only a person can sort out. Each deposit runs in its own sub-transaction so one failure
-- never stops the rest.
create or replace function public.mc_deposit_autopost_run(p_dry_run boolean default true)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  bt record; v_plan jsonb; v_res jsonb; v_detail text;
  v_done int := 0; v_would int := 0; v_skipped int := 0; v_failed int := 0; v_sum numeric := 0;
  v_rows jsonb := '[]'::jsonb;
begin
  if auth.uid() is not null then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if not p_dry_run and coalesce((select value from app_config where key = 'mc_deposit_autopost'), 'off') <> 'on' then
    return jsonb_build_object('ok', true, 'skipped', 'switch is off');
  end if;
  for bt in
    select b.id from bank_transaction b
     where b.direction = 'credit' and b.description ~* 'mastercare' and b.source = 'plaid'
       and not coalesce(b.has_matched_payments, false) and b.status not in ('coded', 'reconciled')
     order by b.transaction_date, b.id
  loop
    v_plan := public.mc_deposit_plan(bt.id);
    if v_plan->>'action' not in ('link_existing', 'post_new') or v_plan->>'confidence' <> 'high' then
      v_skipped := v_skipped + 1; continue;
    end if;
    begin
      v_res := public.mc_deposit_apply__impl(bt.id, v_plan->>'plan_key', p_dry_run, true);
      if coalesce((v_res->>'ok')::boolean, false) then
        v_done := v_done + 1; v_sum := v_sum + (v_plan->>'amount')::numeric;
        v_rows := v_rows || jsonb_build_array(v_plan);
      else
        v_skipped := v_skipped + 1;
      end if;
    exception when others then
      get stacked diagnostics v_detail = pg_exception_detail;
      if sqlerrm = 'mc_deposit_dry_run' then
        v_would := v_would + 1; v_sum := v_sum + (v_plan->>'amount')::numeric;
        v_rows := v_rows || jsonb_build_array(v_plan);
      else
        v_failed := v_failed + 1;
        raise warning 'mc_deposit_autopost: deposit % skipped: %', bt.id, sqlerrm;
      end if;
    end;
  end loop;
  return jsonb_build_object('ok', true, 'dry_run', p_dry_run, 'done', v_done, 'would_do', v_would,
                            'left_for_a_person', v_skipped, 'failed', v_failed, 'total', v_sum, 'rows', v_rows);
end $$;

revoke all on function public.mc_deposit_autopost_run(boolean) from public, anon, authenticated;

-- Daily at 14:47 UTC, half an hour after the bank feed sync (14:17 UTC). Registered INACTIVE; the app_config switch is a second lock.
do $$
declare v_jobid bigint;
begin
  if not exists (select 1 from cron.job where jobname = 'mc-deposit-autopost-daily') then
    v_jobid := cron.schedule('mc-deposit-autopost-daily', '47 14 * * *', 'select public.mc_deposit_autopost_run(false);');
    perform cron.alter_job(v_jobid, active := false);
  end if;
end $$;
