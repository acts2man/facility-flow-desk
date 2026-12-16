-- Coverage lapses: notice date, follow-up tasks, and no automatic billing pause.
--
-- Owner decisions (Troy, old chat "Insurance renewal tracking and UI", 2026-10-28/29):
--   * Marking a lapse records the date the notice was RECEIVED (optional). Billing is
--     NEVER paused automatically. 30 days after the notice date, if the lapse is still
--     open, the accounting_manager role gets a task with a one-click "Pause billing now".
--   * Saving a lapse gives the resident_services_coordinator role a DAILY follow-up until
--     coverage is re-established; untouched for 3 days -> executives are alerted.
--   * The accounting task untouched for 2 days -> executives are alerted.
--   * No notice date -> no clock starts; one alert to the executive role.
--   * The pause only ever touches the resident's active MasterCare profiles.
--   * Active residents only. Re-establishing never turns billing back on.
--   * A resident whose MasterCare profile was paused because of an open lapse stays on
--     the Weekly Insurance Check (v_insurance_verification_targets).
--
-- Writes: task, task_event, system_alert, coverage_lapse_event (own new columns) and,
-- ONLY through coverage_lapse_pause_billing() clicked by a person, billing_profile
-- (billing_active / recurring_enabled off on active MasterCare profiles).
-- Access rules on coverage_lapse_event / insurance tables are NOT changed.

-- ── 1. columns ────────────────────────────────────────────────────────────────
alter table public.coverage_lapse_event
  add column if not exists notice_received_date date,
  add column if not exists rsc_task_id uuid,
  add column if not exists accounting_task_id uuid,
  add column if not exists billing_paused_at timestamptz,
  add column if not exists billing_paused_by uuid;

comment on column public.coverage_lapse_event.notice_received_date is
  'Date the lapse/breach notice was received. Day 30 (notice + 30) raises the accounting pause task.';

-- One open RSC follow-up per lapse; one accounting pause task per lapse, ever.
create unique index if not exists uq_task_coverage_lapse_followup_open
  on public.task (source_entity_id)
  where task_type = 'coverage_lapse_followup' and status in ('pending', 'submitted', 'rework');
create unique index if not exists uq_task_coverage_lapse_pause_once
  on public.task (source_entity_id)
  where task_type = 'coverage_lapse_pause_billing';

-- ── 2. small helpers ──────────────────────────────────────────────────────────
create or replace function public.coverage_lapse_today()
returns date
language sql
stable
set search_path = public, pg_temp
as $$ select (now() at time zone 'America/Los_Angeles')::date $$;

-- Oldest active login whose PRIMARY role is accounting_manager; else the platform owner.
create or replace function public.coverage_lapse_accounting_assignee()
returns table (user_id uuid, is_fallback boolean)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  select up.id, false
    from public.functional_assignment fa
    join public.user_profile up on lower(up.email) = lower(fa.user_email)
   where public.normalize_role(fa.assigned_role) = 'accounting_manager'
     and coalesce(up.is_active, false)
     and not coalesce(up.exclude_from_task_assignment, false)
   order by up.created_at, lower(up.email)
   limit 1;
  if found then
    return;
  end if;
  return query select public.weekly_insurance_platform_owner(), true;
end;
$$;

-- Active, not soft-deleted MasterCare profiles of a resident.
create or replace function public.coverage_lapse_mc_profiles(p_resident_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select bp.id
    from public.billing_profile bp
    join public.payer_alias pa on pa.id = bp.payer_alias_id
   where bp.resident_id = p_resident_id
     and bp.status = 'active'
     and coalesce(bp.is_soft_deleted, false) = false
     and pa.canonical in ('mastercare_long_term', 'mastercare_recuperative');
$$;

-- One executive-role alert, never raised twice for the same key.
create or replace function public.coverage_lapse_exec_alert(
  p_key text, p_type text, p_severity text, p_title text, p_description text,
  p_resident_id uuid, p_lapse_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (select 1 from public.system_alert where context_key = p_key) then
    return false;
  end if;
  insert into public.system_alert (
    alert_type, alert_domain, severity, assigned_role, notify_roles,
    title, description, action_url, context_key,
    source_entity_type, source_entity_id, triggered_by_action, escalation_status,
    resident_id, promotable)
  values (
    p_type, 'insurance', p_severity, 'executive_director', array['executive_director'],
    p_title, p_description, '/residents/' || p_resident_id::text || '?tab=insurance', p_key,
    'coverage_lapse_event', p_lapse_id::text, 'coverage_lapse_sweep', 'none',
    p_resident_id, false);
  return true;
end;
$$;

revoke all on function public.coverage_lapse_accounting_assignee() from public, anon, authenticated;
revoke all on function public.coverage_lapse_mc_profiles(uuid) from public, anon, authenticated;
revoke all on function public.coverage_lapse_exec_alert(text, text, text, text, text, uuid, uuid) from public, anon, authenticated;

-- ── 3. the rules for one lapse ────────────────────────────────────────────────
-- Returns the list of actions taken (or that would be taken when p_dry_run).
create or replace function public.coverage_lapse_sync(
  p_lapse_id uuid,
  p_today    date default null,
  p_dry_run  boolean default true)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_today    date := coalesce(p_today, public.coverage_lapse_today());
  l          public.coverage_lapse_event%rowtype;
  r          record;
  v_res      uuid;
  v_name     text;
  v_home     uuid;
  v_actions  jsonb := '[]'::jsonb;
  v_task     uuid;
  v_assignee uuid;
  v_fallback boolean;
  v_open_rsc record;
  v_acct     record;
  v_day      int;
  v_due30    date;
  v_mc_on    boolean;
  v_desc     text;
begin
  select * into l from public.coverage_lapse_event where id = p_lapse_id;
  if not found or l.status is distinct from 'open' then
    return v_actions;
  end if;
  begin
    v_res := l.resident_id::uuid;
  exception when others then
    return v_actions;
  end;
  select id, first_name, last_name, status, coalesce(is_soft_deleted, false) as del
    into r from public.resident where id = v_res;
  if not found or r.status is distinct from 'active' or r.del then
    return v_actions;           -- active residents only
  end if;
  v_name := trim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, ''));
  v_home := public.weekly_insurance_resident_home(v_res);
  v_due30 := case when l.notice_received_date is null then null else l.notice_received_date + 30 end;
  v_day   := case when l.notice_received_date is null then null else greatest(v_today - l.notice_received_date, 0) end;
  select exists (
    select 1 from public.billing_profile bp
     where bp.id in (select public.coverage_lapse_mc_profiles(v_res)) and bp.billing_active)
    into v_mc_on;

  v_desc := 'Coverage lapsed since ' || coalesce(to_char(l.lapse_start_date, 'Mon DD, YYYY'), 'unknown') || '. ' ||
            case when l.notice_received_date is null
                 then 'No notice date is recorded yet: add it on the Insurance tab so the 30-day clock starts.'
                 else 'Notice received ' || to_char(l.notice_received_date, 'Mon DD, YYYY') ||
                      ' (day ' || v_day || ' of 30; accounting pause task on ' || to_char(v_due30, 'Mon DD, YYYY') || ').'
            end ||
            ' Follow up every day until coverage is re-established, then use Mark Coverage Re-established on the Insurance tab.';

  -- a) RSC daily follow-up: one open at a time; a new one the day after the last closes.
  select t.id, coalesce(t.last_activity_at, t.created_at) as last_act
    into v_open_rsc
    from public.task t
   where t.task_type = 'coverage_lapse_followup' and t.source_entity_id = l.id
     and t.status in ('pending', 'submitted', 'rework')
   limit 1;
  if v_open_rsc.id is null
     and not exists (select 1 from public.task t
                      where t.task_type = 'coverage_lapse_followup' and t.source_entity_id = l.id
                        and (t.created_at at time zone 'America/Los_Angeles')::date = v_today) then
    v_actions := v_actions || jsonb_build_object('action', 'rsc_followup_task', 'lapse', l.id);
    if not p_dry_run then
      select a.user_id, a.is_fallback into v_assignee, v_fallback from public.weekly_insurance_rsc_assignee() a limit 1;
      v_task := public.weekly_insurance_raise_task(
        'coverage_lapse_followup', v_res, v_home, v_name,
        'Insurance lapse follow-up: ' || v_name,
        v_desc,
        'Coverage is re-established and marked on the Insurance tab, or today''s follow-up is logged.',
        v_today, v_assignee, 'coverage_lapse_event', l.id,
        'Daily coverage-lapse follow-up', v_fallback);
      if v_task is not null then
        update public.task set priority = 'high' where id = v_task;
        update public.coverage_lapse_event set rsc_task_id = v_task where id = l.id;
      end if;
    end if;
  elsif v_open_rsc.id is not null and v_open_rsc.last_act < now() - interval '3 days' then
    v_actions := v_actions || jsonb_build_object('action', 'rsc_stale_alert', 'task', v_open_rsc.id);
    if not p_dry_run then
      perform public.coverage_lapse_exec_alert(
        'coverage_lapse_rsc_stale:' || v_open_rsc.id::text, 'coverage_lapse_followup_stale', 'warning',
        'Insurance lapse follow-up untouched 3 days: ' || v_name,
        'The daily follow-up task for this resident''s coverage lapse has had no activity for 3 days.',
        v_res, l.id);
    end if;
  end if;

  -- b) no notice date: one executive alert; resolved once a date is entered.
  if l.notice_received_date is null then
    v_actions := v_actions || jsonb_build_object('action', 'missing_notice_alert', 'lapse', l.id);
    if not p_dry_run then
      perform public.coverage_lapse_exec_alert(
        'coverage_lapse_no_notice:' || l.id::text, 'coverage_lapse_no_notice', 'warning',
        'Insurance lapse has no notice date: ' || v_name,
        'A coverage lapse was saved without the date the notice was received, so no 30-day clock is running. Add the notice date on the Insurance tab.',
        v_res, l.id);
    end if;
  elsif not p_dry_run then
    update public.system_alert set resolved_at = now(), resolved_by = 'coverage_lapse_notice_entered'
     where context_key = 'coverage_lapse_no_notice:' || l.id::text and resolved_at is null;
  end if;

  -- c) day 30: accounting pause task (once per lapse), only while MasterCare is still billing.
  if v_due30 is not null and v_today >= v_due30 and l.accounting_task_id is null
     and not coalesce(l.paused_billing, false) and v_mc_on then
    v_actions := v_actions || jsonb_build_object('action', 'accounting_pause_task', 'lapse', l.id);
    if not p_dry_run then
      select a.user_id, a.is_fallback into v_assignee, v_fallback from public.coverage_lapse_accounting_assignee() a limit 1;
      v_task := public.weekly_insurance_raise_task(
        'coverage_lapse_pause_billing', v_res, v_home, v_name,
        'Pause MasterCare billing (insurance lapse day 30): ' || v_name,
        'Coverage lapsed since ' || coalesce(to_char(l.lapse_start_date, 'Mon DD, YYYY'), 'unknown') ||
        '. The notice was received ' || to_char(l.notice_received_date, 'Mon DD, YYYY') ||
        ' and 30 days have passed with the lapse still open. Check that coverage is still not re-established, then use "Pause billing now" on this task.',
        'MasterCare billing is paused for this resident with "Pause billing now", or the lapse is marked re-established.',
        v_today, v_assignee, 'coverage_lapse_event', l.id,
        'Day 30 after the lapse notice', v_fallback);
      if v_task is not null then
        update public.task set priority = 'high' where id = v_task;
        update public.coverage_lapse_event set accounting_task_id = v_task where id = l.id;
      end if;
    end if;
  end if;

  -- d) accounting task untouched for 2 days -> executives.
  select t.id, coalesce(t.last_activity_at, t.created_at) as last_act
    into v_acct
    from public.task t
   where t.task_type = 'coverage_lapse_pause_billing' and t.source_entity_id = l.id
     and t.status in ('pending', 'submitted', 'rework')
   limit 1;
  if v_acct.id is not null and v_acct.last_act < now() - interval '2 days' then
    v_actions := v_actions || jsonb_build_object('action', 'accounting_stale_alert', 'task', v_acct.id);
    if not p_dry_run then
      perform public.coverage_lapse_exec_alert(
        'coverage_lapse_acct_stale:' || v_acct.id::text, 'coverage_lapse_pause_stale', 'critical',
        'Lapse billing-pause task untouched 2 days: ' || v_name,
        'The day-30 task to pause MasterCare billing for this lapsed resident has had no activity for 2 days.',
        v_res, l.id);
    end if;
  end if;

  return v_actions;
end;
$$;

revoke all on function public.coverage_lapse_sync(uuid, date, boolean) from public, anon, authenticated;

-- ── 4. daily sweep (cron) ─────────────────────────────────────────────────────
create or replace function public.coverage_lapse_daily_sweep(
  p_dry_run boolean default true,
  p_today   date default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_out jsonb := '[]'::jsonb;
  e     record;
begin
  for e in select id from public.coverage_lapse_event where status = 'open' order by created_date, id loop
    v_out := v_out || public.coverage_lapse_sync(e.id, p_today, p_dry_run);
  end loop;
  return v_out;
end;
$$;

revoke all on function public.coverage_lapse_daily_sweep(boolean, date) from public, anon, authenticated;

-- ── 5. triggers on coverage_lapse_event ───────────────────────────────────────
-- System columns are written only by the functions above (they run as the owner).
create or replace function public.coverage_lapse_guard_system_columns()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      if new.rsc_task_id is not null or new.accounting_task_id is not null
         or new.billing_paused_at is not null or new.billing_paused_by is not null then
        raise exception 'These lapse fields are set by the CRM, not by hand.' using errcode = '42501';
      end if;
    elsif new.rsc_task_id is distinct from old.rsc_task_id
       or new.accounting_task_id is distinct from old.accounting_task_id
       or new.billing_paused_at is distinct from old.billing_paused_at
       or new.billing_paused_by is distinct from old.billing_paused_by then
      raise exception 'These lapse fields are set by the CRM, not by hand.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create or replace trigger trg_coverage_lapse_guard_system_columns
  before insert or update on public.coverage_lapse_event
  for each row execute function public.coverage_lapse_guard_system_columns();

-- On save / notice change: run the rules now. On close: cancel open lapse tasks
-- and resolve the lapse alerts. A fault here never stops the lapse from saving.
create or replace function public.coverage_lapse_after_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  t record;
begin
  begin
    if new.status = 'open' and (tg_op = 'INSERT'
        or new.notice_received_date is distinct from old.notice_received_date
        or old.status is distinct from 'open') then
      perform public.coverage_lapse_sync(new.id, null, false);
    elsif tg_op = 'UPDATE' and old.status = 'open' and new.status is distinct from 'open' then
      for t in select id, status from public.task
                where task_type in ('coverage_lapse_followup', 'coverage_lapse_pause_billing')
                  and source_entity_id = new.id
                  and status in ('pending', 'submitted', 'rework') loop
        update public.task set status = 'cancelled', closed_at = now(), last_activity_at = now() where id = t.id;
        insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
        values (t.id, 'status_change', t.status, 'cancelled', auth.uid(), 'Coverage lapse closed');
        update public.system_alert set resolved_at = now(), resolved_by = 'coverage_lapse_closed'
         where task_id = t.id and resolved_at is null;
      end loop;
      update public.system_alert set resolved_at = now(), resolved_by = 'coverage_lapse_closed'
       where source_entity_type = 'coverage_lapse_event' and source_entity_id = new.id::text and resolved_at is null;
    end if;
  exception when others then
    raise warning 'coverage_lapse_after_change(%): %', new.id, sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.coverage_lapse_after_change() from public, anon, authenticated;

create or replace trigger trg_coverage_lapse_after_change
  after insert or update of status, notice_received_date on public.coverage_lapse_event
  for each row execute function public.coverage_lapse_after_change();

-- ── 6. the one-click pause (a person decides) ─────────────────────────────────
create or replace function public.can_pause_lapse_billing()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.batch_c_seat(array['accounting_manager', 'executive_director', 'app_manager'], array[]::text[]);
$$;

revoke all on function public.can_pause_lapse_billing() from public, anon;
grant execute on function public.can_pause_lapse_billing() to authenticated;

create or replace function public.coverage_lapse_pause_billing(
  p_lapse_id uuid,
  p_dry_run  boolean default true)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  l        public.coverage_lapse_event%rowtype;
  v_res    uuid;
  v_ids    uuid[];
  v_actor  uuid := public.effective_actor_uuid(auth.uid());
  t        record;
begin
  if not public.can_pause_lapse_billing() then
    raise exception 'Only accounting or an executive can pause billing for a lapse.' using errcode = '42501';
  end if;
  select * into l from public.coverage_lapse_event where id = p_lapse_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Lapse not found.');
  end if;
  if l.status is distinct from 'open' then
    return jsonb_build_object('ok', false, 'error', 'This lapse is already closed. Nothing was paused.');
  end if;
  v_res := l.resident_id::uuid;
  select coalesce(array_agg(bp.id order by bp.id), '{}') into v_ids
    from public.billing_profile bp
   where bp.id in (select public.coverage_lapse_mc_profiles(v_res))
     and (bp.billing_active or bp.recurring_enabled);

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'profiles', to_jsonb(v_ids));
  end if;

  update public.billing_profile
     set billing_active = false, recurring_enabled = false
   where id = any (v_ids);

  update public.coverage_lapse_event
     set paused_billing = true, billing_paused_at = now(), billing_paused_by = v_actor,
         billing_profile_id = coalesce(billing_profile_id, v_ids[1]::text)
   where id = l.id;

  for t in select id, status from public.task
            where task_type = 'coverage_lapse_pause_billing' and source_entity_id = l.id
              and status in ('pending', 'submitted', 'rework') loop
    update public.task set status = 'approved', closed_at = now(), reviewed_at = now(), last_activity_at = now()
     where id = t.id;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (t.id, 'status_change', t.status, 'approved', v_actor,
            'Billing paused on ' || coalesce(array_length(v_ids, 1), 0) || ' MasterCare profile(s)');
    update public.system_alert set resolved_at = now(), resolved_by = 'coverage_lapse_billing_paused'
     where task_id = t.id and resolved_at is null;
  end loop;

  return jsonb_build_object('ok', true, 'dry_run', false, 'profiles', to_jsonb(v_ids));
end;
$$;

revoke all on function public.coverage_lapse_pause_billing(uuid, boolean) from public, anon;
grant execute on function public.coverage_lapse_pause_billing(uuid, boolean) to authenticated;

-- ── 7. keep lapse-paused MasterCare residents on the Weekly Insurance Check ───
create or replace view public.v_insurance_verification_targets
with (security_invoker = true) as
 SELECT bp.id AS billing_profile_id,
    bp.resident_id,
    ( SELECT ro.facility_id
           FROM assignment a
             JOIN bed b ON b.id = a.bed_id
             JOIN room ro ON ro.id = b.room_id
          WHERE a.resident_id = r.id AND a.status = 'active'::text
          ORDER BY a.start_date DESC NULLS LAST, a.id
         LIMIT 1) AS facility_id,
    TRIM(BOTH FROM (COALESCE(r.first_name, ''::text) || ' '::text) || COALESCE(r.last_name, ''::text)) AS resident_name,
    r.first_name,
    r.last_name,
    pa.alias AS payer_alias,
    pa.canonical AS payer_canonical,
    (EXISTS ( SELECT 1
           FROM insurance_policy ip
          WHERE ip.resident_id = bp.resident_id AND ip.policy_name = 'Anthem Blue Cross (Medi-Cal)'::text AND (ip.status = ANY (ARRAY['active'::text, 'renewed'::text])))) AS has_anthem
   FROM billing_profile bp
     JOIN payer_alias pa ON pa.id = bp.payer_alias_id
     JOIN resident r ON r.id = bp.resident_id
  WHERE COALESCE(bp.is_soft_deleted, false) = false
    AND (bp.billing_active = true
         OR EXISTS ( SELECT 1
                       FROM coverage_lapse_event cle
                      WHERE cle.resident_id = bp.resident_id::text
                        AND cle.status = 'open'::text
                        AND cle.paused_billing = true))
    AND bp.status = 'active'::text
    AND (pa.canonical = ANY (ARRAY['mastercare_long_term'::text, 'mastercare_recuperative'::text]))
    AND COALESCE(r.is_soft_deleted, false) = false
    AND r.status = 'active'::text;

-- ── 8. daily job (07:35 Pacific standard / 08:35 daylight) ─────────────────────
do $$
declare
  v_jobid bigint;
begin
  if to_regclass('cron.job') is null then
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'coverage-lapse-daily') then
    return;
  end if;
  v_jobid := cron.schedule('coverage-lapse-daily', '35 15 * * *',
    $job$select public.coverage_lapse_daily_sweep(false)$job$);
end;
$$;
