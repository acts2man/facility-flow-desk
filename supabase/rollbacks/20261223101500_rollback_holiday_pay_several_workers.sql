-- Rollback for 20261223101500_holiday_pay_several_workers.sql (run by hand only if the owner asks).
-- Puts back the one-worker bodies from 20261223050000, then removes the two helper functions, the CHECK and the
-- two columns. It REFUSES while any request carries extra workers: the one-worker engine would take back their unpaid
-- premiums on the next time-report change, and dropping the columns would lose who was approved at what total.
-- Clear or re-file those requests first.
begin;
do $$ begin
  if exists (select 1 from public.task where approval_pay_staff_ids is not null) then
    raise exception 'Rollback refused: % request(s) still list extra workers.',
      (select count(*) from public.task where approval_pay_staff_ids is not null);
  end if;
end $$;
create or replace function public.approval_pay_rate_sync(p_task_id uuid, p_timecard_id uuid default null, p_dry_run boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t record; tc record; app record;
  v_live boolean; v_match boolean; v_approver_ok boolean; v_usual numeric; v_type text; v_llc text;
  v_ps date; v_pe date; v_days numeric; v_amount numeric; v_status text; v_adj uuid;
  v_name text; v_rows jsonb := '[]'::jsonb; v_action text;
begin
  select * into t from public.task where id = p_task_id;
  if t.id is null or t.approval_day_rate is null or t.regarding_staff_id is null then
    return jsonb_build_object('ok', true, 'rows', v_rows);
  end if;
  v_approver_ok := public.approval_pay_decided_ok(t.id, t.approved_by);
  v_live := t.task_type = 'approval_request' and t.status = 'approved' and t.approved_by is not null;

  -- The worker's time reports on the request's dates, plus any time report this request already touched (a report
  -- moved to another day or person must have its adjustment taken back).
  for tc in
    select c.* from public.timecard c
     where (p_timecard_id is null or c.id = p_timecard_id)
       and ((c.staff_id = t.regarding_staff_id and c.work_date = any (t.approval_pay_dates))
            or exists (select 1 from public.approval_pay_application a where a.timecard_id = c.id and a.task_id = t.id))
     order by c.work_date, c.id
  loop
    select * into app from public.approval_pay_application where timecard_id = tc.id;
    v_action := 'none';
    v_match := tc.staff_id = t.regarding_staff_id and tc.work_date = any (t.approval_pay_dates);

    -- Another request already owns this time report: never a second payment for one day.
    if app.id is not null and app.task_id <> t.id then
      if app.status = 'applied' or app.status = 'paid_needs_review' then
        v_rows := v_rows || jsonb_build_object('timecard_id', tc.id, 'work_date', tc.work_date, 'action', 'covered_by_other_request');
        continue;
      end if;
    end if;

    if v_live and v_match and tc.status in ('approved', 'paid') then
      -- Serialise every request touching this worker-day, so two approvals at the same moment cannot both pay it.
      perform pg_advisory_xact_lock(hashtextextended('approval_pay:' || tc.staff_id::text || ':' || tc.work_date::text, 0));
      select * into app from public.approval_pay_application where timecard_id = tc.id for update;
      if app.id is not null and app.task_id <> t.id and app.status in ('applied', 'paid_needs_review') then
        v_rows := v_rows || jsonb_build_object('timecard_id', tc.id, 'work_date', tc.work_date, 'action', 'covered_by_other_request');
        continue;
      end if;
      -- One premium per worker per day: a second time report on the same date (two homes, a split shift) gets none.
      if exists (select 1 from public.approval_pay_application o
                  where o.staff_id = tc.staff_id and o.work_date = tc.work_date
                    and o.timecard_id is distinct from tc.id and o.status in ('applied', 'paid_needs_review')) then
        v_rows := v_rows || jsonb_build_object('timecard_id', tc.id, 'work_date', tc.work_date, 'action', 'covered_by_other_request');
        continue;
      end if;
      -- At most two days per time report (a double shift). Time reports are writable by more seats than payroll, so a
      -- larger pay_days must not turn into a larger premium without a person looking.
      v_days := least(greatest(coalesce(tc.pay_days, 1), 0), 2);
      select f.llc_id into v_llc from public.facility f where f.id = tc.facility_id;
      select r.pay_rate into v_usual from public.payout_rate_at_home() r
       where r.staff_id = tc.staff_id and r.facility_id = tc.facility_id;
      select r.pay_rate_type into v_type from public.payout_rate_type_at_home() r
       where r.staff_id = tc.staff_id and r.facility_id = tc.facility_id;
      v_amount := null;
      if not v_approver_ok then v_status := 'not_executive';
      elsif v_llc is null then v_status := 'no_company';
      elsif lower(coalesce(v_type, 'daily')) = 'hourly' then v_status := 'hourly_rate';
      elsif v_usual is null or v_usual <= 0 then v_status := 'no_usual_rate';
      elsif t.approval_day_rate <= v_usual then v_status := 'no_difference';
      else
        v_status := 'applied';
        v_amount := round((t.approval_day_rate - v_usual) * v_days, 2);
      end if;
      v_action := v_status;

      -- Already applied by this request: keep it when it is paid, or when nothing it was computed from changed.
      -- An UNPAID one whose amount or company no longer matches (pay days, home, rate) is taken back and redone.
      if app.id is not null and app.task_id = t.id and app.status in ('applied', 'paid_needs_review') then
        perform 1 from public.staff_payroll_adjustment x where x.id = app.adjustment_id for update;
        if exists (select 1 from public.staff_payroll_adjustment x where x.id = app.adjustment_id and x.applied) then
          -- Already paid. If what it was computed from changed, flag it; never a second payment.
          if not p_dry_run and (v_status <> 'applied' or app.amount is distinct from v_amount or app.llc_id is distinct from v_llc) then
            update public.approval_pay_application
               set status = 'paid_needs_review', updated_at = now(),
                   note = 'Already paid, then the time report changed (pay days, home or rate). Review by hand.'
             where id = app.id and status <> 'paid_needs_review';
          elsif not p_dry_run and app.status = 'paid_needs_review' then
            update public.approval_pay_application set status = 'applied', note = null, updated_at = now() where id = app.id;
          end if;
          v_rows := v_rows || jsonb_build_object('timecard_id', tc.id, 'work_date', tc.work_date, 'action', 'already_applied',
                                                 'amount', app.amount);
          continue;
        elsif app.status = 'applied' and v_status = 'applied' and app.amount = v_amount and app.llc_id is not distinct from v_llc then
          v_rows := v_rows || jsonb_build_object('timecard_id', tc.id, 'work_date', tc.work_date, 'action', 'already_applied',
                                                 'amount', app.amount);
          continue;
        end if;
        v_action := 'recomputed_' || v_status;
        if not p_dry_run then
          delete from public.staff_payroll_adjustment x where x.id = app.adjustment_id and not x.applied;
        end if;
      end if;

      if not p_dry_run then
        v_adj := null;
        if v_status = 'applied' then
          select pp.period_start, pp.period_end into v_ps, v_pe from public.get_pay_period(tc.work_date) pp;
          select coalesce(nullif(btrim(up.display_name), ''), nullif(btrim(concat_ws(' ', up.first_name, up.last_name)), ''), 'Leadership')
            into v_name from public.user_profile up where up.id = public.effective_actor_uuid(t.approved_by);
          insert into public.staff_payroll_adjustment
            (staff_id, llc_id, adjustment_type, amount, description, period_start, period_end, applied, approved_by, service_date)
          values
            (tc.staff_id, v_llc, 'addition', v_amount,
             'Holiday / special day pay - approved request for ' || to_char(tc.work_date, 'MM/DD/YYYY')
               || ' (approval ' || left(t.id::text, 8) || ')',
             v_ps, v_pe, false, coalesce(v_name, 'Leadership'), tc.work_date)
          returning id into v_adj;
        end if;
        if app.id is null then
          insert into public.approval_pay_application
            (task_id, timecard_id, staff_id, work_date, facility_id, llc_id, approved_rate, usual_rate, pay_days, amount, adjustment_id, status)
          values (t.id, tc.id, tc.staff_id, tc.work_date, tc.facility_id, v_llc, t.approval_day_rate, v_usual, v_days, v_amount, v_adj, v_status);
        else
          update public.approval_pay_application
             set task_id = t.id, facility_id = tc.facility_id, llc_id = v_llc, approved_rate = t.approval_day_rate,
                 usual_rate = v_usual, pay_days = v_days, amount = v_amount, adjustment_id = v_adj, status = v_status,
                 note = null, updated_at = now()
           where id = app.id;
        end if;
      end if;
    elsif app.id is not null and app.task_id = t.id and app.status in ('applied', 'paid_needs_review') then
      -- The request or the time report is no longer approved: take back an adjustment that has not been paid. A paid
      -- one stays and is flagged; if its payout run is later discarded (applied goes back to false) the next sync
      -- takes it back.
      if exists (select 1 from public.staff_payroll_adjustment a where a.id = app.adjustment_id and a.applied) then
        v_action := 'paid_needs_review';
        if not p_dry_run and app.status <> 'paid_needs_review' then
          update public.approval_pay_application
             set status = 'paid_needs_review', updated_at = now(),
                 note = 'Already paid, then the time report or the request stopped being approved. Review by hand.'
           where id = app.id;
        end if;
      else
        v_action := 'reversed';
        if not p_dry_run then
          delete from public.staff_payroll_adjustment a where a.id = app.adjustment_id and not a.applied;
          update public.approval_pay_application
             set status = 'reversed', adjustment_id = null, updated_at = now(),
                 note = 'Taken back before payout: the time report or the request stopped being approved.'
           where id = app.id;
        end if;
      end if;
    else
      v_action := case when tc.status in ('approved','paid') then 'waiting_for_request' else 'waiting_for_time_report' end;
    end if;
    v_rows := v_rows || jsonb_build_object('timecard_id', tc.id, 'work_date', tc.work_date, 'action', v_action, 'amount', v_amount);
  end loop;
  return jsonb_build_object('ok', true, 'rows', v_rows);
end; $$;

create or replace function public.approval_pay_rate_on_timecard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  begin
    for r in
      select t.id from public.task t
       where t.task_type = 'approval_request' and t.approval_day_rate is not null
         and t.regarding_staff_id = new.staff_id and new.work_date = any (t.approval_pay_dates)
      union
      select a.task_id from public.approval_pay_application a where a.timecard_id = new.id
    loop
      perform public.approval_pay_rate_sync(r.id, new.id);
    end loop;
  exception when others then
    raise warning 'approval_pay_rate_sync(timecard %) failed: %', new.id, sqlerrm;
  end;
  return null;
end; $$;

create or replace function public.task_approval_day_pay_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('postgres', 'service_role', 'supabase_admin') then return new; end if;
  if tg_op = 'INSERT' then
    if new.approval_day_rate is not null and (new.status = 'approved' or new.approved_by is not null) then
      raise exception 'A pay request cannot be created already approved.' using errcode = '42501';
    end if;
    return new;
  end if;
  if old.approval_day_rate is null and new.approval_day_rate is null then return new; end if;
  if (new.approval_day_rate is distinct from old.approval_day_rate
      or new.approval_pay_dates is distinct from old.approval_pay_dates
      or new.regarding_staff_id is distinct from old.regarding_staff_id)
     and (old.approved_by is not null or old.status = 'approved' or new.status = 'approved') then
    raise exception 'An approved pay request cannot be changed. File a new request.' using errcode = '42501';
  end if;
  -- Taking an approval back (any move away from 'approved') is a decision too: an executive only.
  if old.status = 'approved' and new.status is distinct from 'approved'
     and not public.approval_pay_approver_ok(auth.uid()) then
    raise exception 'Only an executive can reopen or cancel an approved pay request.' using errcode = '42501';
  end if;
  if new.status = 'approved'
     and (old.status is distinct from 'approved' or new.approved_by is distinct from old.approved_by)
     and (new.approved_by is null or new.approved_by is distinct from auth.uid()) then
    raise exception 'Only the person approving can record the approval.' using errcode = '42501';
  end if;
  return new;
end; $$;

create or replace function public.approval_pay_rate_preview(p_task_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare t record; v_pay boolean; v_out jsonb := '[]'::jsonb; d date; tc record; app record;
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  select * into t from public.task where id = p_task_id;
  if t.id is null or t.approval_day_rate is null then return jsonb_build_object('ok', false, 'error', 'Not a day-pay request.'); end if;
  if not (public.can_see_task(t.assigned_to, t.assigned_by, t.reviewer_id, t.requested_approver_id, t.escalated_to)
          or (public.approval_is_money(t.approval_category, t.approval_amount) and public.can_view_money_approvals())
          or public.can_run_payout()) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  v_pay := public.can_run_payout();
  -- An Administrator Overseer has no read on time reports (owner rule 2026-12-04): request-level answer only.
  if public.overseer_lock_applies() then
    return jsonb_build_object('ok', true, 'approved', t.status = 'approved', 'hidden', true, 'dates', '[]'::jsonb);
  end if;
  foreach d in array t.approval_pay_dates loop
    select c.id, c.status, c.facility_id into tc from public.timecard c
     where c.staff_id = t.regarding_staff_id and c.work_date = d
     order by (c.status in ('approved','paid')) desc, c.created_at desc limit 1;
    select a.* into app from public.approval_pay_application a where a.timecard_id = tc.id;
    v_out := v_out || jsonb_build_object(
      'work_date', d,
      'timecard_id', tc.id,
      'timecard_status', tc.status,
      'status', case
                  when tc.id is null then 'no_time_report'
                  when app.id is not null and app.task_id <> t.id and app.status in ('applied','paid_needs_review') then 'covered_by_other_request'
                  when app.id is not null and app.task_id = t.id then app.status
                  when t.status <> 'approved' then 'waiting_for_approval'
                  when tc.status not in ('approved','paid') then 'waiting_for_time_report'
                  else 'not_applied_yet' end,
      'paid', case when app.adjustment_id is not null then
                (select a.applied from public.staff_payroll_adjustment a where a.id = app.adjustment_id) end,
      'amount', case when v_pay and app.task_id = t.id then app.amount end,
      'usual_rate', case when v_pay and app.task_id = t.id then app.usual_rate end);
    tc := null; app := null;
  end loop;
  return jsonb_build_object('ok', true, 'approved', t.status = 'approved',
                            'approver_is_executive', public.approval_pay_decided_ok(t.id, t.approved_by),
                            'day_rate', case when v_pay then t.approval_day_rate end,
                            'dates', v_out);
end; $$;

alter table public.task drop constraint if exists task_approval_pay_workers_check;
drop function if exists public.approval_pay_rate_for(uuid, uuid, numeric, uuid[], numeric[]);
drop function if exists public.approval_pay_workers(uuid, uuid[]);
alter table public.task drop column if exists approval_pay_staff_rates, drop column if exists approval_pay_staff_ids;
commit;
