-- Backup roles for automatic accountant and placement tasks (owner rule 2026-12-17: a backup role gets the same
-- reminders and tasks as the primary holder).
--
-- WHAT THIS DOES
--  * public.role_holder_ids(role): the active primary holders of a role; when there is none, the active holders of it as a
--    backup (functional_assignment.additional_roles). Used by the four single-person accountant picks below so a task is
--    never left with nobody when the primary seat is empty. A primary holder always wins, so nothing moves while one exists.
--  * mc_lt_followup_sync: every active placement agent, primary OR backup, gets the follow-up work copy. A person who already
--    gets a copy through her primary role keeps exactly that one (one row per person, primary role first).
--  * The single-person picks (coverage lapse, intercompany in transit, LLC annual fees, collector of the weekly summary)
--    only change behavior when no primary accountant is active.
-- FOLLOW-UP (not built): copying backups on those single-person tasks too ("shared role tasks": everyone in the role gets a
-- copy and the first to finish clears it for all). See docs/CRM_MAP.md.
-- Only function bodies change (CREATE OR REPLACE); no table, grant or schedule is touched.

create or replace function public.role_holder_ids(p_role text, p_respect_exclude boolean default true)
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with holders as (
    select up.id,
           (public.normalize_role(fa.assigned_role) = p_role) as is_primary
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and (not p_respect_exclude or not coalesce(up.exclude_from_task_assignment, false))
       and (
         public.normalize_role(fa.assigned_role) = p_role
         or exists (
           select 1
             from jsonb_array_elements_text(
                    case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end) ar(r)
            where public.normalize_role(ar.r) = p_role)
       )
  )
  select distinct h.id from holders h
   where h.is_primary or not exists (select 1 from holders x where x.is_primary);
$$;

revoke all on function public.role_holder_ids(text, boolean) from public, anon, authenticated;
grant execute on function public.role_holder_ids(text, boolean) to service_role;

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
   where up.id in (select public.role_holder_ids('accounting_manager'))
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
revoke all on function public.coverage_lapse_accounting_assignee() from public, anon, authenticated;

create or replace function public.intercompany_transit_assignee()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select up.id
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where coalesce(up.is_active, false)
     and not coalesce(up.exclude_from_task_assignment, false)
     and up.id in (select public.role_holder_ids('accounting_manager'))
   order by up.created_at
   limit 1;
$$;
revoke all on function public.intercompany_transit_assignee() from public, anon, authenticated;
grant execute on function public.intercompany_transit_assignee() to service_role;

create or replace function public.llc_fee_accountant()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select up.id
       from public.user_profile up
       join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where up.is_active and up.id in (select public.role_holder_ids('accounting_manager'))
        and not coalesce(up.exclude_from_task_assignment, false)
      order by up.created_at, up.id limit 1),
    (select up.id
       from public.user_profile up
       join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where fa.assigned_role = 'executive_director' and up.is_active
        and not coalesce(up.exclude_from_task_assignment, false)
      order by up.created_at, up.id limit 1));
$$;
revoke all on function public.llc_fee_accountant() from public, anon, authenticated;

create or replace function public.collections_weekly_owner_summary(p_dry_run boolean default true, p_week_end date default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path = public
as $function$
declare
  v_end date := coalesce(p_week_end, (now() at time zone 'America/Los_Angeles')::date);
  v_start date := v_end - ((extract(isodow from v_end)::int + 6) % 7); -- that week's Monday
  v_rep jsonb; v_prev jsonb; v_t jsonb; v_r jsonb; v_pt jsonb; v_pr jsonb;
  v_work jsonb; v_collector uuid;
  v_quiet text; v_untouched int; v_untouched_amt numeric;
  v_key text; v_title text; v_desc text;
  v_pd_change numeric;
begin
  v_rep := public._collector_report(v_start, v_end);
  v_prev := public._collector_report(v_start - 7, v_start - 3);
  v_t := v_rep->'totals'; v_r := v_rep->'results';
  v_pt := v_prev->'totals'; v_pr := v_prev->'results';

  -- Workdays this week with no collection attempt.
  select string_agg(to_char((d->>'d')::date, 'Dy'), ', ' order by (d->>'d')::date)
    into v_quiet
  from jsonb_array_elements(v_rep->'daily') d
  where extract(isodow from (d->>'d')::date) < 6 and coalesce((d->>'attempts')::int,0) = 0;

  -- Open accounts (not MasterCare) with a balance and no attempt in 14+ days.
  select count(*), coalesce(sum(cc.balance_due),0) into v_untouched, v_untouched_amt
  from collection_case cc
  left join payer_alias pa on pa.id = cc.payer_alias_id
  where cc.status <> 'closed' and coalesce(cc.balance_due,0) > 0
    and coalesce(pa.collections_track,'') <> 'mastercare'
    and not exists (select 1 from collection_effort e
                    where e.collection_case_id = cc.id
                      and e.contact_date > v_end - 14
                      and public.collection_effort_is_attempt(e.outcome, e.contact_method, e.notes));

  -- The collector: the active login whose primary role is accounting_manager and
  -- who logged the most attempts this week (by name). No one -> no work line.
  select up.id into v_collector
  from user_profile up
  join functional_assignment fa on lower(fa.user_email) = lower(up.email)
  where up.id in (select public.role_holder_ids('accounting_manager', false)) and coalesce(up.is_active,false)
  order by (select count(*) from collection_effort e
            where e.contact_date between v_start and v_end
              and e.performed_by = coalesce(nullif(trim(up.display_name),''),
                    nullif(trim(coalesce(up.first_name,'')||' '||coalesce(up.last_name,'')),''), up.email)) desc,
           up.id
  limit 1;
  if v_collector is not null then
    v_work := public._collector_work(v_collector, v_start, v_end);
  end if;

  v_pd_change := (v_r->>'past_due_end')::numeric - (v_r->>'past_due_start')::numeric;

  v_key := 'collections_weekly_summary:' || v_start::text;
  v_title := 'Collections week of ' || to_char(v_start,'Mon DD') || ': '
             || (v_t->>'attempts') || ' attempts on ' || (v_t->>'accounts') || ' accounts';
  v_desc := (v_t->>'attempts') || ' collection attempts (' || (v_t->>'calls') || ' calls, '
         || (v_t->>'promises') || ' promises to pay) on ' || (v_t->>'days_with_attempts') || ' of '
         || (v_t->>'workdays') || ' workdays; the week before: ' || (v_pt->>'attempts') || ' attempts. '
         || case when v_quiet is null then 'Attempts were logged every workday. '
                 else 'No attempts on: ' || v_quiet || '. ' end
         || 'Queue: ' || (v_t->>'items_worked') || ' of ' || (v_t->>'items_due') || ' items worked, '
         || (v_t->>'items_skipped') || ' closed with a reason, ' || (v_t->>'items_not_worked') || ' not worked. '
         || 'Collected $' || to_char((v_r->>'collected')::numeric,'FM999,999,990')
         || ' (week before $' || to_char((v_pr->>'collected')::numeric,'FM999,999,990') || '), $'
         || to_char((v_r->>'collected_after_attempt')::numeric,'FM999,999,990') || ' of it after an attempt. '
         || 'Past due $' || to_char((v_r->>'past_due_start')::numeric,'FM999,999,990') || ' -> $'
         || to_char((v_r->>'past_due_end')::numeric,'FM999,999,990')
         || case when v_pd_change > 0 then ' (up $' || to_char(v_pd_change,'FM999,999,990') || ')'
                 when v_pd_change < 0 then ' (down $' || to_char(-v_pd_change,'FM999,999,990') || ')'
                 else ' (no change)' end || '. '
         || v_untouched || ' open accounts ($' || to_char(v_untouched_amt,'FM999,999,990')
         || ') have had no attempt in 14+ days. '
         || case when v_work is null then ''
                 else 'Other work: ' || (v_work->>'payments_posted') || ' payments posted ($'
                   || to_char((v_work->>'payments_posted_amount')::numeric,'FM999,999,990') || '), '
                   || (v_work->>'invoice_adjustments') || ' invoice adjustments, '
                   || (v_work->>'tasks_closed') || ' tasks closed. ' end
         || 'MasterCare is reported separately and not credited.';

  if p_dry_run then
    return jsonb_build_object('dry_run', true, 'context_key', v_key, 'title', v_title, 'description', v_desc);
  end if;
  if exists (select 1 from system_alert where context_key = v_key) then
    return jsonb_build_object('dry_run', false, 'created', false, 'reason', 'already sent for this week');
  end if;

  insert into system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
    title, description, action_url, triggered_at, source_entity_type, escalation_status)
  values ('collections_weekly_summary', 'finance', 'low', array['executive_director','app_manager'],
    v_key, v_title, v_desc,
    '/collector-report?start=' || v_start::text || '&end=' || v_end::text,
    now(), 'collections_report', 'none');
  return jsonb_build_object('dry_run', false, 'created', true, 'context_key', v_key);
end $function$;
revoke all on function public.collections_weekly_owner_summary(boolean, date) from public, anon, authenticated;

create or replace function public.mc_lt_followup_sync(
  p_dry_run boolean default true,
  p_today   date    default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_today    date := coalesce(p_today, (now() at time zone 'America/Los_Angeles')::date);
  v_keys     uuid[];
  r          record;
  p          record;
  v_task     uuid;
  v_created  integer := 0;
  v_closed   integer := 0;
  v_raised   integer := 0;
  v_resolved integer := 0;
  v_due_now  integer := 0;
  v_agents   integer := 0;
  v_items    jsonb := '[]'::jsonb;
  v_title    text;
  v_desc     text;
  v_ac       text;
  v_tier     integer;
begin
  perform pg_advisory_xact_lock(hashtext('mc_lt_followup_sync'));

  select coalesce(array_agg(s.followup_key), '{}') into v_keys
    from public.mc_lt_followup_state(v_today) s;

  select count(distinct up.id) into v_agents
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
     and (public.normalize_role(fa.assigned_role) = 'placement_agent'
          or exists (select 1 from jsonb_array_elements_text(
                       case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end) ar(r)
                      where public.normalize_role(ar.r) = 'placement_agent'));

  -- 3a. close tasks whose follow-up is no longer current
  if coalesce(p_dry_run, true) then
    select count(*) into v_closed from public.task t
     where t.task_type = 'mc_lt_followup' and t.status in ('pending', 'rework', 'submitted')
       and not (t.source_entity_id = any (v_keys));
  else
    update public.task t
       set status = 'approved', closed_at = now(), reviewed_at = now(), last_activity_at = now(),
           review_note = 'Closed automatically on ' || to_char(v_today, 'Mon DD') ||
                         ': the follow-up was logged, the step was recorded, or the lead no longer needs it.'
     where t.task_type = 'mc_lt_followup' and t.status in ('pending', 'rework', 'submitted')
       and not (t.source_entity_id = any (v_keys));
    get diagnostics v_closed = row_count;
  end if;

  -- 3b. resolve this feature's alerts whose follow-up is no longer current
  if coalesce(p_dry_run, true) then
    select count(*) into v_resolved from public.system_alert a
     where a.alert_type = 'mc_lt_followup_overdue' and a.resolved_at is null
       and not (split_part(a.context_key, ':', 2) = any (select k::text from unnest(v_keys) k));
  else
    update public.system_alert a
       set resolved_at = now(), resolved_by = 'system', updated_at = now(),
           resolved_notes = 'The follow-up was logged or the step was recorded.'
     where a.alert_type = 'mc_lt_followup_overdue' and a.resolved_at is null
       and not (split_part(a.context_key, ':', 2) = any (select k::text from unnest(v_keys) k));
    get diagnostics v_resolved = row_count;
  end if;

  -- 3c. tasks and escalations for follow-ups that are due
  for r in select * from public.mc_lt_followup_state(v_today) s where s.due_date <= v_today loop
    v_due_now := v_due_now + 1;
    v_items := v_items || jsonb_build_object('lead_id', r.lead_id, 'kind', r.kind, 'due_date', r.due_date);

    for p in
      select distinct on (c.id) c.id, c.role
        from (
          select up.id, public.normalize_role(fa.assigned_role) as role, 0 as pri
            from public.user_profile up
            join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
           where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
             and public.normalize_role(fa.assigned_role) in ('placement_agent', 'resident_services_coordinator')
          union all
          select up.id, 'placement_agent', 1
            from public.user_profile up
            join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
           where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
             and exists (select 1 from jsonb_array_elements_text(
                           case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end) ar(r)
                          where public.normalize_role(ar.r) = 'placement_agent')
        ) c
       order by c.id, c.pri
    loop
      if p.role = 'placement_agent' then
        v_title := 'MasterCare follow-up (' || r.initials || '): ' || r.label;
        v_desc  := r.label || ' for ' || r.lead_name || '. Open the lead: /leads/' || r.lead_id ||
                   E'\nThen log what happened with "Log follow-up" on the MasterCare Long-Term card.';
      else
        v_title := 'Chase placement (' || r.initials || '): ' || r.label;
        v_desc  := 'Placement owes this MasterCare follow-up for ' || r.lead_name || ' (due ' ||
                   to_char(r.due_date, 'Mon DD') || '): ' || lower(left(r.label, 1)) || substr(r.label, 2) ||
                   '. Make sure it happens. Lead: /leads/' || r.lead_id;
      end if;
      v_ac := 'Closes by itself once a follow-up is logged on the lead''s MasterCare Long-Term card, or the step '
              'is recorded (referral accepted, Navigator entered, Wrap approved). Mark done also closes it.';

      if coalesce(p_dry_run, true) then
        if not exists (select 1 from public.task t where t.task_type = 'mc_lt_followup'
                        and t.source_entity_id = r.followup_key and t.assigned_to = p.id) then
          v_created := v_created + 1;
        end if;
      else
        v_task := null;
        insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                                 assigned_to, reviewer_id, status, source_entity_type, source_entity_id,
                                 department, last_activity_at)
        values (v_title, v_desc, v_ac, r.due_date, 'normal', 'auto', 'mc_lt_followup',
                p.id, p.id, 'pending', 'mc_lt_followup', r.followup_key,
                case when p.role = 'resident_services_coordinator' then 'resident_services' end, now())
        on conflict do nothing
        returning id into v_task;
        if v_task is not null then v_created := v_created + 1; end if;
      end if;
    end loop;

    foreach v_tier in array array[2, 5] loop
      if v_today >= public.add_work_days(r.due_date, v_tier) then
        for p in
          select e.user_id from public.mc_lt_escalation_rule e
            join public.user_profile up on up.id = e.user_id
           where e.tier_days = v_tier and up.is_active
        loop
          if not exists (select 1 from public.system_alert a
                          where a.context_key = 'mc_lt_followup:' || r.followup_key || ':' || v_tier || ':' || p.user_id) then
            v_raised := v_raised + 1;
            if not coalesce(p_dry_run, true) then
              insert into public.system_alert (alert_type, alert_domain, severity, assigned_to_user_id,
                                               triggered_at, triggered_by_action, context_key, title, description,
                                               action_url, source_entity_type, source_entity_id, promotable)
              values ('mc_lt_followup_overdue', 'placement', case when v_tier = 5 then 'high' else 'warning' end,
                      p.user_id::text, now(), 'mc_lt_followup_sync',
                      'mc_lt_followup:' || r.followup_key || ':' || v_tier || ':' || p.user_id,
                      'MasterCare follow-up overdue ' || v_tier || '+ business days (' || r.initials || ')',
                      r.label || '. It was due ' || to_char(r.due_date, 'Mon DD') ||
                      ' and no follow-up has been logged on the lead since.',
                      '/leads/' || r.lead_id, 'lead', r.lead_id::text, false);
            end if;
          end if;
        end loop;
      end if;
    end loop;
  end loop;

  return jsonb_build_object('ok', true, 'dry_run', coalesce(p_dry_run, true), 'today', v_today,
                            'due_now', v_due_now, 'tasks_created', v_created, 'tasks_closed', v_closed,
                            'alerts_raised', v_raised, 'alerts_resolved', v_resolved,
                            'placement_agents', v_agents, 'items', v_items);
end;
$$;
revoke all on function public.mc_lt_followup_sync(boolean, date) from public, anon, authenticated;
