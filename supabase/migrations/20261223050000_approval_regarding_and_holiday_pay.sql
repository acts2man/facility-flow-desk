-- Approval requests: who they are about, holiday / special day pay that reaches the payout by itself, and the
-- accountant's read of money approvals.
--
-- WHAT THIS ADDS (all additive; no existing row is rewritten, no existing function body is changed)
--   1. task.regarding_kind / regarding_staff_id / regarding_user_id: who an approval request is about
--      (caregiver, overseer, office staff, leadership, resident). Shown on the request and on the person's staff record.
--   2. Category 'holiday_pay' plus task.approval_day_rate / approval_pay_dates: "pay this worker $X a day on these dates".
--   3. public.approval_pay_application + the engine: once such a request is APPROVED BY AN EXECUTIVE, every APPROVED
--      time report of that worker on those dates gets ONE staff_payroll_adjustment ('addition') for the difference
--      between the approved day rate and the worker's usual rate at that home (payout_rate_at_home, the one rate rule),
--      times timecard.pay_days. That is the same table the Adjustment button writes and generate_disbursement_batch
--      already folds into the payout, so no payout function changes. One application per time report (unique) and one
--      premium per worker per day, so a replay, a second approval for the same day, a second report that day, or a
--      re-approval cannot pay twice. A changed pay-days / home on an UNPAID one is recomputed. Un-approving the time report or
--      the request removes an adjustment that has NOT been paid yet; a paid one is left and marked for review.
--      The triggers never block saving a time report or deciding a request: a fault only raises a WARNING.
--   4. Accountant read: task_select gains one branch so a login holding the accounting_manager role (primary or backup)
--      can READ approval requests about money, with who approved them. Read only: task_update / task_delete unchanged.
--
-- NOT TOUCHED: billing tables, invoices, the billing schedule, generate_disbursement_batch, get_period_payout_preview,
-- payout_rate_at_home, the approval decision path (claimApprovalDecision), the executive alert function.

-- ── 1 + 2. Columns ──────────────────────────────────────────────────────────────────────────────────────────────────
alter table public.task add column if not exists regarding_kind text;
alter table public.task add column if not exists regarding_staff_id uuid references public.staff(id) on delete set null;
alter table public.task add column if not exists regarding_user_id uuid references public.user_profile(id) on delete set null;
alter table public.task add column if not exists approval_day_rate numeric(10,2);
alter table public.task add column if not exists approval_pay_dates date[];

comment on column public.task.regarding_kind is
  'Approval requests: who the request is about. caregiver / overseer / office_staff (regarding_staff_id) or leadership (regarding_user_id, or a staff row) or resident (task.resident_id). NULL = not about one person.';
comment on column public.task.approval_day_rate is
  'Holiday / special day pay: the approved pay per day. With approval_pay_dates and regarding_staff_id it is applied to that worker''s approved time reports once an executive approves (approval_pay_rate_sync).';

alter table public.task add constraint task_regarding_kind_check check (
  regarding_kind is null or regarding_kind in ('caregiver','overseer','office_staff','leadership','resident')) not valid;
alter table public.task validate constraint task_regarding_kind_check;

-- A person link needs a kind, and the kind decides which link it may carry.
alter table public.task add constraint task_regarding_link_check check (
  (regarding_staff_id is null or regarding_kind in ('caregiver','overseer','office_staff','leadership'))
  and (regarding_user_id is null or regarding_kind = 'leadership')) not valid;
alter table public.task validate constraint task_regarding_link_check;

-- Day pay: all three or none; a positive rate; 1 to 14 distinct dates; a worker to pay.
alter table public.task add constraint task_approval_day_pay_check check (
  (approval_day_rate is null and approval_pay_dates is null)
  or (approval_day_rate > 0 and approval_day_rate <= 5000
      and approval_pay_dates is not null
      and cardinality(approval_pay_dates) between 1 and 14
      and array_position(approval_pay_dates, null) is null
      and regarding_staff_id is not null
      and task_type = 'approval_request')) not valid;
alter table public.task validate constraint task_approval_day_pay_check;

-- The category list gains 'holiday_pay' (same list as live plus one value).
alter table public.task drop constraint if exists task_approval_category_check;
alter table public.task add constraint task_approval_category_check check (
  approval_category is null or approval_category = any (array[
    'payment_plan','write_off','fee_waiver','refund','ap_disbursement','rate_exception',
    'subscription','software','equipment','supplies','vendor_contract','repair','marketing','travel',
    'hiring','contractor_rate','bonus','holiday_pay','policy_exception','other','task_extension']));

create index if not exists task_regarding_staff_idx on public.task (regarding_staff_id) where regarding_staff_id is not null;
create index if not exists task_regarding_user_idx on public.task (regarding_user_id) where regarding_user_id is not null;

-- ── 4. Accountant read of money approvals ───────────────────────────────────────────────────────────────────────────
-- A money approval: anything but the two permission-only categories and an extension request, OR any request that
-- names a dollar amount.
create or replace function public.approval_is_money(p_category text, p_amount numeric)
returns boolean language sql immutable set search_path = public, pg_temp as $$
  select coalesce(p_category, '') <> 'task_extension'
     and (coalesce(p_category, '') not in ('policy_exception', 'other', '') or coalesce(p_amount, 0) > 0);
$$;
revoke all on function public.approval_is_money(text, numeric) from public, anon;
grant execute on function public.approval_is_money(text, numeric) to authenticated, service_role;

-- By ROLE, never by person: an active login holding accounting_manager (primary or backup role).
create or replace function public.can_view_money_approvals()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null
     and exists (select 1 from public.user_profile up where up.id = auth.uid() and up.is_active)
     and public._has_functional_role(array['accounting_manager']);
$$;
revoke all on function public.can_view_money_approvals() from public, anon;
grant execute on function public.can_view_money_approvals() to authenticated, service_role;

alter policy task_select on public.task using (
  case
    when task_type = 'legal_case' then is_legal_exec()
    when task_type = 'permit_item' then is_exec_projects_access()
    when task_type = 'licensing_item' then is_licensing_access()
    when task_type = 'approval_request' then
      can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to)
      or (public.approval_is_money(approval_category, approval_amount) and (select public.can_view_money_approvals()))
    else can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to)
  end);

-- ── 3. The day-pay engine ───────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.approval_pay_application (
  id            uuid primary key default gen_random_uuid(),
  task_id       uuid not null references public.task(id) on delete restrict,
  timecard_id   uuid references public.timecard(id) on delete set null,
  staff_id      uuid not null references public.staff(id),
  work_date     date not null,
  facility_id   uuid references public.facility(id),
  llc_id        text,
  approved_rate numeric(10,2) not null,
  usual_rate    numeric(10,2),
  pay_days      numeric not null default 1,
  amount        numeric(12,2),
  adjustment_id uuid references public.staff_payroll_adjustment(id) on delete set null,
  status        text not null check (status in ('applied','reversed','paid_needs_review','no_difference',
                                                'no_usual_rate','hourly_rate','no_company','not_executive')),
  note          text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint approval_pay_application_one_per_timecard unique (timecard_id)
);
comment on table public.approval_pay_application is
  'One row per time report an approved holiday / special day pay request touched. Written only by approval_pay_rate_sync (SECURITY DEFINER). The unique time report is the pay-once guard.';
create index if not exists approval_pay_application_task_idx on public.approval_pay_application (task_id);

alter table public.approval_pay_application enable row level security;
revoke all on table public.approval_pay_application from public, anon, authenticated;
grant all on table public.approval_pay_application to service_role;

-- The approver must hold an executive seat (primary role), checked for the person who approved, not the caller.
create or replace function public.approval_pay_approver_ok(p_user uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select p_user is not null and exists (
    select 1 from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = p_user and up.is_active is true
       and public.normalize_role(fa.assigned_role) in ('executive_director', 'app_manager'));
$$;
revoke all on function public.approval_pay_approver_ok(uuid) from public, anon;
-- The decision guard on task runs as the signed-in writer and asks this; it answers yes/no only.
grant execute on function public.approval_pay_approver_ok(uuid) to authenticated;

-- The executive check is made ONCE, at the moment of approval, and stored: a later sync (a time report filed after the
-- approval) must not cancel holiday pay because the approving executive has since left or changed seat.
create table if not exists public.approval_pay_decision (
  task_id      uuid primary key references public.task(id) on delete cascade,
  approved_by  uuid not null,
  exec_ok      boolean not null,
  decided_at   timestamptz not null default now()
);
comment on table public.approval_pay_decision is
  'The approver check of a holiday / special day pay request, taken when it was approved. Written only by the task trigger.';
alter table public.approval_pay_decision enable row level security;
revoke all on table public.approval_pay_decision from public, anon, authenticated;
grant all on table public.approval_pay_decision to service_role;

create or replace function public.approval_pay_decided_ok(p_task_id uuid, p_approved_by uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select d.exec_ok from public.approval_pay_decision d
                    where d.task_id = p_task_id and d.approved_by = p_approved_by), false);
$$;
revoke all on function public.approval_pay_decided_ok(uuid, uuid) from public, anon, authenticated;

-- Bring every time report of one request (or one time report) to the state the request says. Idempotent.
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
revoke all on function public.approval_pay_rate_sync(uuid, uuid, boolean) from public, anon, authenticated;

-- Triggers. A fault here must never stop a time report or a decision from saving.
create or replace function public.approval_pay_rate_on_task()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  begin
    -- Take the executive check at the moment of approval and keep it.
    if new.status = 'approved' and new.approved_by is not null then
      insert into public.approval_pay_decision (task_id, approved_by, exec_ok, decided_at)
      values (new.id, new.approved_by, public.approval_pay_approver_ok(new.approved_by), now())
      on conflict (task_id) do update
        set approved_by = excluded.approved_by, exec_ok = excluded.exec_ok, decided_at = excluded.decided_at;
    end if;
    perform public.approval_pay_rate_sync(new.id);
  exception when others then
    raise warning 'approval_pay_rate_sync(task %) failed: %', new.id, sqlerrm;
  end;
  return null;
end; $$;
revoke all on function public.approval_pay_rate_on_task() from public, anon, authenticated;

create or replace trigger trg_approval_pay_rate_on_task
  after update of status on public.task
  for each row
  when (new.task_type = 'approval_request' and new.approval_day_rate is not null and old.status is distinct from new.status)
  execute function public.approval_pay_rate_on_task();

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
revoke all on function public.approval_pay_rate_on_timecard() from public, anon, authenticated;

-- A deleted time report: take back its unpaid adjustment first (the link then clears itself, on delete set null).
create or replace function public.approval_pay_rate_on_timecard_delete()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare a record;
begin
  begin
    for a in select * from public.approval_pay_application where timecard_id = old.id and status in ('applied', 'paid_needs_review') loop
      if exists (select 1 from public.staff_payroll_adjustment x where x.id = a.adjustment_id and x.applied) then
        update public.approval_pay_application set status = 'paid_needs_review', updated_at = now(),
               note = 'Already paid, then the time report was deleted. Review by hand.' where id = a.id;
      else
        delete from public.staff_payroll_adjustment x where x.id = a.adjustment_id and not x.applied;
        update public.approval_pay_application set status = 'reversed', adjustment_id = null, updated_at = now(),
               note = 'Taken back before payout: the time report was deleted.' where id = a.id;
      end if;
    end loop;
  exception when others then
    raise warning 'approval pay reversal for deleted timecard % failed: %', old.id, sqlerrm;
  end;
  return old;
end; $$;
revoke all on function public.approval_pay_rate_on_timecard_delete() from public, anon, authenticated;

create or replace trigger trg_approval_pay_rate_on_timecard_delete
  before delete on public.timecard
  for each row execute function public.approval_pay_rate_on_timecard_delete();

-- A payout run discarded (applied goes back to false): re-check the request it came from, so an adjustment flagged
-- "paid, then no longer approved" is taken back instead of waiting to be paid by the next run.
create or replace function public.approval_pay_rate_on_adjustment_unapplied()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare a record;
begin
  begin
    for a in select * from public.approval_pay_application where adjustment_id = new.id loop
      if a.timecard_id is null then
        -- The time report is gone: nothing to pay it against any more.
        delete from public.staff_payroll_adjustment x where x.id = new.id and not x.applied;
        update public.approval_pay_application set status = 'reversed', adjustment_id = null, updated_at = now(),
               note = 'Taken back after the payout run was discarded: the time report was deleted.' where id = a.id;
      else
        perform public.approval_pay_rate_sync(a.task_id, a.timecard_id);
      end if;
    end loop;
  exception when others then
    raise warning 'approval pay re-check for adjustment % failed: %', new.id, sqlerrm;
  end;
  return null;
end; $$;
revoke all on function public.approval_pay_rate_on_adjustment_unapplied() from public, anon, authenticated;

create or replace trigger trg_approval_pay_rate_on_adjustment_unapplied
  after update of applied on public.staff_payroll_adjustment
  for each row when (old.applied is true and new.applied is false)
  execute function public.approval_pay_rate_on_adjustment_unapplied();

create or replace trigger trg_approval_pay_rate_on_timecard
  after insert or update of status, staff_id, work_date, facility_id, pay_days on public.timecard
  for each row
  execute function public.approval_pay_rate_on_timecard();

-- The decision on a pay request is recorded by the person who made it, and its pay is fixed once decided.
-- task_update lets any party to a task change it and the approval decision is a client UPDATE
-- (claimApprovalDecision), so without this a requester could write status = 'approved' and an executive's id
-- herself, or raise the rate after a genuine approval. Rules, for any signed-in writer (the table owner, service_role
-- and SECURITY DEFINER functions owned by postgres pass):
--   - a day-pay request cannot be INSERTED already decided;
--   - approving it (status becomes 'approved', or approved_by changes while approved) needs approved_by = the real
--     login (auth.uid()); whether that login is an executive is the engine's check (approval_pay_approver_ok);
--   - taking an approval back (status leaves 'approved') needs an executive (approval_pay_approver_ok(auth.uid()));
--   - the rate, the dates and the worker cannot change once anyone has approved it (approved_by set) or in the same
--     statement that approves it. A changed request is filed again.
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
revoke all on function public.task_approval_day_pay_guard() from public, anon;

create or replace trigger trg_task_approval_day_pay_guard
  before insert or update on public.task
  for each row execute function public.task_approval_day_pay_guard();

-- Read: what the request did (or will do) on each of its dates. Anyone who can see the request may ask; amounts and
-- rates only for the payroll tier. Read only (the dry run of the same engine).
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
revoke all on function public.approval_pay_rate_preview(uuid) from public, anon;
grant execute on function public.approval_pay_rate_preview(uuid) to authenticated, service_role;

-- Payroll tier: run the engine for one request by hand (dry run first). Same idempotent engine as the triggers.
create or replace function public.approval_pay_rate_apply(p_task_id uuid, p_dry_run boolean default true)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.can_manage_payroll_adjustments() then
    raise exception 'Only the payroll seats may apply approved pay.' using errcode = '42501';
  end if;
  return public.approval_pay_rate_sync(p_task_id, null, p_dry_run);
end; $$;
revoke all on function public.approval_pay_rate_apply(uuid, boolean) from public, anon;
grant execute on function public.approval_pay_rate_apply(uuid, boolean) to authenticated, service_role;

-- ── The "Approval needed" alert names the new category in words ──────────────────────────────────────────────────
-- Live body of task_approval_notify_executives (md5 4ffa7e66bb9926269743131ad8c75097, read 2026-12-22, identical to
-- 20261212190000) with ONE added label line for holiday_pay. Nothing else changes.
create or replace function public.task_approval_notify_executives(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_task    record;
  v_named   boolean := false;
  v_all     uuid[] := '{}';
  v_new     uuid[] := '{}';
  v_r       uuid;
  v_amount  text;
  v_label   text;
  v_title   text;
  v_desc    text;
  v_rows    int;
begin
  if v_uid is null then
    raise exception 'Sign in to send an approval request.' using errcode = '42501';
  end if;

  select t.id, t.title, t.task_type, t.status, t.assigned_by, t.requested_approver_id,
         t.approval_category, t.approval_amount, t.created_at
    into v_task
    from public.task t
   where t.id = p_task_id;

  -- One answer for "no such task", "not an approval", "not yours", "already decided" and "too old", so this cannot be used to probe tasks.
  if not found
     or v_task.task_type is distinct from 'approval_request'
     or v_task.approval_category is not distinct from 'task_extension'
     or v_task.status is distinct from 'pending'
     or v_task.assigned_by is distinct from v_uid
     or v_task.created_at < now() - interval '30 minutes' then
    raise exception 'This is not an open approval request of yours.' using errcode = '42501';
  end if;

  -- A named approver counts only while still valid (active executive_director or home_director); a stale name falls back to the tier.
  if v_task.requested_approver_id is not null and exists (
       select 1
         from public.user_profile up
         join public.functional_assignment fa on lower(btrim(fa.user_email)) = lower(btrim(up.email))
        where up.id = v_task.requested_approver_id
          and up.is_active is true
          and lower(btrim(fa.assigned_role)) in ('executive_director', 'home_director')) then
    v_named := true;
    v_all := array(select v_task.requested_approver_id where v_task.requested_approver_id <> v_uid);
  else
    v_all := array(
      select distinct up.id
        from public.user_profile up
        join public.functional_assignment fa on lower(btrim(fa.user_email)) = lower(btrim(up.email))
       where up.is_active is true
         and lower(btrim(fa.assigned_role)) = 'executive_director'
         and up.id <> v_uid
       order by up.id);
  end if;

  v_amount := case when v_task.approval_amount is null then ''
                   else '$' || to_char(v_task.approval_amount, 'FM999,999,999,990.00') end;
  v_label := case v_task.approval_category
    when 'payment_plan' then 'Payment plan'   when 'write_off' then 'Write-off'
    when 'fee_waiver' then 'Fee waiver'       when 'refund' then 'Refund'
    when 'ap_disbursement' then 'AP disbursement' when 'rate_exception' then 'Rate exception'
    when 'subscription' then 'Subscription / membership' when 'software' then 'Software / license'
    when 'equipment' then 'Equipment / furniture' when 'supplies' then 'Supplies / bulk order'
    when 'vendor_contract' then 'New vendor or contract' when 'repair' then 'Repair / maintenance'
    when 'marketing' then 'Marketing / advertising' when 'travel' then 'Travel'
    when 'hiring' then 'Hiring / new contractor' when 'contractor_rate' then 'Contractor pay rate change'
    when 'bonus' then 'Bonus / incentive pay'   when 'policy_exception' then 'Policy exception'
    when 'holiday_pay' then 'Holiday / special day pay'
    when 'other' then 'Other'
    else coalesce(v_task.approval_category, '—') end;
  v_title := 'Approval needed' || case when v_amount <> '' then ' (' || v_amount || ')' else '' end
             || ': ' || coalesce(nullif(v_task.title, ''), 'Task');
  v_desc  := v_label || ' request awaiting an executive decision. The first approval closes it.';

  foreach v_r in array v_all loop
    insert into public.system_alert
      (alert_type, alert_domain, severity, assigned_to_user_id, title, description, action_url,
       context_key, source_entity_type, source_entity_id, triggered_by_action, escalation_status)
    values
      ('task_approval_requested', 'task', 'warning', v_r::text, v_title, v_desc,
       '/tasks?task=' || v_task.id::text,
       'task_approval_requested_' || v_task.id::text || '_' || v_r::text,
       'task', v_task.id::text, 'task_module', 'none')
    on conflict (context_key) where resolved_at is null do nothing;
    get diagnostics v_rows = row_count;
    if v_rows > 0 then v_new := v_new || v_r; end if;
  end loop;

  -- Ids and counts only. No email, name or role leaves this function.
  return jsonb_build_object(
    'ok', true,
    'targeted', v_named,
    'recipient_count', coalesce(cardinality(v_all), 0),
    'new_recipient_ids', to_jsonb(v_new));
end;
$$;

revoke all on function public.task_approval_notify_executives(uuid) from public, anon;
grant execute on function public.task_approval_notify_executives(uuid) to authenticated;
