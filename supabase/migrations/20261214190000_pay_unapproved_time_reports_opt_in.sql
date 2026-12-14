-- Opt-in "Include pay for unapproved time reports" when recording a contractor payment,
-- with a permanent "paid before approval" record on every day paid that way.
--
-- WHY. Payout Preview and Record Payment pay ONLY approved time reports; a report that is filed
-- but not yet approved pays $0 (the yellow "waiting on approval" box). That default does NOT
-- change. This adds a deliberate, typed, never-pre-checked exception for the day the owner decides
-- to pay a worker for a filed-but-unapproved report.
--
-- WHAT THIS ADDS (one table, six functions, three triggers; no existing table is altered):
--   public.timecard_paid_before_approval            the permanent record (who, when, why, how much)
--   public.unapproved_payable_days(...)              internal: the ONE definition of "may be paid early"
--   public.get_unapproved_days_for_payment(...)      read: the days the checkbox would add, with exact amounts
--   public.record_contractor_payment_with_unapproved(... , dry_run default true)
--   public.get_paid_before_approval_flags(ids)       read: label data for the approval queue
--   public.get_paid_before_approval_payment_ids()    read: which payments carry the badge
--   triggers: approving a flagged day lands it at 'paid' (never payable twice); rejecting a flagged
--             day raises a critical alert; voiding the payment closes the flag.
--
-- RULES (enforced HERE, not only on the screen):
--   * can_run_payout() seats only (same gate as record / void / edit / correct).
--   * The caller must say "confirmed" (the screen's second tick) AND type a reason of 15+ characters.
--   * Only a PENDING report that is waiting on approval is payable early: regular, not time off,
--     inside the pay period, this worker's, under this payment's paying company, with a pay rate,
--     not already linked to a payment, and one the schedule board could approve (not "not on the
--     board", not "scheduled at another home"). A REJECTED report is never payable here: someone
--     said no.
--   * The amount is never typed: it is pay_days x payout_rate_at_home(), the Payout Preview rate.
--   * It rides on the existing record_contractor_payment() (called, not copied), so every rule of a
--     normal payment (check number, loan, bank, duplicate check, net not negative) still applies.
--     The payment needs at least one APPROVED day too, so it has a home to be coded to.
--   * The report is NOT approved and its status is NOT changed. The payment is linked to it
--     (timecard.contractor_payment_id) and a permanent flag row is written. Nothing is auto-approved.
--   * The paid-requires-payment trigger only fires when a day becomes 'paid'; a pending day linked to
--     a payment does not touch it, so no guard is bypassed.
--
-- AFTER THE FACT:
--   * It stays in the approval queue (status unchanged) and carries the flag.
--   * When someone approves it, the day lands at 'paid' instead of 'approved': it was already paid, and
--     'approved' would make it payable a second time. The approver, time and note are kept. The
--     schedule-board approval guard still runs first.
--   * If someone rejects it, one critical in-app alert is raised for the payout seats ("paid, then
--     rejected, needs review"). Nothing is voided or deleted for them.
--   * If the payment is voided, the flag is closed (voided_at) and the day is unpaid again.
--
-- SCHEMA DELIVERY: reaches production only by merging to main (CLAUDE.md section 0A). Do NOT apply it
-- with apply_migration.

-- ---------------------------------------------------------------------------
-- The permanent record.
-- ---------------------------------------------------------------------------
create table if not exists public.timecard_paid_before_approval (
  id                     uuid primary key default gen_random_uuid(),
  timecard_id            uuid not null references public.timecard(id),
  contractor_payment_id  uuid not null references public.contractor_payment(id),
  staff_id               uuid not null,
  facility_id            uuid,
  work_date              date not null,
  pay_days               numeric not null,
  amount                 numeric not null,
  status_when_paid       text not null,
  reason                 text not null,
  paid_by                uuid,
  paid_by_login          uuid,
  paid_at                timestamptz not null default now(),
  approved_at            timestamptz,
  rejected_at            timestamptz,
  voided_at              timestamptz,
  constraint tpba_reason_length check (char_length(btrim(reason)) >= 15),
  constraint tpba_amount_positive check (amount > 0)
);

comment on table public.timecard_paid_before_approval is
  'Permanent record of a day paid before its time report was approved (opt-in on Record Payment). Written only by record_contractor_payment_with_unapproved; read by payout seats through can_run_payout().';

-- One LIVE flag per day; a voided payment frees the day to be paid early again.
create unique index if not exists uq_tpba_live_timecard
  on public.timecard_paid_before_approval (timecard_id) where voided_at is null;
create index if not exists ix_tpba_payment on public.timecard_paid_before_approval (contractor_payment_id);

alter table public.timecard_paid_before_approval enable row level security;
revoke all on public.timecard_paid_before_approval from public, anon;
revoke truncate, references, trigger on public.timecard_paid_before_approval from authenticated;
revoke insert, update, delete on public.timecard_paid_before_approval from authenticated;
grant select on public.timecard_paid_before_approval to authenticated;

create policy tpba_select_payout_seats on public.timecard_paid_before_approval
  for select to authenticated
  using ((select public.can_run_payout()));
-- No insert / update / delete policy: only the SECURITY DEFINER functions below (table owner) write it.

-- ---------------------------------------------------------------------------
-- Internal: the single definition of "this report may be paid before it is approved".
-- ---------------------------------------------------------------------------
create or replace function public.unapproved_payable_days(
  p_staff_id uuid, p_llc_id text, p_period_start date, p_period_end date)
returns table (timecard_id uuid, work_date date, home text, facility_id uuid,
               pay_days numeric, rate numeric, amount numeric)
language sql
stable
security definer
set search_path to 'public'
as $$
  select t.id, t.work_date, f.name, t.facility_id, t.pay_days, er.pay_rate,
         round(t.pay_days * er.pay_rate, 2)
    from timecard t
    join facility f on f.id = t.facility_id
    join staff st   on st.id = t.staff_id
    join public.payout_rate_at_home() er on er.staff_id = t.staff_id and er.facility_id = t.facility_id
   where t.staff_id = p_staff_id
     and p_period_start is not null and p_period_end is not null
     and t.work_date between p_period_start and p_period_end
     and t.status = 'pending'
     and t.contractor_payment_id is null
     and coalesce(t.is_time_off, false) = false
     and coalesce(t.pay_code, 'regular') = 'regular'
     and coalesce(st.payout_llc_override, f.llc_id) = p_llc_id
     and er.pay_rate is not null
     and t.pay_days > 0
     -- the board must be able to approve it: the same answer the Payout Preview uses for its
     -- "waiting on approval" group (not "not on the board", not "scheduled at another home")
     and public.timecard_board_match(t.staff_id, t.facility_id, t.work_date) = 'match'
     and not exists (select 1 from timecard_paid_before_approval x
                      where x.timecard_id = t.id and x.voided_at is null)
$$;

revoke all on function public.unapproved_payable_days(uuid, text, date, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Read: what the checkbox would add, with the exact amount of each day.
-- ---------------------------------------------------------------------------
create or replace function public.get_unapproved_days_for_payment(
  p_staff_id uuid, p_llc_id text, p_period_start date, p_period_end date)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_lines jsonb;
  v_worker text;
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to record contractor payments';
  end if;
  select nullif(btrim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), '')
    into v_worker from staff s where s.id = p_staff_id;
  select coalesce(jsonb_agg(jsonb_build_object(
           'timecard_id', u.timecard_id, 'worker', v_worker, 'work_date', u.work_date, 'home', u.home,
           'pay_days', u.pay_days, 'rate', u.rate, 'amount', u.amount) order by u.work_date, u.home), '[]'::jsonb)
    into v_lines
    from public.unapproved_payable_days(p_staff_id, p_llc_id, p_period_start, p_period_end) u;
  return jsonb_build_object('ok', true, 'worker', v_worker, 'days', v_lines,
    'total', (select coalesce(sum((e ->> 'amount')::numeric), 0) from jsonb_array_elements(v_lines) e));
end $$;

revoke all on function public.get_unapproved_days_for_payment(uuid, text, date, date) from public, anon;
grant execute on function public.get_unapproved_days_for_payment(uuid, text, date, date) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Write: a normal contractor payment PLUS the opted-in unapproved days.
-- ---------------------------------------------------------------------------
create or replace function public.record_contractor_payment_with_unapproved(
  p_staff_id            uuid,
  p_llc_id              text,
  p_period_start        date,
  p_period_end          date,
  p_pay_date            date,
  p_method              text,
  p_reference           text,
  p_bank_account_id     uuid,
  p_gross               numeric,
  p_unapproved_timecard_ids uuid[],
  p_unapproved_reason   text,
  p_unapproved_confirmed boolean,
  p_adjustment_ids      uuid[] default '{}',
  p_loan_id             uuid default null,
  p_loan_amount         numeric default 0,
  p_notes               text default null,
  p_entered_by          text default null,
  p_dry_run             boolean default true)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_ids        uuid[] := coalesce(p_unapproved_timecard_ids, '{}');
  v_reason     text := nullif(btrim(coalesce(p_unapproved_reason, '')), '');
  v_bad        text;
  v_extra      numeric := 0;
  v_extra_days numeric := 0;
  v_dates      text;
  v_lines      jsonb;
  v_res        jsonb;
  v_pay_id     uuid;
  v_actor      text;
  v_today      date := (now() at time zone 'America/Los_Angeles')::date;
  v_refuse     text;
  v_result     jsonb;
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to record contractor payments';
  end if;

  if p_unapproved_confirmed is distinct from true then
    return jsonb_build_object('ok', false,
      'error', 'Confirm that you understand these time reports are not approved before paying them.');
  end if;
  if v_reason is null or char_length(v_reason) < 15 then
    return jsonb_build_object('ok', false,
      'error', 'Type why these unapproved time reports are being paid (at least 15 characters). It is kept on the payment permanently.');
  end if;
  select coalesce(array_agg(distinct x), '{}') into v_ids from unnest(v_ids) x;
  if coalesce(array_length(v_ids, 1), 0) = 0 then
    return jsonb_build_object('ok', false, 'error', 'Pick at least one unapproved time report to include.');
  end if;
  if p_period_start is null or p_period_end is null then
    return jsonb_build_object('ok', false, 'error', 'Unapproved time reports can only be paid inside a pay period.');
  end if;

  -- Every id must be exactly a day unapproved_payable_days() offers for this worker, company and period.
  select string_agg(format('%s (%s)', coalesce(to_char(t.work_date, 'MM/DD'), x.tid::text),
                           case when t.id is null then 'no longer exists'
                                when t.staff_id <> p_staff_id then 'a different worker'
                                when t.status = 'rejected' then 'rejected, so it cannot be paid early'
                                when t.status <> 'pending' then t.status
                                when t.contractor_payment_id is not null then 'already linked to a payment'
                                else 'not payable before approval here' end), '; ')
    into v_bad
    from unnest(v_ids) as x(tid)
    left join timecard t on t.id = x.tid
   where x.tid not in (select u.timecard_id
                         from public.unapproved_payable_days(p_staff_id, p_llc_id, p_period_start, p_period_end) u);
  if v_bad is not null then
    return jsonb_build_object('ok', false, 'error', 'Cannot pay these before approval: ' || v_bad || '.');
  end if;

  select coalesce(sum(u.amount), 0), coalesce(sum(u.pay_days), 0),
         string_agg(to_char(u.work_date, 'MM/DD'), ', ' order by u.work_date),
         jsonb_agg(jsonb_build_object('timecard_id', u.timecard_id, 'work_date', u.work_date, 'home', u.home,
                                      'pay_days', u.pay_days, 'rate', u.rate, 'amount', u.amount) order by u.work_date, u.home)
    into v_extra, v_extra_days, v_dates, v_lines
    from public.unapproved_payable_days(p_staff_id, p_llc_id, p_period_start, p_period_end) u
   where u.timecard_id = any(v_ids);

  select coalesce(nullif(btrim(up.display_name), ''),
                  nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
                  up.email)
    into v_actor from user_profile up where up.id = public.effective_actor_uuid(auth.uid());
  v_actor := coalesce(v_actor, 'System');

  begin
    -- The normal payment, for the approved gross PLUS the unapproved amount (computed here, not typed).
    -- Called for real; this function's own rollback (below) undoes it on a dry run.
    v_res := public.record_contractor_payment(
      p_staff_id, p_llc_id, p_period_start, p_period_end, p_pay_date, p_method, p_reference,
      p_bank_account_id, coalesce(p_gross, 0) + v_extra, p_adjustment_ids, p_loan_id, p_loan_amount,
      'contractor_payout', p_notes, p_entered_by, true, false);
    if not coalesce((v_res ->> 'ok')::boolean, false) then
      v_refuse := coalesce(v_res ->> 'error', 'The payment could not be recorded.');
      raise exception using errcode = 'PAYNO', message = 'refused';
    end if;
    v_pay_id := (v_res ->> 'payment_id')::uuid;
    if coalesce((v_res ->> 'timecards_covered')::int, 0) = 0 then
      v_refuse := 'A payment that includes unapproved time reports needs at least one APPROVED day in the same pay period too. Approve a day first, or wait for approval.';
      raise exception using errcode = 'PAYNO', message = 'refused';
    end if;

    -- Link the unapproved days to this payment (the existing stamp trigger sets timecard.contractor_payment_id),
    -- count them, and note it. Their status is NOT changed.
    update contractor_payment
       set covered_timecard_ids = coalesce(covered_timecard_ids, '{}') || v_ids,
           days  = coalesce(days, 0) + v_extra_days,
           rate  = case when coalesce(days, 0) + v_extra_days > 0
                        then round(gross / (coalesce(days, 0) + v_extra_days), 2) end,
           notes = btrim(coalesce(notes, '')
                         || ' - PAID BEFORE APPROVAL ' || to_char(v_today, 'MM/DD/YYYY') || ' by ' || v_actor
                         || ': ' || array_length(v_ids, 1) || ' unapproved day(s) ' || v_dates
                         || ' ' || to_char(v_extra, 'FM$999,999,990.00') || '. Reason: ' || v_reason)
     where id = v_pay_id;

    insert into timecard_paid_before_approval
      (timecard_id, contractor_payment_id, staff_id, facility_id, work_date, pay_days, amount,
       status_when_paid, reason, paid_by, paid_by_login)
    select u.timecard_id, v_pay_id, p_staff_id, u.facility_id, u.work_date, u.pay_days, u.amount,
           'pending', v_reason, public.effective_actor_uuid(auth.uid()), auth.uid()
      from public.unapproved_payable_days(p_staff_id, p_llc_id, p_period_start, p_period_end) u
     where u.timecard_id = any(v_ids);

    if exists (select 1 from timecard t
                where t.id = any(v_ids)
                  and (t.contractor_payment_id is distinct from v_pay_id or t.status <> 'pending')) then
      raise exception 'An unapproved day was not linked to this payment; nothing was changed.';
    end if;

    v_result := v_res || jsonb_build_object(
      'dry_run', p_dry_run,
      'action', case when p_dry_run then 'would record' else 'recorded' end,
      'paid_before_approval', true,
      'unapproved_days', v_extra_days,
      'unapproved_amount', v_extra,
      'unapproved_lines', coalesce(v_lines, '[]'::jsonb),
      'approved_gross', coalesce(p_gross, 0),
      'actor', v_actor);

    if p_dry_run then
      raise exception using errcode = 'PAYUI', message = 'dry_run_rollback';
    end if;
  exception
    when sqlstate 'PAYUI' then
      null;
    when sqlstate 'PAYNO' then
      return jsonb_build_object('ok', false, 'error', v_refuse);
  end;

  return v_result;
end $$;

revoke all on function public.record_contractor_payment_with_unapproved(
  uuid, text, date, date, date, text, text, uuid, numeric, uuid[], text, boolean, uuid[], uuid, numeric, text, text, boolean)
  from public, anon;
grant execute on function public.record_contractor_payment_with_unapproved(
  uuid, text, date, date, date, text, text, uuid, numeric, uuid[], text, boolean, uuid[], uuid, numeric, text, text, boolean)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Triggers: approve -> lands at paid; reject -> critical alert; payment voided -> flag closed.
-- ---------------------------------------------------------------------------
create or replace function public.tg_timecard_paid_before_approval_status()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_flag  timecard_paid_before_approval%rowtype;
  v_name  text;
  v_home  text;
begin
  select * into v_flag
    from timecard_paid_before_approval f
   where f.timecard_id = NEW.id and f.voided_at is null
     and exists (select 1 from contractor_payment cp where cp.id = f.contractor_payment_id and cp.status <> 'voided');
  if not found then
    return NEW;
  end if;

  if NEW.status = 'approved' then
    -- It was already paid: 'approved' would make it payable a second time.
    NEW.status := 'paid';
    update timecard_paid_before_approval set approved_at = now(), rejected_at = null where id = v_flag.id;
  elsif NEW.status = 'rejected' then
    update timecard_paid_before_approval set rejected_at = now() where id = v_flag.id;
    select nullif(btrim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), '') into v_name
      from staff s where s.id = NEW.staff_id;
    select f.name into v_home from facility f where f.id = NEW.facility_id;
    insert into system_alert
      (alert_type, alert_domain, severity, assigned_role, notify_roles, facility_id, triggered_at,
       triggered_by_action, escalation_status, context_key, title, description, action_url,
       source_entity_type, source_entity_id, promotable)
    values
      ('paid_before_approval_rejected', 'finance', 'critical', 'executive_director',
       array['executive_director', 'app_manager', 'office_manager'], NEW.facility_id, now(),
       'timecard_rejected_after_paid', 'none',
       'paid_before_approval_rejected:' || NEW.id::text,
       'PAID, then REJECTED: ' || coalesce(v_name, 'a worker') || ' ' || to_char(NEW.work_date, 'MM/DD/YYYY'),
       coalesce(v_name, 'A worker') || '''s time report for ' || to_char(NEW.work_date, 'MM/DD/YYYY')
         || coalesce(' at ' || v_home, '') || ' was paid ' || to_char(v_flag.amount, 'FM$999,999,990.00')
         || ' before it was approved, and has now been rejected. Review the payment. Nothing was voided or changed automatically.',
       '/payments', 'timecard', NEW.id::text, false)
    on conflict (context_key) where resolved_at is null do nothing;
  end if;
  return NEW;
end $$;

revoke all on function public.tg_timecard_paid_before_approval_status() from public, anon, authenticated;

create or replace trigger trg_timecard_pba_status
  before update of status on public.timecard
  for each row
  when (new.status is distinct from old.status and new.status in ('approved', 'rejected'))
  execute function public.tg_timecard_paid_before_approval_status();

create or replace function public.tg_contractor_payment_pba_voided()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  update timecard_paid_before_approval
     set voided_at = now()
   where contractor_payment_id = NEW.id and voided_at is null;
  -- A day still waiting on approval is unpaid again: release it from the voided payment.
  update timecard t set contractor_payment_id = null
   where t.contractor_payment_id = NEW.id and t.status in ('pending', 'rejected');
  update system_alert sa
     set resolved_at = now(), resolved_notes = 'The payment was voided, so the day is unpaid again.'
   where sa.resolved_at is null and sa.alert_type = 'paid_before_approval_rejected'
     and sa.source_entity_type = 'timecard'
     and sa.source_entity_id in (select f.timecard_id::text from timecard_paid_before_approval f
                                  where f.contractor_payment_id = NEW.id);
  return NEW;
end $$;

revoke all on function public.tg_contractor_payment_pba_voided() from public, anon, authenticated;

create or replace trigger trg_contractor_payment_pba_voided
  after update of status on public.contractor_payment
  for each row
  when (new.status = 'voided' and old.status is distinct from 'voided')
  execute function public.tg_contractor_payment_pba_voided();

-- ---------------------------------------------------------------------------
-- Reads for the screens.
-- ---------------------------------------------------------------------------
-- Approval queue label. Any signed-in login may ask about the days on its own screen; the amount and
-- the typed reason come back only for the payout seats.
create or replace function public.get_paid_before_approval_flags(p_timecard_ids uuid[])
returns table (timecard_id uuid, contractor_payment_id uuid, paid_at timestamptz,
               approved_at timestamptz, rejected_at timestamptz, voided_at timestamptz,
               amount numeric, reason text)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_seat boolean;
begin
  if auth.uid() is null then
    return;
  end if;
  if coalesce(array_length(p_timecard_ids, 1), 0) > 1000 then
    raise exception 'Too many time reports in one request';
  end if;
  v_seat := public.can_run_payout();
  return query
    select f.timecard_id, f.contractor_payment_id, f.paid_at, f.approved_at, f.rejected_at, f.voided_at,
           case when v_seat then f.amount end, case when v_seat then f.reason end
      from timecard_paid_before_approval f
     where f.timecard_id = any(coalesce(p_timecard_ids, '{}')) and f.voided_at is null;
end $$;

revoke all on function public.get_paid_before_approval_flags(uuid[]) from public, anon;
grant execute on function public.get_paid_before_approval_flags(uuid[]) to authenticated, service_role;

-- Payments list badge.
create or replace function public.get_paid_before_approval_payment_ids()
returns uuid[]
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if not public.can_run_payout() then
    return '{}';
  end if;
  return coalesce((select array_agg(distinct f.contractor_payment_id)
                     from timecard_paid_before_approval f
                    where f.voided_at is null), '{}');
end $$;

revoke all on function public.get_paid_before_approval_payment_ids() from public, anon;
grant execute on function public.get_paid_before_approval_payment_ids() to authenticated, service_role;

notify pgrst, 'reload schema';
