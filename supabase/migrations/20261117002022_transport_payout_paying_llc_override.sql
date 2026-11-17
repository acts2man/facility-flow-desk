-- Transportation payouts honor the paying-company override (staff.payout_llc_override),
-- the same way payroll does.
--
-- A ride's llc_id stays the COST company (the resident's home company). The
-- PAYING company is coalesce(staff.payout_llc_override via vendor.staff_id,
-- ride.llc_id), computed by public.transport_ride_paying_llc(). Example: Timoci
-- Nakalevu (override LLC-0004) is paid from LLC-0004 for every ride, while each
-- ride's cost line still lands on a home of the resident's own company.
--
--   record_transport_payout(p_llc_id ...)   p_llc_id now means the PAYING company:
--       rides are checked with transport_ride_paying_llc() = p_llc_id; the home
--       lookup and allocation lines use each ride's OWN llc_id; the bank account
--       must belong to p_llc_id; check_register.llc_id and
--       contractor_payment.llc_id = p_llc_id (so the 1099 is issued by the payer).
--   transport_payout_allocations(ids, p_llc_id)   lines from each ride's own llc_id;
--       NULL if any ride is not paid from p_llc_id (never loosened).
--   tg_contractor_payment_transport_guard   restore compares the PAYING company.
--   transport_ride_paid_state   UNCHANGED on purpose: its snapshot key llc_id is
--       the cost company, and adding a key would make every existing snapshot
--       differ and block restoring old payouts.
--
--   transport_driver_pay_info(vendor_ids)   NEW. The Transportation Payouts page learns each
--       driver's staff link and paying-company override here. The vendor table is
--       finance-only (has_finance_access()), but payouts are open to app manager /
--       executive director / office manager (can_run_payout()), so a direct read left
--       payout users without finance access seeing the old grouping. This is a
--       SECURITY DEFINER lookup gated like transport_payee_names(): payout tier OR
--       finance access, 42501 for anyone else, no anon grant.
--
-- Drivers with no linked staff or no override: paying company = ride company,
-- exactly today's behavior. No ride, payment or check row is rewritten.
-- Function bodies below are the live ones (verified identical to 20261021035125)
-- with only the marked lines changed.

create or replace function public.transport_ride_paying_llc(p_vendor_id uuid, p_ride_llc text)
returns text
language sql stable security definer
set search_path to 'public'
as $$
  select coalesce(
    (select nullif(btrim(st.payout_llc_override), '')
       from public.vendor v
       join public.staff st on st.id = v.staff_id
      where v.id = p_vendor_id),
    p_ride_llc);
$$;

comment on function public.transport_ride_paying_llc(uuid, text) is
  'The company that pays a transportation ride: coalesce(staff.payout_llc_override via vendor.staff_id, the ride''s own llc_id). Same rule payout_paying_llc() applies to payroll. The ride''s llc_id stays the cost company.';

revoke all on function public.transport_ride_paying_llc(uuid, text) from public, anon;
grant execute on function public.transport_ride_paying_llc(uuid, text) to authenticated, service_role;

-- The page's lookup: for each requested vendor that is linked to a staff member,
-- the staff id and that person's paying-company override (NULL = none; a blank
-- value counts as none, the same as transport_ride_paying_llc()). Read-only; it
-- returns nothing for vendors with no staff link and no other column of vendor
-- or staff.
create or replace function public.transport_driver_pay_info(p_vendor_ids uuid[])
returns table (vendor_id uuid, staff_id uuid, payout_llc_override text)
language plpgsql stable security definer
set search_path to 'public'
as $$
begin
  if not (public.can_run_payout() or public.has_finance_access()) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  return query
    select v.id, st.id, nullif(btrim(st.payout_llc_override), '')
      from public.vendor v
      join public.staff st on st.id = v.staff_id
     where v.id = any(coalesce(p_vendor_ids, '{}'));
end $$;

comment on function public.transport_driver_pay_info(uuid[]) is
  'Transportation Payouts page: staff link and paying-company override for the given driver vendors. SECURITY DEFINER because vendor is finance-only while payouts are open to the payout tier. Gated like transport_payee_names().';

revoke all on function public.transport_driver_pay_info(uuid[]) from public, anon;
grant execute on function public.transport_driver_pay_info(uuid[]) to authenticated;

create or replace function public.transport_payout_allocations(p_ids uuid[], p_llc_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_cat_llc uuid;
  v_cat_pni uuid;
  v_out     jsonb;
begin
  select id into v_cat_llc from public.expense_category where code = '240' and coalesce(active, true) order by created_at limit 1;
  select id into v_cat_pni from public.expense_category where code = '960' and coalesce(active, true) order by created_at limit 1;
  if v_cat_llc is null or v_cat_pni is null then
    return null;
  end if;
  -- p_llc_id is the PAYING company. Every ride must be paid from it...
  if exists (select 1 from public.resident_transportation r
              where r.id = any(p_ids)
                and public.transport_ride_paying_llc(r.vendor_id, r.llc_id) is distinct from p_llc_id) then
    return null;
  end if;
  -- ...but each ride's cost line goes to a home in the ride's OWN company.
  if exists (select 1 from public.resident_transportation r
              where r.id = any(p_ids)
                and public.transport_ride_facility(r.resident_id, r.appointment_date, r.llc_id) is null) then
    return null;
  end if;
  with lines as (
    select public.transport_ride_facility(r.resident_id, r.appointment_date, r.llc_id) as facility_id,
           case when r.who_pays = 'llc' then v_cat_llc else v_cat_pni end as category_id,
           case when r.who_pays = 'llc' then null else r.resident_id end as resident_id,
           r.who_pays,
           r.ride_total
      from public.resident_transportation r
     where r.id = any(p_ids)
  )
  select jsonb_agg(jsonb_build_object(
           'facility_id',         facility_id,
           'expense_category_id', category_id,
           'resident_id',         resident_id,
           'staff_id',            null,
           'amount',              amount,
           'notes',               note)
         order by facility_id, category_id, resident_id)
    into v_out
    from (select facility_id, category_id, resident_id,
                 round(sum(ride_total), 2) as amount,
                 case when min(who_pays) = 'llc'
                      then format('Transportation - %s ride%s', count(*), case when count(*) = 1 then '' else 's' end)
                      else format('Transportation backbilled to resident (PNI) - %s ride%s', count(*), case when count(*) = 1 then '' else 's' end)
                 end as note
            from lines
           group by facility_id, category_id, resident_id) g;
  return v_out;
end $$;

revoke all on function public.transport_payout_allocations(uuid[], text) from public, anon, authenticated;

create or replace function public.record_transport_payout(
  p_llc_id          text,
  p_vendor_id       uuid,
  p_ride_ids        uuid[],
  p_pay_date        date,
  p_amount          numeric,
  p_method          text,
  p_reference       text,
  p_bank_account_id uuid    default null,
  p_period_start    date    default null,
  p_period_end      date    default null,
  p_notes           text    default null,
  p_dry_run         boolean default true
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_ids        uuid[];
  v_n          int;
  v_bad        record;
  v_total      numeric;
  v_cat_llc    uuid;
  v_cat_pni    uuid;
  v_alloc      jsonb;
  v_bank_id    uuid;
  v_reference  text;
  v_vendor     public.vendor%rowtype;
  v_vendor_nm  text;
  v_facilities uuid[];
  v_header_cat uuid;
  v_memo       text;
  v_actor      text;
  v_cr_id      uuid;
  v_cp_id      uuid;
  v_pstart     date;
  v_pend       date;
  v_warnings   jsonb := '[]'::jsonb;
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to record transportation payouts' using errcode = '42501';
  end if;

  -- ── inputs ──
  if nullif(btrim(coalesce(p_llc_id, '')), '') is null then
    return jsonb_build_object('ok', false, 'error', 'Choose the company the payment comes from.');
  end if;
  if p_vendor_id is null then
    return jsonb_build_object('ok', false, 'error', 'This driver has no vendor record, so the payment can''t be recorded.');
  end if;
  if p_pay_date is null then
    return jsonb_build_object('ok', false, 'error', 'Enter the payment date.');
  end if;
  if p_method is null or p_method not in ('check', 'ach', 'zelle') then
    return jsonb_build_object('ok', false, 'error', 'Payment method must be check, ACH or Zelle.');
  end if;
  select coalesce(array_agg(distinct x), '{}') into v_ids from unnest(coalesce(p_ride_ids, '{}')) x where x is not null;
  v_n := coalesce(array_length(v_ids, 1), 0);
  if v_n = 0 then
    return jsonb_build_object('ok', false, 'error', 'Select at least one ride.');
  end if;

  select * into v_vendor from public.vendor where id = p_vendor_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'That vendor no longer exists.');
  end if;
  v_vendor_nm := coalesce(nullif(btrim(v_vendor.display_name), ''), v_vendor.name);

  -- ── rides: lock, then every one must be payable here ──
  perform 1 from public.resident_transportation where id = any(v_ids) for update;

  if (select count(*) from public.resident_transportation where id = any(v_ids)) <> v_n then
    return jsonb_build_object('ok', false, 'error', 'One or more selected rides no longer exist. Refresh and try again.');
  end if;

  select r.id, r.appointment_date, r.payout_status, r.vendor_id, r.llc_id, r.ride_total,
         coalesce(nullif(btrim(coalesce(res.first_name, '') || ' ' || coalesce(res.last_name, '')), ''), 'a resident') as res_name
    into v_bad
    from public.resident_transportation r
    left join public.resident res on res.id = r.resident_id
   where r.id = any(v_ids)
     and (r.payout_status is distinct from 'unpaid'
          or r.vendor_id is distinct from p_vendor_id
          or public.transport_ride_paying_llc(r.vendor_id, r.llc_id) is distinct from p_llc_id
          or coalesce(r.ride_total, 0) <= 0)
   order by r.appointment_date
   limit 1;
  if found then
    return jsonb_build_object('ok', false, 'error', format(
      'The %s ride for %s can''t be paid here: %s.',
      to_char(v_bad.appointment_date, 'Mon FMDD'), v_bad.res_name,
      case
        when v_bad.payout_status = 'paid' then 'it is already paid'
        when v_bad.payout_status = 'payer_not_set' then 'its payer is not set'
        when v_bad.payout_status = 'excluded' then 'it is not paid by the LLC (MotiveCare, paid directly, or cancelled)'
        when v_bad.vendor_id is distinct from p_vendor_id then 'it is for a different driver'
        when public.transport_ride_paying_llc(v_bad.vendor_id, v_bad.llc_id) is distinct from p_llc_id then 'it is paid from a different LLC (the driver''s paying company)'
        else 'it has no total'
      end));
  end if;

  -- A ride needs its date to be paid (the future check below skips NULLs).
  select coalesce(nullif(btrim(coalesce(res.first_name, '') || ' ' || coalesce(res.last_name, '')), ''), 'a resident') as res_name
    into v_bad
    from public.resident_transportation r
    left join public.resident res on res.id = r.resident_id
   where r.id = any(v_ids)
     and r.appointment_date is null
   limit 1;
  if found then
    return jsonb_build_object('ok', false, 'error', format(
      'A ride for %s has no date, so it can''t be paid. Add the ride''s date first.', v_bad.res_name));
  end if;

  -- A ride is paid only once it has happened (Pacific calendar date).
  select r.appointment_date,
         coalesce(nullif(btrim(coalesce(res.first_name, '') || ' ' || coalesce(res.last_name, '')), ''), 'a resident') as res_name
    into v_bad
    from public.resident_transportation r
    left join public.resident res on res.id = r.resident_id
   where r.id = any(v_ids)
     and r.appointment_date > (now() at time zone 'America/Los_Angeles')::date
   order by r.appointment_date
   limit 1;
  if found then
    return jsonb_build_object('ok', false, 'error', format(
      'The %s ride for %s hasn''t happened yet, so it can''t be paid. It can be paid from that date on.',
      to_char(v_bad.appointment_date, 'Mon FMDD, YYYY'), v_bad.res_name));
  end if;

  select round(sum(ride_total), 2) into v_total from public.resident_transportation where id = any(v_ids);
  if round(coalesce(p_amount, -1), 2) <> v_total then
    return jsonb_build_object('ok', false, 'error', format(
      'The amount ($%s) must equal the selected rides'' total ($%s). Change the ride totals or the selection first.',
      to_char(coalesce(p_amount, 0), 'FM999999990.00'), to_char(v_total, 'FM999999990.00')));
  end if;

  -- ── categories (by code; names can be edited, codes are the books' keys) ──
  select id into v_cat_llc from public.expense_category where code = '240' and coalesce(active, true) order by created_at limit 1;
  select id into v_cat_pni from public.expense_category where code = '960' and coalesce(active, true) order by created_at limit 1;
  if v_cat_llc is null or v_cat_pni is null then
    return jsonb_build_object('ok', false, 'error', 'Expense category 240 (Transportation) or 960 (Reimbursable - Resident) is missing or inactive.');
  end if;

  -- ── every ride needs a home inside ITS OWN company (the cost company, r.llc_id).
  --    p_llc_id is the PAYING company and can be a different one. ──
  select r.appointment_date,
         coalesce(nullif(btrim(coalesce(res.first_name, '') || ' ' || coalesce(res.last_name, '')), ''), 'a resident') as res_name
    into v_bad
    from public.resident_transportation r
    left join public.resident res on res.id = r.resident_id
   where r.id = any(v_ids)
     and public.transport_ride_facility(r.resident_id, r.appointment_date, r.llc_id) is null
   limit 1;
  if found then
    return jsonb_build_object('ok', false, 'error', format(
      'No home in the resident''s company was found for %s on %s, so the cost can''t be put on a home''s books. Check the resident''s placement.',
      v_bad.res_name, to_char(v_bad.appointment_date, 'Mon FMDD')));
  end if;

  -- ── allocation lines (shared with the restore check): one per ride's own
  --    home and category; p_llc_id (paying) is only checked, never a line's home ──
  v_alloc := public.transport_payout_allocations(v_ids, p_llc_id);
  if v_alloc is null then
    return jsonb_build_object('ok', false, 'error', 'The payment''s coding could not be worked out for these rides. Check each resident''s placement.');
  end if;
  select array_agg(distinct (e->>'facility_id')::uuid) into v_facilities
    from jsonb_array_elements(v_alloc) e;

  v_header_cat := case when exists (select 1 from public.resident_transportation where id = any(v_ids) and who_pays = 'llc')
                       then v_cat_llc else v_cat_pni end;

  -- ── bank account: the PAYING company's, chosen or the only active one ──
  v_bank_id := coalesce(p_bank_account_id, public.payout_default_bank_account(p_llc_id));
  if v_bank_id is null then
    return jsonb_build_object('ok', false, 'error', 'Choose the bank account the payment leaves from.');
  end if;
  if not exists (select 1 from public.bank_account where id = v_bank_id and llc_id = p_llc_id) then
    return jsonb_build_object('ok', false, 'error', 'That bank account does not belong to this LLC.');
  end if;

  -- ── reference: a check needs its number; ACH/Zelle without one get a placeholder ──
  v_reference := nullif(btrim(coalesce(p_reference, '')), '');
  if v_reference is null and p_method = 'check' then
    return jsonb_build_object('ok', false, 'error', 'A check needs its check number.');
  end if;
  -- Serialise payouts using the same check number on the same account, so two
  -- at once can't both pass the duplicate check below.
  perform pg_advisory_xact_lock(hashtext('transport_payout_check:' || v_bank_id::text || ':' || lower(v_reference)))
    where v_reference is not null;
  if p_method = 'check' and exists (
       select 1 from public.check_register cr
        where cr.bank_account_id = v_bank_id and btrim(cr.check_number) = v_reference and cr.status <> 'void') then
    return jsonb_build_object('ok', false, 'error', format(
      'Check number %s is already recorded on that bank account. Void the existing entry first, or use a different number.', v_reference));
  end if;

  select min(appointment_date), max(appointment_date) into v_pstart, v_pend
    from public.resident_transportation where id = any(v_ids);
  -- The period is the rides' first and last dates. p_period_start/p_period_end
  -- are accepted for older callers and ignored.

  -- W-9 / 1099 warnings never block the payment. vendor_1099_payment_warnings()
  -- is defined by the Phase 5 migration (20261021035127, same PR); plpgsql
  -- resolves it when this runs, not when it is created.
  v_warnings := v_warnings || public.vendor_1099_payment_warnings(p_vendor_id, p_pay_date, v_total);

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'amount', v_total, 'ride_count', v_n,
      'allocations', v_alloc, 'bank_account_id', v_bank_id, 'period_start', v_pstart, 'period_end', v_pend,
      'warnings', v_warnings, 'payee_name', v_vendor_nm);
  end if;

  if v_reference is null then
    v_reference := 'NOREF-' || left(replace(gen_random_uuid()::text, '-', ''), 8);
    v_warnings := v_warnings || to_jsonb('No reference given - recorded as a placeholder.'::text);
  end if;

  v_memo := format('Transportation - %s - %s to %s (%s ride%s)', v_vendor_nm,
                   to_char(v_pstart, 'MM/DD/YYYY'), to_char(v_pend, 'MM/DD/YYYY'), v_n, case when v_n = 1 then '' else 's' end);
  if nullif(btrim(coalesce(p_notes, '')), '') is not null then
    v_memo := v_memo || ' - ' || btrim(p_notes);
  end if;

  select coalesce(nullif(btrim(up.display_name), ''), up.email) into v_actor
    from public.user_profile up where up.id = auth.uid();

  insert into public.check_register
    (check_number, bank_account_id, llc_id, vendor_id, category_id, amount, check_date,
     memo, status, method, allocations, check_type, created_by_user_id)
  values
    (v_reference, v_bank_id, p_llc_id, p_vendor_id, v_header_cat, v_total, p_pay_date,
     v_memo, 'outstanding', public.payments_ui_register_method(p_method), v_alloc, 'contractor', auth.uid())
  returning id into v_cr_id;

  perform set_config('app.transport_payout_link', 'on', true);
  insert into public.contractor_payment
    (staff_id, vendor_id, llc_id, facility_id, period_start, period_end, pay_date,
     method, reference, bank_account_id, gross, adjustments_total, loan_deduction, net_amount,
     payment_type, taxable_1099, check_register_id, status, source, notes, entered_by, transport_ride_ids,
     transport_ride_snapshot)
  values
    (v_vendor.staff_id, p_vendor_id, p_llc_id,
     case when coalesce(array_length(v_facilities, 1), 0) = 1 then v_facilities[1] end,
     v_pstart, v_pend, p_pay_date,
     p_method, v_reference, v_bank_id, v_total, 0, 0, v_total,
     'transportation', true, v_cr_id, 'recorded', 'payments_ui', v_memo, coalesce(v_actor, 'transportation payouts'), v_ids,
     (select jsonb_object_agg(r.id::text, public.transport_ride_paid_state(r))
        from public.resident_transportation r where r.id = any(v_ids)))
  returning id into v_cp_id;

  update public.resident_transportation set contractor_payment_id = v_cp_id where id = any(v_ids);
  perform set_config('app.transport_payout_link', 'off', true);

  return jsonb_build_object('ok', true, 'dry_run', false, 'amount', v_total, 'ride_count', v_n,
    'contractor_payment_id', v_cp_id, 'check_register_id', v_cr_id, 'reference', v_reference,
    'allocations', v_alloc, 'warnings', v_warnings, 'payee_name', v_vendor_nm);
end $$;

revoke all on function public.record_transport_payout(text, uuid, uuid[], date, numeric, text, text, uuid, date, date, text, boolean) from public, anon;
grant execute on function public.record_transport_payout(text, uuid, uuid[], date, numeric, text, text, uuid, date, date, text, boolean) to authenticated;

create or replace function public.tg_contractor_payment_transport_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_ids   uuid[];
  v_n     int;
  v_ok    int;
  v_sum   numeric;
begin
  if tg_op = 'INSERT' then
    if (new.transport_ride_ids is not null or new.transport_ride_snapshot is not null)
       and coalesce(current_setting('app.transport_payout_link', true), '') <> 'on' then
      raise exception 'transport_ride_ids is set only by record_transport_payout.' using errcode = '42501';
    end if;
    return new;
  end if;

  -- Never deleted, voided or not: a deleted payout would leave its check to be
  -- restored with nothing behind it (orphaned / double payment).
  if tg_op = 'DELETE' then
    if old.transport_ride_ids is not null then
      raise exception 'This transportation payout paid rides, so it can''t be deleted. Void it instead; the voided record stays as the history.'
        using errcode = '23514';
    end if;
    return old;
  end if;

  if old.transport_ride_ids is null then
    if new.transport_ride_ids is not null or new.transport_ride_snapshot is distinct from old.transport_ride_snapshot then
      raise exception 'transport_ride_ids is set only by record_transport_payout.' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.transport_ride_ids is distinct from old.transport_ride_ids
     or new.transport_ride_snapshot is distinct from old.transport_ride_snapshot then
    raise exception 'The rides a transportation payout paid can''t be changed.' using errcode = '23514';
  end if;

  -- What was paid, to whom, from where and when can't change — live OR voided
  -- (an edit while voided would otherwise ride along with a restore).
  if    (new.net_amount        is distinct from old.net_amount
       or new.gross             is distinct from old.gross
       or new.adjustments_total is distinct from old.adjustments_total
       or new.loan_deduction    is distinct from old.loan_deduction
       or new.vendor_id         is distinct from old.vendor_id
       or new.staff_id          is distinct from old.staff_id
       or new.llc_id            is distinct from old.llc_id
       or new.payment_type      is distinct from old.payment_type
       or new.taxable_1099      is distinct from old.taxable_1099
       or new.check_register_id is distinct from old.check_register_id
       or new.pay_date          is distinct from old.pay_date
       or new.bank_account_id   is distinct from old.bank_account_id
       or new.facility_id       is distinct from old.facility_id
       or new.period_start      is distinct from old.period_start
       or new.period_end        is distinct from old.period_end
       or new.method            is distinct from old.method
       or new.reference         is distinct from old.reference) then
    raise exception 'This transportation payout is tied to the rides it paid, so its amount, payee, LLC, home, dates, method, reference and check can''t be edited (voided or not). Void it and record the rides again.'
      using errcode = '23514';
  end if;

  -- No void once its check has cleared or is matched to a bank line: the
  -- money has left the bank, and voiding would free the rides to be paid
  -- again (sixth review).
  if new.status = 'voided' and old.status is distinct from 'voided'
     and (old.status = 'cleared'
          or exists (select 1 from public.check_register c
                      where c.id = old.check_register_id
                        and (c.status = 'cleared' or c.matched_bank_transaction_id is not null or c.matched_at is not null))) then
    raise exception 'This transportation payout''s check has cleared the bank or is matched to a bank line, so the money really went out and the payout can''t be voided. If the driver was paid by mistake or overpaid, record the correction as a separate entry instead (for example the driver''s refund). If the bank match itself is wrong, have accounting undo the match first, then void.'
      using errcode = '23514';
  end if;

  -- Restore after a void: the check must be live and every ride must still be
  -- payable by this payment, for exactly its amount.
  if old.status = 'voided' and new.status <> 'voided' then
    if new.check_register_id is not null
       and exists (select 1 from public.check_register where id = new.check_register_id and status = 'void') then
      raise exception 'Restore this payout''s check on the Check Register; the payout is restored with it.'
        using errcode = '23514';
    end if;
    v_ids := new.transport_ride_ids;
    v_n := coalesce(array_length(v_ids, 1), 0);
    perform 1 from public.resident_transportation where id = any(v_ids) for update;
    if new.transport_ride_snapshot is null then
      raise exception 'This payout has no record of what it paid, so it can''t be restored. Record a new payment instead.'
        using errcode = '23514';
    end if;
    -- Every ride: still unpaid and exactly as it was when paid (resident,
    -- payer, pay method, cost LLC, date, amount, payee) AND still paid from the
    -- company this payment was made from (new.llc_id = the PAYING company).
    select count(*), coalesce(sum(r.ride_total), 0) into v_ok, v_sum
      from public.resident_transportation r
     where r.id = any(v_ids)
       and r.contractor_payment_id is null
       and r.payout_status = 'unpaid'
       and r.vendor_id = new.vendor_id
       and public.transport_ride_paying_llc(r.vendor_id, r.llc_id) = new.llc_id
       and public.transport_ride_paid_state(r) = new.transport_ride_snapshot -> r.id::text;
    if v_n = 0 or v_ok <> v_n then
      raise exception 'This payout can''t be restored: % of its % ride(s) were paid again or changed since (resident, payer, LLC, date, amount or driver). Record a new payment instead.',
        v_n - v_ok, v_n using errcode = '23514';
    end if;
    if round(v_sum, 2) <> round(new.net_amount, 2) then
      raise exception 'This payout can''t be restored: its rides now total %, not %. Record a new payment instead.',
        to_char(v_sum, 'FM$999,999,990.00'), to_char(new.net_amount, 'FM$999,999,990.00') using errcode = '23514';
    end if;
    -- The check's coding must still be what the rides give now (a home change
    -- for the ride date moves the cost to another home's books).
    if new.check_register_id is not null
       and public.transport_alloc_key(public.transport_payout_allocations(v_ids, new.llc_id))
           is distinct from public.transport_alloc_key((select c.allocations from public.check_register c where c.id = new.check_register_id)) then
      raise exception 'This payout can''t be restored: its check''s coding no longer matches the rides (a resident''s home or the payer changed). Record a new payment instead.'
        using errcode = '23514';
    end if;
    perform set_config('app.transport_payout_link', 'on', true);
    update public.resident_transportation set contractor_payment_id = new.id where id = any(v_ids);
    perform set_config('app.transport_payout_link', 'off', true);
  end if;
  return new;
end $$;

revoke all on function public.tg_contractor_payment_transport_guard() from public, anon, authenticated;
