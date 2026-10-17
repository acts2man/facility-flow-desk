-- Transportation revamp, Phase 3: keep each backbilled ride and its PNI charge
-- in step, in the database, whatever screen writes the ride.
--
-- RULE. A ride has a PNI charge exactly when it is
--     who_pays = 'resident_rp' AND resident_pay_method = 'backbill'
--     AND status <> 'cancelled' AND its total > 0.
-- The charge is a pni_transaction PURCHASE on the resident's PNI account:
--     amount           = the ride total (override, else calculated)
--     transaction_date = the appointment date
--     description      = 'Transportation – <category> – <driver>'
--     llc_id           = resident.llc_id (the PNI rule — see src/lib/pniResidentLlc.js)
-- Nothing is ever written to accounting_invoice: transportation is a PNI
-- purchase and never touches the rent / invoice side.
--
-- KEEPING THEM IN SYNC (trigger trg_transport_ride_pni_sync, BEFORE, so it
-- runs after trg_transport_ride_before_write has priced the ride):
--   • becomes backbilled  → charge created, linked (pni_transaction_id)
--   • amount / date / driver / category changes → charge updated in place;
--     if the charge is already on a SENT statement it is voided and a new one
--     created, so a sent statement never silently changes
--   • a written-off charge is left alone (it was written off on purpose)
--   • payer changes, ride cancelled, total goes to 0, or ride deleted → charge
--     removed with the existing pni_transaction_void_or_delete(): deleted when
--     untouched, voided when on a sent statement or reconciled
--
-- PAID RIDES ARE LOCKED. Once a driver payout is linked
-- (contractor_payment_id), the fields that decide what was paid — payer,
-- driver, hours, wheelchair, mileage, override, LLC, date, cancel — cannot
-- change, and the ride cannot be deleted. Void the payment first (Phase 4).
--
-- ALSO: get_pni_outstanding.needs_statement compared DATES only, so a charge
-- dated on or before the latest statement's date never flagged — exactly the
-- case for a ride logged after its appointment. It now also flags any
-- transaction CREATED after the latest statement was created. The aging maths
-- now uses the Pacific date (CLAUDE.md §3 rule 10) instead of CURRENT_DATE.
-- Every other column and the grants are unchanged.

-- ── labels (one place, used for the charge description) ────────────────────
create or replace function public.transport_ride_category_label(p_category text, p_subtype text, p_subtype_text text)
returns text language sql immutable as $$
  select case
    when coalesce(p_category, 'medical') <> 'other' then 'Medical'
    when p_subtype = 'dental' then 'Dental'
    when p_subtype = 'dmv' then 'DMV'
    when p_subtype = 'social_security' then 'Social Security Office'
    else coalesce(nullif(btrim(coalesce(p_subtype_text, '')), ''), 'Other')
  end;
$$;

create or replace function public.transport_ride_pni_description(r public.resident_transportation)
returns text language sql stable security definer set search_path to 'public' as $$
  select 'Transportation – '
      || public.transport_ride_category_label(r.appointment_category, r.other_subtype, r.other_subtype_text)
      || ' – '
      || coalesce(
           case when d.is_write_in then nullif(btrim(coalesce(r.driver_other_name, '')), '') else d.display_name end,
           'Driver')
    from (select 1) one
    left join public.transport_driver d on d.id = r.driver_id;
$$;

-- ── the sync trigger ────────────────────────────────────────────────────────
create or replace function public.transport_ride_pni_sync()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_total      numeric;
  v_should     boolean;
  v_desc       text;
  v_charge     public.pni_transaction%rowtype;
  v_live       boolean := false;
  v_on_sent    boolean;
  v_llc        text;
  v_res_name   text;
  v_actor      text;
  v_result     jsonb;
begin
  select coalesce(nullif(btrim(up.email), ''), 'system:transportation')
    into v_actor from public.user_profile up where up.id = auth.uid();
  v_actor := coalesce(v_actor, 'system:transportation');

  -- ── DELETE ──
  if tg_op = 'DELETE' then
    if old.contractor_payment_id is not null then
      raise exception 'This ride''s driver payout is already recorded, so it can''t be deleted. Void the payment first.'
        using errcode = '23514';
    end if;
    if old.pni_transaction_id is not null then
      v_result := public.pni_transaction_void_or_delete(old.pni_transaction_id, 'delete', null, v_actor);
      if coalesce((v_result->>'must_void')::boolean, false) then
        perform public.pni_transaction_void_or_delete(old.pni_transaction_id, 'void',
          'Transportation ride deleted', v_actor);
      end if;
    end if;
    return old;
  end if;

  -- ── paid-ride lock ──
  if tg_op = 'UPDATE' and old.contractor_payment_id is not null
     and new.contractor_payment_id is not distinct from old.contractor_payment_id
     and (new.who_pays             is distinct from old.who_pays
       or new.resident_pay_method  is distinct from old.resident_pay_method
       or new.driver_id            is distinct from old.driver_id
       or new.driver_other_name    is distinct from old.driver_other_name
       or new.driver_other_rate    is distinct from old.driver_other_rate
       or new.total_hours          is distinct from old.total_hours
       or new.wheelchair           is distinct from old.wheelchair
       or new.extra_mileage_amount is distinct from old.extra_mileage_amount
       or new.override_total       is distinct from old.override_total
       or new.llc_id               is distinct from old.llc_id
       or new.appointment_date     is distinct from old.appointment_date
       or (new.status = 'cancelled' and old.status is distinct from 'cancelled')) then
    raise exception 'This ride''s driver payout is already recorded, so its payer, driver, amount, date and status can''t change. Void the payment first.'
      using errcode = '23514';
  end if;

  v_total  := coalesce(new.override_total, new.calculated_total);
  -- coalesce: a NULL payer must read as "no charge", never as unknown.
  v_should := coalesce(new.who_pays = 'resident_rp'
          and new.resident_pay_method = 'backbill'
          and coalesce(new.status, 'scheduled') <> 'cancelled'
          and coalesce(v_total, 0) > 0, false);

  if new.pni_transaction_id is not null then
    select * into v_charge from public.pni_transaction where id = new.pni_transaction_id;
    v_live := found and v_charge.voided_at is null and v_charge.deleted_at is null;
  end if;

  -- ── should NOT have a charge ──
  if not v_should then
    if v_live then
      v_result := public.pni_transaction_void_or_delete(v_charge.id, 'delete', null, v_actor);
      if coalesce((v_result->>'must_void')::boolean, false) then
        perform public.pni_transaction_void_or_delete(v_charge.id, 'void',
          'Transportation ride no longer backbilled to the resident', v_actor);
      end if;
    end if;
    new.pni_transaction_id := null;
    return new;
  end if;

  -- ── SHOULD have a charge ──
  v_desc := public.transport_ride_pni_description(new);

  if v_live then
    -- Written off on purpose: leave it exactly as it is.
    if v_charge.written_off_at is not null or v_charge.reimbursable = false then
      return new;
    end if;
    if v_charge.amount is distinct from v_total
       or v_charge.transaction_date is distinct from new.appointment_date
       or v_charge.description is distinct from v_desc then
      v_on_sent := exists (
        select 1 from public.pni_statement s
         where s.sent_at is not null and v_charge.id::text = any (s.transaction_ids::text[]));
      if not v_on_sent then
        update public.pni_transaction
           set amount = v_total, transaction_date = new.appointment_date,
               description = v_desc, updated_at = now()
         where id = v_charge.id;
        return new;
      end if;
      -- On a sent statement: void and re-create below.
      perform public.pni_transaction_void_or_delete(v_charge.id, 'void',
        'Transportation ride changed after the statement was sent; replaced', v_actor);
    else
      return new;   -- nothing changed
    end if;
  end if;

  -- Create (first time, or replacing a voided one).
  select nullif(btrim(coalesce(r.llc_id, '')), ''),
         nullif(btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), '')
    into v_llc, v_res_name
    from public.resident r where r.id = new.resident_id;
  if v_llc is null then
    raise exception '% has no LLC on their resident record, so the PNI charge for this ride can''t be created. Set the resident''s LLC first, then choose the payer again.',
      coalesce(v_res_name, 'This resident') using errcode = '23514';
  end if;

  insert into public.pni_transaction
    (resident_id, llc_id, txn_type, amount, transaction_date, description, reimbursable, notes, created_by_email)
  values
    (new.resident_id, v_llc, 'purchase', v_total, new.appointment_date, v_desc, true,
     'Created automatically from a backbilled transportation ride.', v_actor)
  returning id into new.pni_transaction_id;

  return new;
end $$;

drop trigger if exists trg_transport_ride_pni_sync on public.resident_transportation;
-- Name sorts after trg_transport_ride_before_write, so pricing runs first.
create trigger trg_transport_ride_pni_sync
  before insert or update or delete on public.resident_transportation
  for each row execute function public.transport_ride_pni_sync();

-- ── get_pni_outstanding: needs_statement also by creation time ──────────────
create or replace function public.get_pni_outstanding(p_min_owed numeric default 0.01)
returns table (
  resident_id uuid,
  resident_name text,
  resident_status text,
  discharge_date date,
  llc_id text,
  llc_name text,
  facility_id uuid,
  facility_name text,
  home_number text,
  purchases numeric,
  deposits numeric,
  written_off numeric,
  non_reimbursable numeric,
  owed numeric,
  oldest_open_date date,
  age_days integer,
  aging_bucket text,
  last_txn_date date,
  last_statement_date date,
  last_statement_status text,
  open_statement_count integer,
  recipient_email text,
  needs_statement boolean
)
language sql
stable
security definer
set search_path = public
as $fn$
with agg as (
  select t.resident_id,
    sum(case when t.txn_type = 'purchase' and coalesce(t.reimbursable, true) and t.written_off_at is null then t.amount else 0 end) as purchases,
    sum(case when t.txn_type = 'deposit' then t.amount else 0 end) as deposits,
    sum(case when t.txn_type = 'purchase' and t.written_off_at is not null then t.amount else 0 end) as written_off,
    sum(case when t.txn_type = 'purchase' and coalesce(t.reimbursable, true) = false then t.amount else 0 end) as non_reimbursable,
    min(case when t.txn_type = 'purchase' and coalesce(t.reimbursable, true) and t.written_off_at is null then t.transaction_date end) as oldest_open_date,
    max(t.transaction_date) as last_txn_date,
    max(t.created_at) as last_txn_created_at
  from pni_transaction t
  where t.voided_at is null and t.deleted_at is null
  group by t.resident_id
),
stmt as (
  select s.resident_id,
    max(s.statement_date) as last_statement_date,
    max(s.created_at) as last_statement_created_at,
    count(*) filter (where s.status = 'ready_to_send')::int as open_statement_count
  from pni_statement s
  group by s.resident_id
),
stmt_last as (
  select distinct on (s.resident_id) s.resident_id, s.status
  from pni_statement s
  order by s.resident_id, s.statement_date desc, s.created_at desc
),
loc as (
  select distinct on (a.resident_id)
    a.resident_id, f.id as facility_id, f.name as facility_name, f.home_number, f.llc_id
  from assignment a
  join bed b on b.id = a.bed_id
  join room rm on rm.id = b.room_id
  join facility f on f.id = rm.facility_id
  order by a.resident_id, (a.end_date is null) desc, a.start_date desc
),
today as (select (now() at time zone 'America/Los_Angeles')::date as d)
select
  r.id,
  btrim(r.first_name || ' ' || r.last_name),
  r.status,
  r.discharge_date,
  coalesce(loc.llc_id, rf.llc_id, r.llc_id),
  coalesce(nullif(btrim(l.dba_name), ''), l.name),
  coalesce(loc.facility_id, rf.id),
  coalesce(loc.facility_name, rf.name),
  coalesce(loc.home_number, rf.home_number),
  round(a.purchases, 2),
  round(a.deposits, 2),
  round(a.written_off, 2),
  round(a.non_reimbursable, 2),
  round(a.purchases - a.deposits, 2),
  a.oldest_open_date,
  (today.d - a.oldest_open_date)::int,
  case
    when a.oldest_open_date is null then 'n/a'
    when today.d - a.oldest_open_date <= 30 then '0-30'
    when today.d - a.oldest_open_date <= 60 then '31-60'
    when today.d - a.oldest_open_date <= 90 then '61-90'
    else '90+'
  end,
  a.last_txn_date,
  stmt.last_statement_date,
  stmt_last.status,
  coalesce(stmt.open_statement_count, 0),
  r.responsible_party_email,
  (stmt.last_statement_date is null
    or a.last_txn_date > stmt.last_statement_date
    or a.last_txn_created_at > stmt.last_statement_created_at)
from agg a
cross join today
join resident r on r.id = a.resident_id
left join loc on loc.resident_id = a.resident_id
left join facility rf on rf.id = r.assigned_facility_id
left join llc l on l.llc_id = coalesce(loc.llc_id, rf.llc_id, r.llc_id)
left join stmt on stmt.resident_id = a.resident_id
left join stmt_last on stmt_last.resident_id = a.resident_id
where coalesce(r.is_soft_deleted, false) = false
  and (a.purchases - a.deposits) >= p_min_owed
order by (a.purchases - a.deposits) desc;
$fn$;

revoke execute on function public.get_pni_outstanding(numeric) from public, anon;
grant execute on function public.get_pni_outstanding(numeric) to authenticated, service_role;
revoke all on function public.transport_ride_pni_sync() from public, anon, authenticated;
revoke all on function public.transport_ride_pni_description(public.resident_transportation) from public, anon;

notify pgrst, 'reload schema';
