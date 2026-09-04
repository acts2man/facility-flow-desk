-- ============================================================================
-- 'paid_without_payment_record': a BACKLOG, raised as ONE standing task.
-- ============================================================================
-- 2,190 timecards are marked 'paid'. contractor_payment — the ledger PR #704
-- built and PR #733's record_contractor_payment() writes — carries no payment
-- for 2,061 of those days, across 61 people and 12 companies, worth roughly
-- $361,350. Every one of them was flipped to 'paid' by hand, before the
-- Payments screen existed, and nothing was ever written down about how the
-- money actually went out. That is the backlog this detector names.
--
-- What this migration adds:
--   _unbacked_paid_timecards()      the one definition of "paid, unbacked",
--                                   read by the detector AND by the UI
--   get_unbacked_paid_timecards()   the payroll-tier reader for the
--                                   Payments -> Unreconciled tab
--   check_unbacked_paid_timecards() the daily detector: per-group alerts,
--                                   PLUS one summary alert
--   promote_alerts_to_tasks()       re-created with the summary — and ONLY the
--                                   summary — added to the allow-list
--
-- ── WHY THE PER-GROUP ALERTS ARE NOT IN THE ALLOW-LIST ──────────────────────
-- THIS IS THE POINT OF THE MIGRATION, so it is written out in full.
--
-- The per-group 'paid_without_payment_record' rows are a WORK QUEUE, not a task
-- list. They are one row per (worker, paying company, pay period) — 252 of them
-- against today's data — and they exist so an operator can see the detail: on
-- the alerts screen, grouped by type the way AlertCenter already groups every
-- detector's output, and on the Payments -> Unreconciled tab, which reads the
-- same rows through get_unbacked_paid_timecards().
--
-- Promoting them would mint 252 tasks in one morning, all assigned to the same
-- one or two people, all due the same day. The damage is not the noise itself —
-- it is what the noise lands on top of. promote_alerts_to_tasks already turns
-- 'ach_enrollment_gap' into tasks, and THOSE carry a real bank cutoff: the
-- detector writes "Submit to the bank by Sep 08" into the description, the
-- promoter parses that date into due_date, and missing it means a caregiver
-- gets a live check instead of a deposit. A duty list with a couple of dated
-- ACH tasks in it is a list somebody works. The same list with 252 undated
-- reconciliation rows dumped on top of it is a list somebody scrolls past, and
-- the ACH task with the cutoff goes down with the rest.
--
-- So the backlog gets ONE standing task pointing at the work surface, and the
-- 252 rows stay exactly where they are useful: on the alerts screen and behind
-- the tab the task links to.
--
-- ── ONE ROW, REPLACED, NEVER DUPLICATED ─────────────────────────────────────
-- The summary alert is written once and thereafter UPDATED in place. Its
-- task_id is deliberately left alone, so promote_alerts_to_tasks — which skips
-- any alert that already has one — never mints a second task, and the numbers
-- in the existing task refresh instead. The detector carries the fresh title
-- and description onto that still-open task itself, so "1,204 paid days" does
-- not sit in somebody's list for a fortnight after the count has moved.
--
-- Self-resolution closes the loop: when the backlog reaches zero the summary
-- alert resolves, and resolve_alert_tasks() (already called at the end of
-- every promoter run) cancels the task. Nobody has to remember to close it.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. What "paid, with no payment on record" actually means
-- ---------------------------------------------------------------------------
-- ONE definition, read by the detector and by the screen, so an alert and the
-- tab it links to can never disagree about the backlog.
--
-- A paid day counts as BACKED when either:
--   (a) it is named explicitly in some payment's covered_timecard_ids — the
--       exact link 20260904120000 added, written by record_contractor_payment
--       for every payment made since; any payment_type counts, because that
--       array says "this payment settled these days" outright; or
--   (b) a CONTRACTOR PAYOUT exists for the same worker at the same paying
--       company whose period contains the work date. This is the historical
--       path: all 4,007 ledger rows predate covered_timecard_ids and every one
--       of them has it NULL, so without (b) the detector would flag the entire
--       payroll history as unbacked on its first run.
--
-- (b) is restricted to payment_type = 'contractor_payout' on purpose. A
-- transportation reimbursement, a loan advance or a bonus that happens to fall
-- inside a pay period did not buy anybody's days, and treating it as if it did
-- would hide a genuinely unpaid period behind a $40 mileage cheque.
--
-- Voided payments back nothing, on either path.
create or replace function public._unbacked_paid_timecards()
returns table (
  staff_id      uuid,
  worker        text,
  llc_id        text,
  llc_name      text,
  facility_id   uuid,
  worked_at     text,
  period_start  date,
  period_end    date,
  days          numeric,
  est_amount    numeric,
  work_dates    date[],
  timecard_ids  uuid[],
  oldest_day    date
)
language sql
stable
security definer
set search_path to 'public'
as $$
with rate_at_home as (
  -- ONE row per (staff, home). Same shape as get_outstanding_payouts: a worker
  -- with two active role rows at one home would otherwise multiply their days.
  select sra.staff_id, sra.facility_id, max(sra.pay_rate) as pay_rate
    from staff_role_assignment sra
   where sra.status = 'active'
   group by sra.staff_id, sra.facility_id
),
paid as (
  select t.id,
         t.staff_id,
         t.facility_id,
         t.work_date,
         coalesce(t.pay_days, 1)::numeric                      as pay_days,
         -- The PAYING company, never the home's LLC alone. payout_llc_override
         -- is the whole reason PR #733 exists (CLAUDE.md §3.3 derives finance
         -- from the assignment chain; for staff that chain ends at the override).
         coalesce(st.payout_llc_override, f.llc_id)            as llc_id,
         coalesce(r.pay_rate, st.pay_rate, 0)::numeric         as eff_rate,
         coalesce(nullif(btrim(f.display_name), ''), f.name)   as home,
         btrim(coalesce(st.first_name, '') || ' ' || coalesce(st.last_name, '')) as worker
    from timecard t
    join facility f on f.id  = t.facility_id
    join staff st   on st.id = t.staff_id
    left join rate_at_home r on r.staff_id = t.staff_id and r.facility_id = t.facility_id
   where t.status = 'paid'
     and coalesce(t.is_time_off, false) = false
     and coalesce(t.pay_code, 'regular') = 'regular'
),
unbacked as (
  select p.*
    from paid p
   where not exists (
           select 1
             from contractor_payment cp
            where cp.staff_id       = p.staff_id
              and cp.llc_id         = p.llc_id
              and cp.payment_type   = 'contractor_payout'
              and coalesce(cp.status, 'recorded') <> 'voided'
              and cp.period_start is not null
              and cp.period_end   is not null
              and p.work_date between cp.period_start and cp.period_end)
     and not exists (
           select 1
             from contractor_payment cp2
            where coalesce(cp2.status, 'recorded') <> 'voided'
              and p.id = any (coalesce(cp2.covered_timecard_ids, '{}'::uuid[])))
)
select u.staff_id,
       min(u.worker)                                                  as worker,
       u.llc_id,
       -- Full company name, never the LLC-00NN code. payout_llc_label falls
       -- back to llc.name and only ever returns the bare code when an LLC has
       -- no name recorded anywhere — a data gap worth seeing, not a label.
       public.payout_llc_label(u.llc_id)                              as llc_name,
       (array_agg(u.facility_id order by u.work_date))[1]             as facility_id,
       string_agg(distinct u.home, ', ' order by u.home)              as worked_at,
       pp.period_start,
       pp.period_end,
       sum(u.pay_days)                                                as days,
       sum(u.pay_days * u.eff_rate)                                   as est_amount,
       array_agg(distinct u.work_date order by u.work_date)           as work_dates,
       array_agg(u.id order by u.work_date)                           as timecard_ids,
       min(u.work_date)                                               as oldest_day
  from unbacked u
  -- LEFT, not inner: a paid day outside every defined pay period is still an
  -- unbacked day. It groups under a null period rather than vanishing.
  left join pay_period pp on u.work_date between pp.period_start and pp.period_end
 group by u.staff_id, u.llc_id, pp.period_start, pp.period_end;
$$;

comment on function public._unbacked_paid_timecards() is
  'One row per (worker, paying company, pay period) of timecards marked paid with '
  'no contractor_payment behind them. The single definition of the reconciliation '
  'backlog — read by check_unbacked_paid_timecards() and, through '
  'get_unbacked_paid_timecards(), by the Payments -> Unreconciled tab.';

-- ---------------------------------------------------------------------------
-- 2. The reader behind the Unreconciled tab
-- ---------------------------------------------------------------------------
-- SECURITY DEFINER for the same reason get_outstanding_payouts is: this joins
-- contractor_payment, which is finance-only at the RLS layer, while the
-- Payments screen is gated on the payroll tier. A direct select would hand an
-- office_manager an empty table — not an error — which reads as "the backlog is
-- clear". can_run_payout() is the predicate that keeps SECURITY DEFINER from
-- being a hole, exactly as it is on every other function in this family.
create or replace function public.get_unbacked_paid_timecards(
  p_llc_id   text default null,
  p_staff_id uuid default null
)
returns table (
  staff_id      uuid,
  worker        text,
  llc_id        text,
  llc_name      text,
  facility_id   uuid,
  worked_at     text,
  period_start  date,
  period_end    date,
  days          numeric,
  est_amount    numeric,
  work_dates    date[],
  timecard_ids  uuid[],
  oldest_day    date
)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to view unreconciled payouts';
  end if;

  return query
    select u.*
      from public._unbacked_paid_timecards() u
     where (p_llc_id   is null or u.llc_id   = p_llc_id)
       and (p_staff_id is null or u.staff_id = p_staff_id)
     order by u.est_amount desc, u.worker, u.period_start;
end;
$$;

comment on function public.get_unbacked_paid_timecards(text, uuid) is
  'The Payments -> Unreconciled tab: every paid day with no payment on record, '
  'grouped by (worker, paying company, pay period), biggest exposure first. '
  'Payroll tier only (can_run_payout).';

revoke execute on function public._unbacked_paid_timecards()              from public, anon;
revoke execute on function public.get_unbacked_paid_timecards(text, uuid) from public, anon;
grant  execute on function public.get_unbacked_paid_timecards(text, uuid) to authenticated;
grant  execute on function public._unbacked_paid_timecards()              to service_role;

-- ---------------------------------------------------------------------------
-- 3. The detector
-- ---------------------------------------------------------------------------
-- Per-group alerts and the summary alert, in one pass over one snapshot, so the
-- summary's counts can never describe a different backlog than the rows behind
-- it. Idempotent: re-running refreshes, it does not duplicate.
create or replace function public.check_unbacked_paid_timecards(p_dry_run boolean default false)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_days        numeric := 0;
  v_people      integer := 0;
  v_est         numeric := 0;
  v_groups      integer := 0;
  v_breakdown   text;
  v_days_txt    text;
  v_title       text;
  v_desc        text;
  v_summary_id  uuid;
  v_summary_task uuid;
  v_created     integer := 0;
  v_refreshed   integer := 0;
  v_resolved    integer := 0;
  v_task_synced integer := 0;
  -- Every alert this detector writes points at the same work surface. The tab
  -- is the place a person can actually clear one of these rows.
  v_url  constant text := '/payments?tab=unreconciled';
  v_note constant text :=
    'Work these from Payments -> Unreconciled. This task stays open until the backlog is clear.';
begin
  -- Same guard the ACH detector uses: two calls in one transaction must not
  -- collide on the temp table.
  drop table if exists _unbacked;
  create temp table _unbacked on commit drop as
    select *,
           'unbacked_paid:' || staff_id::text || ':' || llc_id || ':'
             || coalesce(period_start::text, 'no-period') as context_key
      from public._unbacked_paid_timecards();

  select coalesce(sum(days), 0), count(distinct staff_id), coalesce(sum(est_amount), 0), count(*)
    into v_days, v_people, v_est, v_groups
    from _unbacked;

  -- Whole days read as "1,204", not "1204.0". Half days still read honestly.
  v_days_txt := case when v_days = trunc(v_days)
                     then to_char(v_days, 'FM999G999G990')
                     else to_char(v_days, 'FM999G999G990.0') end;

  -- The per-company breakdown, biggest exposure first, by FULL COMPANY NAME.
  -- An executive reading "LLC-0005" has to go and look up that it means Golden
  -- Residence Senior Care; a name they can act on costs one join.
  select string_agg(b.line, E'\n' order by b.est desc)
    into v_breakdown
    from (
      select u.llc_name,
             sum(u.est_amount) as est,
             '  • ' || u.llc_name || ' — '
               || case when sum(u.days) = trunc(sum(u.days))
                       then to_char(sum(u.days), 'FM999G999G990')
                       else to_char(sum(u.days), 'FM999G999G990.0') end
               || ' day(s), ' || count(distinct u.staff_id) || ' person(s), about $'
               || to_char(sum(u.est_amount), 'FM999G999G990.00') as line
        from _unbacked u
       group by u.llc_name
    ) b;

  if p_dry_run then
    return jsonb_build_object(
      'dry_run', true, 'groups', v_groups, 'days', v_days,
      'people', v_people, 'estimated_total', round(v_est, 2), 'breakdown', v_breakdown);
  end if;

  -- ── 3a. Per-group alerts — the work queue, NOT promoted to tasks ──────────
  -- assigned_role, not just notify_roles: AlertCenter buckets its cards by
  -- assigned_role, and an alert without one lands under "Unassigned" — the
  -- heap nobody owns. These are the accountant's to clear.
  insert into system_alert (
    alert_type, alert_domain, severity, assigned_role, notify_roles, context_key,
    title, description, action_url, facility_id,
    triggered_at, source_entity_type, escalation_status)
  select 'paid_without_payment_record', 'payroll', 'warning',
         'accounting_manager',
         array['accounting_manager', 'executive_director'],
         u.context_key,
         u.worker || ' — ' || (case when u.days = trunc(u.days)
                                    then to_char(u.days, 'FM999G990')
                                    else to_char(u.days, 'FM999G990.0') end)
           || ' paid day(s) at ' || u.llc_name || ' with no payment on record',
         case when u.period_start is null then 'No pay period on file. '
              else to_char(u.period_start, 'MM/DD/YYYY') || '–'
                   || to_char(u.period_end, 'MM/DD/YYYY') || '. ' end
           || 'About $' || to_char(u.est_amount, 'FM999G999G990.00')
           || ' at ' || coalesce(u.worked_at, 'an unrecorded home') || '. '
           || 'Days: ' || array_to_string(
                (select array_agg(to_char(d, 'MM/DD') order by d) from unnest(u.work_dates) d), ', ')
           || '. Either record the payment that settled these days, or revert them to approved.',
         v_url, u.facility_id, now(), 'timecard', 'none'
    from _unbacked u
   where not exists (
     select 1 from system_alert a
      where a.context_key = u.context_key and a.resolved_at is null);
  get diagnostics v_created = row_count;

  -- Refresh the ones already open. A group grows as more days are flipped to
  -- paid, and a stale day count is how an operator learns not to trust the row.
  update system_alert a
     set title = u.worker || ' — ' || (case when u.days = trunc(u.days)
                                            then to_char(u.days, 'FM999G990')
                                            else to_char(u.days, 'FM999G990.0') end)
                 || ' paid day(s) at ' || u.llc_name || ' with no payment on record',
         description = case when u.period_start is null then 'No pay period on file. '
                            else to_char(u.period_start, 'MM/DD/YYYY') || '–'
                                 || to_char(u.period_end, 'MM/DD/YYYY') || '. ' end
                       || 'About $' || to_char(u.est_amount, 'FM999G999G990.00')
                       || ' at ' || coalesce(u.worked_at, 'an unrecorded home') || '. '
                       || 'Days: ' || array_to_string(
                            (select array_agg(to_char(d, 'MM/DD') order by d) from unnest(u.work_dates) d), ', ')
                       || '. Either record the payment that settled these days, or revert them to approved.',
         action_url = v_url,
         updated_at = now()
    from _unbacked u
   where a.context_key = u.context_key
     and a.resolved_at is null;
  get diagnostics v_refreshed = row_count;

  -- Self-resolve: the payment got recorded, or the days went back to approved.
  update system_alert a
     set resolved_at = now(), resolved_by = 'system',
         resolved_notes = 'These paid days now have a payment on record, or are no longer marked paid.',
         updated_at = now()
   where a.context_key like 'unbacked\_paid:%'
     and a.resolved_at is null
     and not exists (select 1 from _unbacked u where u.context_key = a.context_key);
  get diagnostics v_resolved = row_count;

  -- ── 3b. The summary alert — ONE row, replaced, never duplicated ───────────
  select a.id, a.task_id
    into v_summary_id, v_summary_task
    from system_alert a
   where a.alert_type = 'paid_without_payment_record_summary'
     and a.resolved_at is null
   order by a.triggered_at desc
   limit 1;

  if v_groups = 0 then
    -- Backlog clear. Resolving the alert is what cancels the standing task:
    -- resolve_alert_tasks() runs at the end of every promoter pass and closes
    -- any still-open task whose alert has resolved.
    if v_summary_id is not null then
      update system_alert
         set resolved_at = now(), resolved_by = 'system',
             resolved_notes = 'Every paid day now has a payment on record. Backlog is zero.',
             updated_at = now()
       where id = v_summary_id;
    end if;

    return jsonb_build_object(
      'groups', 0, 'days', 0, 'people', 0, 'estimated_total', 0,
      'per_group_created', v_created, 'per_group_refreshed', v_refreshed,
      'per_group_resolved', v_resolved, 'summary', 'resolved');
  end if;

  v_title := v_days_txt || ' paid days across ' || v_people || ' people have no payment on record';
  v_desc  := v_days_txt || ' day(s) marked paid across ' || v_people || ' person(s) and '
             || (select count(distinct llc_name) from _unbacked) || ' companies, in '
             || v_groups || ' worker/company/period group(s), have no payment recorded against them.'
             || E'\n\n' || coalesce(v_breakdown, '  • (no company breakdown available)')
             || E'\n\nEstimated total: $' || to_char(v_est, 'FM999G999G990.00')
             || ' (days × the rate on file — an estimate, not a ledger figure).'
             || E'\n\n' || v_note;

  if v_summary_id is null then
    insert into system_alert (
      alert_type, alert_domain, severity, assigned_role, notify_roles, context_key,
      title, description, action_url,
      triggered_at, source_entity_type, escalation_status)
    values ('paid_without_payment_record_summary', 'payroll', 'critical',
            'accounting_manager',
            -- executive_director FIRST: promote_alerts_to_tasks honours the
            -- order this array is written in when it picks the assignee.
            array['executive_director', 'accounting_manager'],
            'unbacked_paid_summary',
            v_title, v_desc, v_url, now(), 'timecard', 'none')
    returning id into v_summary_id;
  else
    -- UPDATE, never a second insert — and task_id is untouched, so the promoter
    -- (which skips any alert that already has one) does not mint a second task.
    update system_alert
       set title = v_title, description = v_desc, severity = 'critical',
           action_url = v_url,
           notify_roles = array['executive_director', 'accounting_manager'],
           updated_at = now()
     where id = v_summary_id;

    -- Carry today's numbers onto the task the alert already became, so the
    -- counts refresh IN PLACE. Only while the task is still open: a task
    -- somebody approved or cancelled is history and is left alone.
    if v_summary_task is not null then
      update task t
         set title = v_title, description = v_desc,
             last_activity_at = now(), updated_at = now()
       where t.id = v_summary_task
         and t.status not in ('approved', 'cancelled');
      get diagnostics v_task_synced = row_count;
    end if;
  end if;

  return jsonb_build_object(
    'groups', v_groups, 'days', v_days, 'people', v_people,
    'estimated_total', round(v_est, 2),
    'per_group_created', v_created, 'per_group_refreshed', v_refreshed,
    'per_group_resolved', v_resolved,
    'summary_alert_id', v_summary_id,
    'summary', case when v_summary_task is not null then 'updated' else 'written' end,
    'summary_task_refreshed', v_task_synced > 0);
end;
$fn$;

comment on function public.check_unbacked_paid_timecards(boolean) is
  'Daily detector for timecards marked paid with no contractor_payment behind '
  'them. Writes one system_alert per (worker, company, period) — the work queue '
  'behind the Payments -> Unreconciled tab, deliberately NOT promoted to tasks — '
  'plus ONE summary alert (paid_without_payment_record_summary) that IS promoted, '
  'updated in place on every run so its task''s counts refresh rather than a '
  'second task being minted. Self-resolves when the backlog reaches zero. '
  'p_dry_run returns the numbers and writes nothing.';

revoke execute on function public.check_unbacked_paid_timecards(boolean) from public, anon;
grant  execute on function public.check_unbacked_paid_timecards(boolean) to service_role;

-- ---------------------------------------------------------------------------
-- 4. The allow-list
-- ---------------------------------------------------------------------------
-- Only the change described below. The three detectors already in the default
-- list stay in it — 'ach_enrollment_gap' above all, since the whole argument
-- for keeping the per-group rows out is that its dated, bank-cutoff tasks must
-- stay findable. Adding the summary is a one-element append plus the
-- acceptance-criteria branch that gives it real wording instead of the generic
-- 'Reviewed and resolved.' default.
create or replace function public.promote_alerts_to_tasks(
  p_dry_run     boolean default true,
  -- Opt-in allow-list. NULL means "every type except the task_% notification
  -- family", which is denied in the query regardless.
  --
  -- 'paid_without_payment_record_summary' is here. The per-group
  -- 'paid_without_payment_record' rows behind it are deliberately NOT — they
  -- are a work queue read on the alerts screen and on the Payments ->
  -- Unreconciled tab, and promoting all 252 of them in one morning would bury
  -- the ACH payee tasks in the same list, which are the ones carrying a real
  -- bank cutoff. See the header of 20260904150000 for the full argument.
  p_alert_types text[] default array[
    'ach_enrollment_gap',
    'lost_timesheet_submission',
    'pay_period_gap',
    'paid_without_payment_record_summary'
  ]
)
returns table (alert_id uuid, task_id uuid, assignee_email text, title text, action text)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  r           record;
  v_today     date := (now() at time zone 'America/Los_Angeles')::date;
  v_assignee  uuid;
  v_email     text;
  v_task      uuid;
  v_due       date;
  v_setup_txt text;
  v_ac        text;
  v_prio      text;
  v_acc       jsonb := '[]'::jsonb;   -- survives the dry-run rollback; DB writes do not
begin
  -- Inner block so a dry run can exercise the REAL insert path — every NOT NULL,
  -- every CHECK, every FK — and then throw it all away. A dry run that only
  -- SELECTed would happily "pass" on a task row the database would reject.
  begin
    for r in
      select a.id, a.alert_type, a.severity, a.notify_roles, a.title, a.description,
             a.resident_id, a.facility_id
        from public.system_alert a
       where a.resolved_at is null
         and a.task_id is null
         -- Never promote a notification about a task into a task. This is the
         -- feedback-loop guard and it is NOT bypassable via p_alert_types.
         and coalesce(a.alert_type, '') not like 'task\_%'
         and (p_alert_types is null or a.alert_type = any (p_alert_types))
         and coalesce(trim(a.title), '') <> ''
       order by a.triggered_at, a.id
    loop
      -- ── Assignee, from notify_roles via functional_assignment ──────────────
      -- functional_assignment.assigned_role joined to user_profile.email
      -- CASE-INSENSITIVELY is the repo's role resolution (src/lib/userVisibility.js);
      -- user_profile.role is admin/user RBAC and is deliberately NOT used here.
      --
      -- Troy's app_manager account (and IT) are infrastructure identities that
      -- every operator picker in this repo hides. They are excluded at the PERSON
      -- level — not merely by role — so a human who also holds app_manager can
      -- never be silently handed operational work, unless the alert explicitly
      -- names a system role in notify_roles.
      v_assignee := null; v_email := null;

      select up.id, up.email
        into v_assignee, v_email
        from public.functional_assignment fa
        join public.user_profile up on lower(up.email) = lower(fa.user_email)
       where fa.assigned_role = any (coalesce(r.notify_roles, array[]::text[]))
         and coalesce(up.is_active, false)
         and (
           not exists (
             select 1 from public.functional_assignment fa2
              where lower(fa2.user_email) = lower(up.email)
                and lower(fa2.assigned_role) in ('app_manager', 'it_department'))
           or exists (
             select 1 from unnest(coalesce(r.notify_roles, array[]::text[])) x
              where lower(x) in ('app_manager', 'it_department'))
         )
       order by array_position(r.notify_roles, fa.assigned_role),  -- honour the order the detector listed
                up.created_at, lower(up.email)                     -- then stable, so re-runs agree
       limit 1;

      -- Fallback: the executive_director holder. Same system-identity exclusion.
      -- This is what catches 'office_manager' on check_pay_period_coverage's
      -- alerts — a role with no holder in functional_assignment today.
      if v_assignee is null then
        select up.id, up.email
          into v_assignee, v_email
          from public.functional_assignment fa
          join public.user_profile up on lower(up.email) = lower(fa.user_email)
         where lower(fa.assigned_role) = 'executive_director'
           and coalesce(up.is_active, false)
           and not exists (
             select 1 from public.functional_assignment fa2
              where lower(fa2.user_email) = lower(up.email)
                and lower(fa2.assigned_role) in ('app_manager', 'it_department'))
         order by up.created_at, lower(up.email)
         limit 1;
      end if;

      -- An unassigned task is a task nobody does. Report the gap instead of
      -- manufacturing one and calling the alert handled.
      if v_assignee is null then
        v_acc := v_acc || jsonb_build_object(
          'alert_id', r.id, 'task_id', null, 'assignee_email', null,
          'title', r.title, 'action', 'skipped: no assignee');
        continue;
      end if;

      -- ── Acceptance criteria (NOT NULL on task) ────────────────────────────
      -- Keyed off the REAL alert_type values, with the briefed names accepted as
      -- aliases (see 20260903130000's header note 1).
      v_ac := case r.alert_type
        when 'ach_enrollment_gap' then
          'Payee added in the bank portal for this worker at this company, or a live check issued instead. Confirm which.'
        when 'lost_timesheet_submission' then
          'Timecard located or re-issued, and the submission accounted for.'
        when 'orphaned_timesheet_link' then
          'Timecard located or re-issued, and the submission accounted for.'
        when 'pay_period_gap' then
          'Missing pay period created, or confirmed not needed.'
        when 'pay_period_coverage_gap' then
          'Missing pay period created, or confirmed not needed.'
        -- A standing backlog task. It is done when the backlog is EMPTY, not
        -- when somebody has had a look at it, which is why the criteria name
        -- both legitimate endings for a paid day and then say "zero".
        when 'paid_without_payment_record_summary' then
          'Every paid day either has a payment recorded against it or has been reverted to approved. Backlog is zero.'
        else
          'Reviewed and resolved. Note what action was taken.'
      end;

      -- ── Due date ──────────────────────────────────────────────────────────
      -- Everything is due today unless the alert names a real deadline. For an
      -- ACH gap that deadline is the bank cutoff the detector already wrote into
      -- the description ("Submit to the bank by Sep 08 (11 day(s) from today)") —
      -- the whole point of the exercise, so the task is due when the money is,
      -- not when the alert happened to fire.
      v_due := v_today;
      if r.alert_type = 'ach_enrollment_gap' then
        v_setup_txt := substring(coalesce(r.description, '') from 'by ([A-Z][a-z][a-z] [0-9]{1,2})');
        if v_setup_txt is not null then
          begin
            -- The detector prints no year. Pick the one that puts the cutoff
            -- nearest today, so a Dec→Jan cutoff does not land 11 months stale.
            v_due := to_date(v_setup_txt || ' ' || extract(year from v_today)::text, 'Mon DD YYYY');
            if    v_due < v_today - 180 then v_due := (v_due + interval '1 year')::date;
            elsif v_due > v_today + 180 then v_due := (v_due - interval '1 year')::date;
            end if;
          exception when others then
            v_due := v_today;   -- unparseable text must never cost us the task
          end;
        end if;
      end if;

      -- See 20260903130000's header note 2 for why this is not 'urgent'/'high'.
      v_prio := case when r.severity = 'critical' then 'high' else 'normal' end;

      insert into public.task (
        title, description, acceptance_criteria, due_date, priority,
        source, source_entity_type, source_entity_id,
        task_type, assigned_to, status,
        resident_id, facility_id, last_activity_at)
      values (
        r.title, r.description, v_ac, v_due, v_prio,
        'system_alert', 'system_alert', r.id,
        -- task_type carries the detector's alert_type so the Tasks screen can
        -- name the detector in the "Auto" chip without a second query — and, for
        -- the summary, so the card can deep-link to the work surface.
        r.alert_type, v_assignee, 'pending',
        r.resident_id, r.facility_id, now())
      returning id into v_task;

      update public.system_alert
         set task_id = v_task, updated_at = now()
       where id = r.id;

      v_acc := v_acc || jsonb_build_object(
        'alert_id', r.id, 'task_id', v_task, 'assignee_email', v_email,
        'title', r.title, 'action', case when p_dry_run then 'would create' else 'created' end);
    end loop;

    perform public.resolve_alert_tasks();

    if p_dry_run then
      raise exception using errcode = 'ALRT1', message = 'dry_run_rollback';
    end if;
  exception
    when sqlstate 'ALRT1' then
      -- Every database write above is rolled back here. v_acc is a PL/pgSQL
      -- variable, not a table, so the plan itself survives to be returned.
      null;
  end;

  return query
    select (x->>'alert_id')::uuid, (x->>'task_id')::uuid,
           x->>'assignee_email', x->>'title', x->>'action'
      from jsonb_array_elements(v_acc) x;
end;
$$;

comment on function public.promote_alerts_to_tasks(boolean, text[]) is
  'Turns open system_alert rows into assigned, dated tasks in the assignee''s duty '
  'list. Idempotent (skips any alert that already has a task_id). p_dry_run '
  'DEFAULTS TO TRUE and rolls back everything it did, returning the plan only. '
  'p_alert_types is an opt-in allow-list; the task_% notification family is always '
  'denied to prevent an alert->task->alert feedback loop. The per-group '
  '''paid_without_payment_record'' alerts are deliberately absent from it — only '
  'their summary is promoted.';

revoke all on function public.promote_alerts_to_tasks(boolean, text[]) from public;
grant execute on function public.promote_alerts_to_tasks(boolean, text[]) to service_role;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- 5. Schedule
-- ---------------------------------------------------------------------------
-- pg_cron evaluates in UTC and every existing detector job is written that way.
-- 42 15 = 08:42 PT, which puts this AFTER the other four morning detectors
-- (08:20 / 08:25 / 08:35 / 08:40) and BEFORE promote-alerts-to-tasks at 08:45,
-- so the summary alert written this morning is promoted this morning rather
-- than sitting unassigned for a day.
create extension if not exists pg_cron;

do $sched$
begin
  if exists (select 1 from cron.job where jobname = 'check-unbacked-paid-timecards-daily') then
    perform cron.unschedule('check-unbacked-paid-timecards-daily');
  end if;
  perform cron.schedule(
    'check-unbacked-paid-timecards-daily',
    '42 15 * * *',
    $job$ select public.check_unbacked_paid_timecards(false); $job$
  );
end
$sched$;

-- ── Observability ───────────────────────────────────────────────────────────
--   -- The numbers, writing nothing:
--   select public.check_unbacked_paid_timecards(true);
--
--   -- Run it for real:
--   select public.check_unbacked_paid_timecards(false);
--
--   -- The standing task and what it currently says:
--   select a.title, a.severity, t.status, t.due_date, t.acceptance_criteria
--     from system_alert a left join task t on t.id = a.task_id
--    where a.alert_type = 'paid_without_payment_record_summary'
--      and a.resolved_at is null;
--
--   -- Proof the detail rows did NOT mint tasks:
--   select count(*) filter (where task_id is null) as untasked, count(*) as total
--     from system_alert
--    where alert_type = 'paid_without_payment_record' and resolved_at is null;
