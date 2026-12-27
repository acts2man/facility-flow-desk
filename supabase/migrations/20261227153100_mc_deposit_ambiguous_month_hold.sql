-- MasterCare deposits: when several open invoices have exactly the deposit's balance and the memo names neither the
-- invoice number nor the month (bank memos are often cut off before the month), or more than one shares the memo's
-- month / number (two years), the plan is now "hold" (a person picks) and lists the invoices it could be, instead of picking the oldest. Seen 2026-12-27: Dec 24 October payments
-- were suggested for March / April invoices imported from QuickBooks.
--
-- Changes a suggestion only: mc_deposit_plan() reads, posts nothing. A hold can never be applied or auto-posted
-- (mc_deposit_apply refuses any action but link_existing / post_new). Every other branch is byte-identical to
-- 20261225211700. Grants unchanged (re-stated below).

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

  -- Several invoices fit and neither the memo's invoice number nor its month says which one (bank memos are often
  -- cut off before the month), or two of them share the memo's month / number (different years): a person picks. Picking the oldest sent October payments to old open invoices.
  if v_ninv > 1 and ((not v_inv.by_no and not v_inv.by_month) or (
       select count(*) > 1
         from accounting_invoice i join payer_alias pa on pa.id = i.payer_alias_id
        where i.resident_id = v_res_id and pa.canonical like 'mastercare%' and i.status in ('open', 'overdue')
          and not coalesce(i.is_soft_deleted, false) and i.voided_at is null and abs(i.balance - d.amount) < 0.005
          and i.llc_id = d.llc_id
          and coalesce(v_invno is not null and (i.legacy_qb_invoice_number = v_invno or i.number like '%-' || v_invno), false) = v_inv.by_no
          and coalesce(v_month is not null and extract(month from i.period_start)::int = v_month, false) = v_inv.by_month)) then
    return v_base || jsonb_build_object('action', 'hold',
      'reason', v_ninv || ' open invoices have exactly this balance and the memo does not say which month. Pick the right one.',
      'matching_invoices', v_ninv,
      'open_invoices', (select string_agg(i.number || ' ' || to_char(i.period_start, 'Mon YYYY') || ' $' || i.balance, '; '
                                          order by i.period_start)
                          from accounting_invoice i join payer_alias pa on pa.id = i.payer_alias_id
                         where i.resident_id = v_res_id and pa.canonical like 'mastercare%' and i.status in ('open', 'overdue')
                           and not coalesce(i.is_soft_deleted, false) and i.voided_at is null
                           and abs(i.balance - d.amount) < 0.005 and i.llc_id = d.llc_id),
      'candidate_invoices', (select jsonb_agg(jsonb_build_object('invoice_id', i.id, 'invoice_number', i.number,
                                                                 'period_start', i.period_start, 'balance', i.balance)
                                              order by i.period_start, i.id)
                               from accounting_invoice i join payer_alias pa on pa.id = i.payer_alias_id
                              where i.resident_id = v_res_id and pa.canonical like 'mastercare%' and i.status in ('open', 'overdue')
                                and not coalesce(i.is_soft_deleted, false) and i.voided_at is null
                                and abs(i.balance - d.amount) < 0.005 and i.llc_id = d.llc_id));
  end if;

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
                   else v_ninv || ' open invoices have this balance; the memo month picks this one.' end,
    'invoice_id', v_inv.id, 'invoice_number', v_inv.number, 'period_start', v_inv.period_start,
    'period_end', v_inv.period_end, 'invoice_balance', v_inv.balance, 'matching_invoices', v_ninv,
    'plan_key', md5('post|' || d.id || '|' || v_inv.id || '|' || v_inv.balance));
end $$;

revoke all on function public.mc_deposit_plan(uuid) from public, anon, authenticated;
