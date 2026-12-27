-- Returned deposit items: one action, started from the bank's "DEPOSITED ITEM RETURNED"
-- debit line, that records the whole return at once.
--
-- Before this, the payment side already existed (record_returned_payment, TKT-01068:
-- void the payment, reopen the same invoice, optional $35 fee, queue the invoice to
-- resend). The bank side did not: the returned-item debit had no category and no
-- link to the deposit it reverses, so those lines sat in the coding queue (14 lines
-- Jan-Dec 2026, $47,516.29, measured 2026-12-26).
--
-- What this adds:
--   * expense_category 985 "Returned Deposit Items" (non_expense: it is neither income
--     nor expense, so a return never moves the P&L by itself).
--   * public.bank_returned_item: one row per returned bank line, linking it to the
--     deposit it reverses and the payments that bounced, with the coding each line had
--     before (so the action can be traced and undone by hand). RLS on, read for
--     billing/finance seats, no client write.
--   * public.bank_returned_item_candidates(return_txn): the deposits on the same bank
--     account that this return could reverse, with the payments posted from each.
--   * public.bank_record_returned_item(...): dry run by default. For each payment the
--     user ticks it calls the existing record_returned_payment (so a return is recorded
--     exactly the way the Payments screen records it), codes the return line to 985,
--     and, when the deposit has no payments and is the same amount, recodes the deposit
--     to 985 too so the pair cancels. One run per return line.
--
-- Money rules kept: one payment row = one invoice; the invoice reopens for the unpaid
-- amount (the same invoice, never a second one); the resend is the deliberate queue
-- record_returned_payment already does; nothing here sends email.

-- 1. Category ------------------------------------------------------------------
insert into public.expense_category (code, name, notes, active, account_type, reserve_class)
select '985', 'Returned Deposit Items',
       'Bank returned a deposited item (NSF, stopped payment, account closed). Code the bank''s returned-item debit here; '
       || 'when the deposit was not posted to an invoice, code the deposit here too so the two cancel. Neither income nor expense.',
       true, 'non_expense', 'exclude'
 where not exists (select 1 from public.expense_category where code = '985');

-- 2. Link table ----------------------------------------------------------------
create table if not exists public.bank_returned_item (
  id uuid primary key default gen_random_uuid(),
  return_txn_id uuid not null references public.bank_transaction(id),
  deposit_txn_id uuid not null references public.bank_transaction(id),
  return_date date not null,
  reason_code text not null check (reason_code in ('nsf', 'stopped_payment', 'account_closed', 'chargeback', 'other')),
  note text check (note is null or char_length(note) <= 500),
  returned_payment_ids uuid[] not null default '{}',
  already_returned_payment_ids uuid[] not null default '{}',
  returned_amount numeric(12,2) not null default 0,
  deposit_recoded boolean not null default false,
  return_prior_allocations jsonb not null default '[]'::jsonb,
  deposit_prior_allocations jsonb not null default '[]'::jsonb,
  deposit_prior_status text,
  created_by uuid,
  created_at timestamptz not null default now(),
  constraint bank_returned_item_return_once unique (return_txn_id),
  constraint bank_returned_item_not_self check (return_txn_id <> deposit_txn_id)
);

alter table public.bank_returned_item enable row level security;
revoke all on table public.bank_returned_item from public, anon;
revoke all on table public.bank_returned_item from authenticated;
grant select on table public.bank_returned_item to authenticated;
grant all on table public.bank_returned_item to service_role;

drop policy if exists bank_returned_item_select_money on public.bank_returned_item;
create policy bank_returned_item_select_money on public.bank_returned_item
  for select to authenticated using ((select public.can_use_billing_money_tables()));

comment on table public.bank_returned_item is
  'One row per returned bank line (DEPOSITED ITEM RETURNED): the deposit it reverses, the payments recorded as returned, '
  'and the coding each line had before. Written only by bank_record_returned_item().';

-- 3. Root payments posted from a deposit (internal) ------------------------------
create or replace function public.bank_deposit_root_payments(p_deposit uuid)
returns table (payment_id uuid)
language sql stable security definer set search_path = public, pg_temp as $fn$
  select distinct coalesce(p.cascaded_from_payment_id, p.id)
    from public.accounting_payment p
   where coalesce(p.payment_kind, 'care') = 'care'
     and (p.bank_transaction_id = p_deposit
          or p.id in (select m.payment_id from public.bank_payment_match m where m.bank_transaction_id = p_deposit));
$fn$;
revoke all on function public.bank_deposit_root_payments(uuid) from public, anon, authenticated;
grant execute on function public.bank_deposit_root_payments(uuid) to service_role;

-- 4. Candidates ----------------------------------------------------------------
create or replace function public.bank_returned_item_candidates(p_return_txn uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare
  t public.bank_transaction%rowtype;
  v_amt numeric;
  v_rows jsonb;
  v_done public.bank_returned_item%rowtype;
begin
  if not public.money_rpc_caller_ok('money') then
    raise exception 'Only billing and finance seats can record a returned deposit.' using errcode = '42501';
  end if;
  select * into t from public.bank_transaction where id = p_return_txn;
  if not found then
    raise exception 'Bank line not found.' using errcode = '22023';
  end if;
  v_amt := abs(t.amount);
  select * into v_done from public.bank_returned_item where return_txn_id = p_return_txn;

  select coalesce(jsonb_agg(c order by (c->>'exact')::boolean desc, c->>'transaction_date' desc), '[]'::jsonb)
    into v_rows
    from (
      select jsonb_build_object(
               'deposit_txn_id', d.id,
               'transaction_date', d.transaction_date,
               'amount', abs(d.amount),
               'description', d.description,
               'status', d.status,
               'exact', abs(abs(d.amount) - v_amt) < 0.005,
               'days_before', t.transaction_date - d.transaction_date,
               'coding', coalesce((
                  select jsonb_agg(jsonb_build_object('category', ec.code || ' ' || ec.name,
                                                      'facility_id', a.facility_id, 'amount', a.amount))
                    from public.transaction_allocation a
                    left join public.expense_category ec on ec.id = a.expense_category_id
                   where a.bank_transaction_id = d.id), '[]'::jsonb),
               'payments', coalesce((
                  select jsonb_agg(jsonb_build_object(
                           'payment_id', p.id,
                           'resident_id', p.resident_id,
                           'resident_name', nullif(btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), ''),
                           'invoice_id', p.invoice_id,
                           'invoice_number', i.number,
                           'payment_date', p.payment_date,
                           'method', p.method,
                           'reference_number', p.reference_number,
                           'amount', public.payment_cascade_total(p.id),
                           'voided', coalesce(p.is_soft_deleted, false),
                           'already_returned', exists (select 1 from public.returned_payment_event e where e.payment_id = p.id))
                           order by p.payment_date, p.created_at)
                    from public.bank_deposit_root_payments(d.id) rp
                    join public.accounting_payment p on p.id = rp.payment_id
                    left join public.resident r on r.id = p.resident_id
                    left join public.accounting_invoice i on i.id = p.invoice_id), '[]'::jsonb)
             ) c
        from public.bank_transaction d
       where d.bank_account_id = t.bank_account_id
         and d.id <> t.id
         and (d.direction = 'credit' or (d.direction is distinct from 'debit' and d.amount > 0))
         and d.transaction_date <= t.transaction_date
         and d.transaction_date >= t.transaction_date - 60
         and abs(d.amount) >= v_amt - 0.005
         and not exists (select 1 from public.bank_returned_item x where x.deposit_txn_id = d.id)
       order by (abs(abs(d.amount) - v_amt) < 0.005) desc, d.transaction_date desc
       limit 25
    ) s(c);

  return jsonb_build_object(
    'return_txn_id', t.id,
    'llc_id', t.llc_id,
    'transaction_date', t.transaction_date,
    'amount', v_amt,
    'description', t.description,
    'status', t.status,
    'is_debit', (t.direction = 'debit' or (t.direction is distinct from 'credit' and t.amount < 0)),
    'already_recorded', v_done.id is not null,
    'recorded', case when v_done.id is null then null else to_jsonb(v_done) end,
    'candidates', v_rows);
end
$fn$;
revoke all on function public.bank_returned_item_candidates(uuid) from public, anon;
grant execute on function public.bank_returned_item_candidates(uuid) to authenticated, service_role;

-- 5. Record ----------------------------------------------------------------------
create or replace function public.bank_record_returned_item(
  p_return_txn uuid,
  p_deposit_txn uuid,
  p_payment_ids uuid[],
  p_return_date date,
  p_reason_code text,
  p_note text default null,
  p_charge_fee boolean default true,
  p_queue_resend boolean default true,
  p_recode_deposit boolean default true,
  p_facility_id uuid default null,
  p_dry_run boolean default true)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  t public.bank_transaction%rowtype;
  d public.bank_transaction%rowtype;
  v_cat uuid;
  v_amt numeric;
  v_dep_amt numeric;
  v_roots uuid[];
  v_pick uuid[] := '{}';
  v_new uuid[] := '{}';
  v_old uuid[] := '{}';
  v_pid uuid;
  v_root uuid;
  v_res jsonb;
  v_results jsonb := '[]'::jsonb;
  v_returned_total numeric := 0;
  v_warn text[] := '{}';
  v_fac uuid;
  v_company_level boolean;
  v_dep_unmatched boolean;
  v_recode boolean := false;
  v_dep_fac uuid;
  v_ret_prior jsonb;
  v_dep_prior jsonb;
  v_code jsonb;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_label text;
  v_live_roots uuid[];
  v_fee_left boolean := coalesce(p_charge_fee, false);
begin
  if not public.money_rpc_caller_ok('money') then
    raise exception 'Only billing and finance seats can record a returned deposit.' using errcode = '42501';
  end if;

  -- The dry run is the real run inside a subtransaction that is always undone, so the preview shows exactly what
  -- saving would do (several payments on one invoice, the coding checks) and fails where saving would fail.
  if p_dry_run then
    begin
      v_res := public.bank_record_returned_item(p_return_txn, p_deposit_txn, p_payment_ids, p_return_date, p_reason_code,
                                                p_note, p_charge_fee, p_queue_resend, p_recode_deposit, p_facility_id, false);
      raise exception 'dry run, undone' using errcode = 'P0R01';
    exception when sqlstate 'P0R01' then
      return v_res || jsonb_build_object('dry_run', true);
    end;
  end if;

  if p_return_date is null or p_return_date > v_today then
    raise exception 'Enter the date the bank returned the item (today or earlier).' using errcode = '22023';
  end if;
  if coalesce(p_reason_code, '') not in ('nsf', 'stopped_payment', 'account_closed', 'chargeback', 'other') then
    raise exception 'Choose why the item was returned.' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'The note can be at most 500 characters.' using errcode = '22023';
  end if;

  select id into v_cat from public.expense_category where code = '985' and active;
  if v_cat is null then
    raise exception 'Category 985 Returned Deposit Items is missing.' using errcode = '22023';
  end if;

  select * into t from public.bank_transaction where id = p_return_txn for update;
  if not found then
    raise exception 'Bank line not found.' using errcode = '22023';
  end if;
  if not (t.direction = 'debit' or (t.direction is distinct from 'credit' and t.amount < 0)) then
    raise exception 'Choose the bank''s returned-item line (money out), not the deposit.' using errcode = '22023';
  end if;
  if t.status = 'reconciled' then
    raise exception 'This bank line is reconciled and cannot be recoded.' using errcode = '22023';
  end if;
  if exists (select 1 from public.bank_returned_item where return_txn_id = p_return_txn) then
    raise exception 'This returned item is already recorded.' using errcode = '23505';
  end if;
  if exists (select 1 from public.accounting_payment where bank_transaction_id = p_return_txn)
     or exists (select 1 from public.bank_payment_match where bank_transaction_id = p_return_txn) then
    raise exception 'This bank line is matched to payments and cannot be recorded as a returned item.' using errcode = '22023';
  end if;
  v_amt := abs(t.amount);

  select * into d from public.bank_transaction where id = p_deposit_txn for update;
  if not found then
    raise exception 'Deposit not found.' using errcode = '22023';
  end if;
  if d.id = t.id or d.bank_account_id is distinct from t.bank_account_id then
    raise exception 'The deposit must be on the same bank account as the returned item.' using errcode = '22023';
  end if;
  if not (d.direction = 'credit' or (d.direction is distinct from 'debit' and d.amount > 0)) then
    raise exception 'The deposit you chose is not money in.' using errcode = '22023';
  end if;
  if d.transaction_date > t.transaction_date then
    raise exception 'The deposit must be dated on or before the returned item.' using errcode = '22023';
  end if;
  if exists (select 1 from public.bank_returned_item where deposit_txn_id = p_deposit_txn) then
    raise exception 'This deposit already has a returned item recorded against it.' using errcode = '23505';
  end if;
  v_dep_amt := abs(d.amount);
  if v_dep_amt + 0.005 < v_amt then
    raise exception 'The deposit ($%) is smaller than the returned item ($%).',
      to_char(v_dep_amt, 'FM999999990.00'), to_char(v_amt, 'FM999999990.00') using errcode = '22023';
  end if;

  -- The payments the user ticked must be payments posted from this deposit.
  select coalesce(array_agg(payment_id), '{}') into v_roots from public.bank_deposit_root_payments(d.id);
  foreach v_pid in array coalesce(p_payment_ids, '{}') loop
    select coalesce(cascaded_from_payment_id, id) into v_root from public.accounting_payment where id = v_pid;
    if v_root is null or not (v_root = any(v_roots)) then
      raise exception 'A payment you ticked was not posted from this deposit.' using errcode = '22023';
    end if;
    if not (v_root = any(v_pick)) then
      v_pick := v_pick || v_root;
    end if;
  end loop;
  -- Roots that still count: not voided, or voided because they were recorded as returned.
  select coalesce(array_agg(x), '{}') into v_live_roots
    from unnest(v_roots) x
   where not exists (select 1 from public.accounting_payment p where p.id = x and coalesce(p.is_soft_deleted, false))
      or exists (select 1 from public.returned_payment_event e where e.payment_id = x);
  -- A payment from this deposit already recorded as returned (on the Payments screen) means this check's fee
  -- decision was already made there; never add a second fee for the same returned item.
  if v_fee_left and exists (select 1 from public.returned_payment_event e where e.payment_id = any(v_roots)) then
    v_fee_left := false;
    v_warn := array_append(v_warn, 'A payment from this deposit was already recorded as returned, so no second returned-check fee was added.');
  end if;
  if cardinality(v_live_roots) > 0 and cardinality(v_pick) = 0 then
    raise exception 'This deposit was posted to payments. Tick the payment(s) that bounced.' using errcode = '22023';
  end if;

  -- 5a. Payments: reuse record_returned_payment for each one not yet returned.
  foreach v_root in array v_pick loop
    if exists (select 1 from public.returned_payment_event e where e.payment_id = v_root) then
      v_old := v_old || v_root;
      v_returned_total := v_returned_total
        + coalesce((select e.reversed_amount from public.returned_payment_event e where e.payment_id = v_root), 0);
      continue;
    end if;
    if exists (select 1 from public.accounting_payment where id = v_root and coalesce(is_soft_deleted, false)) then
      raise exception 'A payment you ticked is already voided. Untick it, or record the return on the Payments screen.'
        using errcode = '22023';
    end if;
    -- One returned bank line is one returned item: the fee is charged once, on the first payment recorded here
    -- (a check split over several invoices is several payment rows, CLAUDE.md section 3 rule 9).
    v_res := public.record_returned_payment(v_root, p_return_date, p_reason_code, v_note,
                                            v_fee_left, p_queue_resend, false);
    v_fee_left := false;
    v_new := v_new || v_root;
    v_returned_total := v_returned_total + coalesce((v_res->>'amount')::numeric, 0);
    v_results := v_results || jsonb_build_array(v_res);
  end loop;

  if v_returned_total > v_amt + 0.005 then
    raise exception 'The payments ticked total $% but the bank returned only $%. Untick the payments that did not bounce.',
      to_char(v_returned_total, 'FM999999990.00'), to_char(v_amt, 'FM999999990.00') using errcode = '22023';
  end if;
  if cardinality(v_pick) > 0 and abs(v_returned_total - v_amt) >= 0.005 then
    v_warn := array_append(v_warn, format('The payments ticked total $%s but the bank returned $%s. Check that the right payments are ticked.',
                               to_char(v_returned_total, 'FM999999990.00'), to_char(v_amt, 'FM999999990.00')));
  end if;

  -- 5b. Home for the coding. A company that codes at company level needs none.
  v_company_level := coalesce(public.is_company_level_coding(t.llc_id), false);
  select a.facility_id into v_dep_fac
    from public.transaction_allocation a
   where a.bank_transaction_id = d.id and a.facility_id is not null
   order by a.amount desc, a.id limit 1;
  v_fac := coalesce(p_facility_id, v_dep_fac,
                    (select i.facility_id from public.accounting_payment p
                       join public.accounting_invoice i on i.id = p.invoice_id
                      where p.id = any(v_pick) and i.facility_id is not null
                      order by public.payment_cascade_total(p.id) desc, p.id limit 1),
                    d.facility_id, t.facility_id);
  if v_fac is not null and not exists (select 1 from public.facility f where f.id = v_fac and f.llc_id = t.llc_id) then
    if p_facility_id is not null then
      raise exception 'The home you chose belongs to a different company than this bank account.' using errcode = '22023';
    end if;
    v_fac := null;
  end if;
  if v_fac is null and not v_company_level then
    raise exception 'Choose the home this returned item belongs to.' using errcode = '22023';
  end if;

  -- 5c. Deposit: recode it only when it carries no payments and matches the return.
  v_dep_unmatched := cardinality(v_roots) = 0
    and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = d.id)
    and not coalesce(d.has_matched_payments, false)
    and not exists (select 1 from public.bank_payment_match m where m.bank_transaction_id = d.id)
    and not exists (select 1 from public.pni_transaction pt where pt.bank_transaction_id = d.id
                     and pt.voided_at is null and pt.deleted_at is null);
  if v_dep_unmatched then
    if d.status = 'reconciled' then
      v_warn := array_append(v_warn, 'The deposit is reconciled, so its coding was left alone. Ask the accountant to move it to 985.');
    elsif abs(v_dep_amt - v_amt) >= 0.005 then
      v_warn := array_append(v_warn, format('The deposit ($%s) is larger than the returned item ($%s), so its coding was left alone. '
                                 'Split it by hand: $%s to 985.',
                                 to_char(v_dep_amt, 'FM999999990.00'), to_char(v_amt, 'FM999999990.00'),
                                 to_char(v_amt, 'FM999999990.00')));
    elsif not p_recode_deposit then
      v_warn := array_append(v_warn, 'The deposit was not posted to any invoice and you chose to keep its coding. '
                          'If it was counted as income, that income stays on the P&L.');
    else
      -- A deposit always needs a home (code_transaction allows a blank home only for money out).
      if coalesce(v_fac, v_dep_fac) is null then
        v_warn := array_append(v_warn, 'The deposit has no home to code to, so its coding was left alone. Ask the accountant to move it to 985.');
      else
        v_recode := true;
      end if;
    end if;
  elsif cardinality(v_roots) = 0 then
    v_warn := array_append(v_warn, 'The deposit is linked to other records (matched or PNI), so its coding was left alone.');
  elsif cardinality(v_live_roots) = 0 then
    v_warn := array_append(v_warn, 'The deposit''s payments were already voided by hand, so nothing was reversed and the deposit''s coding was left alone. '
                                   'Check that each invoice was reopened.');
  end if;

  select coalesce(jsonb_agg(to_jsonb(a) - 'legacy_base44_id'), '[]'::jsonb) into v_ret_prior
    from public.transaction_allocation a where a.bank_transaction_id = t.id;
  select coalesce(jsonb_agg(to_jsonb(a) - 'legacy_base44_id'), '[]'::jsonb) into v_dep_prior
    from public.transaction_allocation a where a.bank_transaction_id = d.id;

  v_label := case p_reason_code
               when 'nsf' then 'NSF' when 'stopped_payment' then 'stopped payment'
               when 'account_closed' then 'account closed' when 'chargeback' then 'chargeback'
               else 'returned' end;

  if not p_dry_run then
    delete from public.transaction_allocation where bank_transaction_id = t.id;
    insert into public.transaction_allocation (bank_transaction_id, facility_id, expense_category_id, amount, notes)
    values (t.id, v_fac, v_cat, v_amt,
            format('Returned deposit item (%s) of the %s deposit', v_label, to_char(d.transaction_date, 'MM/DD/YYYY')));
    v_code := public.code_transaction(t.id, null, null, null, false);
    if (v_code->>'success') is distinct from 'true' then
      raise exception 'Could not code the returned item: %', coalesce(v_code->>'error', v_code::text) using errcode = '22023';
    end if;

    if v_recode then
      delete from public.transaction_allocation where bank_transaction_id = d.id;
      insert into public.transaction_allocation (bank_transaction_id, facility_id, expense_category_id, amount, notes)
      values (d.id, coalesce(v_fac, v_dep_fac), v_cat, v_dep_amt,
              format('Deposit returned unpaid by the bank on %s (%s)', to_char(t.transaction_date, 'MM/DD/YYYY'), v_label));
      v_code := public.code_transaction(d.id, null, null, null, false);
      if (v_code->>'success') is distinct from 'true' then
        raise exception 'Could not recode the deposit: %', coalesce(v_code->>'error', v_code::text) using errcode = '22023';
      end if;
    end if;

    insert into public.bank_returned_item (return_txn_id, deposit_txn_id, return_date, reason_code, note,
                                           returned_payment_ids, already_returned_payment_ids, returned_amount,
                                           deposit_recoded, return_prior_allocations, deposit_prior_allocations,
                                           deposit_prior_status, created_by)
    values (t.id, d.id, p_return_date, p_reason_code, v_note, v_new, v_old, v_amt, v_recode,
            v_ret_prior, v_dep_prior, case when v_recode then d.status end, public.effective_actor_uuid(auth.uid()));

    insert into public.billing_audit_log (entity_type, entity_id, action, notes, performed_by, performed_by_id, performed_at)
    values ('BankTransaction', t.id::text, 'bank_returned_item',
            format('Returned deposit item $%s (%s) of the %s deposit: %s payment(s) recorded as returned, %s already returned; '
                   'returned line coded 985%s.',
                   to_char(v_amt, 'FM999999990.00'), v_label, to_char(d.transaction_date, 'MM/DD/YYYY'),
                   cardinality(v_new), cardinality(v_old),
                   case when v_recode then ', deposit recoded 985' else '' end),
            coalesce((select email from public.user_profile where id = auth.uid()), 'system'),
            public.effective_actor_uuid(auth.uid()), now());
  end if;

  return jsonb_build_object(
    'dry_run', p_dry_run,
    'return_txn_id', t.id,
    'deposit_txn_id', d.id,
    'amount', v_amt,
    'deposit_amount', v_dep_amt,
    'facility_id', v_fac,
    'company_level', v_company_level,
    'payments_returned', to_jsonb(v_new),
    'payments_already_returned', to_jsonb(v_old),
    'payment_results', v_results,
    'returned_total', v_returned_total,
    'deposit_recoded', v_recode,
    'warnings', to_jsonb(v_warn));
end
$fn$;
revoke all on function public.bank_record_returned_item(uuid, uuid, uuid[], date, text, text, boolean, boolean, boolean, uuid, boolean)
  from public, anon;
grant execute on function public.bank_record_returned_item(uuid, uuid, uuid[], date, text, text, boolean, boolean, boolean, uuid, boolean)
  to authenticated, service_role;

comment on function public.bank_record_returned_item(uuid, uuid, uuid[], date, text, text, boolean, boolean, boolean, uuid, boolean) is
  'Records a bank returned-item line: record_returned_payment for each ticked payment of the deposit, codes the return line '
  'to 985, and recodes an unposted equal deposit to 985 so the pair cancels. Dry run by default; once per return line.';
