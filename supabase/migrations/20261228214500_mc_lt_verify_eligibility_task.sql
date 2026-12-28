-- MasterCare Long-Term: a "Verify Anthem eligibility" task for the RSC once the pre-assessment is done.
--
-- Before this, a track sitting at Verify Anthem eligibility made no task at all: mc_lt_followup_state only
-- knew referral_accepted, find_navigator and navigator_checkin, all after the referral was sent.
--
-- Rule (owner decision 2026-12-28: "after pre-assessment is done"):
--   * new follow-up kind 'verify_eligibility': the track is at stage verify_eligibility, no referral sent yet,
--     and lead.pre_assessment_completed_at is set. Due 1 work day after the pre-assessment date (Pacific).
--   * it goes to the RSC only (primary role resident_services_coordinator, or that role as a backup in
--     additional_roles), department resident_services; no placement copy and no "chase" copy.
--   * no 2 / 5 work day escalation alerts for this kind (those say "no follow-up has been logged", which does
--     not fit). Mark done closes it and does NOT log a MasterCare follow-up attempt (department is set).
--   * it closes by itself when the card leaves Verify Anthem eligibility (the key drops out of the state).
--   * a row trigger on lead runs the sync when pre_assessment_completed_at changes, so the task appears when
--     the pre-assessment is saved, not the next morning.
-- Every other kind, recipient, cadence and escalation is byte-for-byte what it was.

create or replace function public.mc_lt_followup_state(p_today date default null::date)
returns table(track_id uuid, lead_id uuid, kind text, label text, base_date date, due_date date, followup_key uuid,
              lead_name text, initials text)
language sql
stable security definer
set search_path = public, pg_temp
as $function$
  with t as (
    select tr.*,
           btrim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) as lead_name,
           upper(left(btrim(coalesce(l.first_name, '')), 1)) || '.' ||
           upper(left(btrim(coalesce(l.last_name, '')), 1)) || '.' as initials,
           l.pre_assessment_completed_at,
           (select max(e.created_at) from public.mc_lt_track_event e
             where e.track_id = tr.id and e.event_type = 'followup_attempt') as last_attempt_at
      from public.mc_lt_track tr
      join public.lead l on l.id = tr.lead_id
     where coalesce(l.status, '') not in ('closed_lost', 'on_hold_recheck')
       and public.is_mc_lt_lead(tr.lead_id)
       and tr.wrap_approved_at is null
  ),
  k as (
    select t.*,
           case
             when t.navigator_known_at is not null then 'navigator_checkin'
             when t.wrap_submitted_at  is not null then 'find_navigator'
             when t.referral_sent_at   is not null and t.referral_accepted_at is null then 'referral_accepted'
             when t.stage = 'verify_eligibility' and t.referral_sent_at is null
                  and t.pre_assessment_completed_at is not null then 'verify_eligibility'
           end as kind,
           case
             when t.navigator_known_at is not null then greatest(t.navigator_known_at, t.last_attempt_at)
             when t.wrap_submitted_at  is not null then greatest(t.wrap_submitted_at, t.last_attempt_at)
             when t.referral_sent_at   is not null then greatest(t.referral_sent_at, t.last_attempt_at)
             when t.stage = 'verify_eligibility' then t.pre_assessment_completed_at
           end as base_at
      from t
  ),
  d as (
    select k.*,
           (k.base_at at time zone 'America/Los_Angeles')::date as base_date,
           public.add_work_days((k.base_at at time zone 'America/Los_Angeles')::date,
                                case k.kind when 'navigator_checkin' then 5
                                            when 'find_navigator'    then 10
                                            when 'verify_eligibility' then 1
                                            else 2 end) as due_date
      from k
     where k.kind is not null
  )
  select d.id, d.lead_id, d.kind,
         case d.kind
           when 'referral_accepted' then 'Ask MasterCare whether the referral was accepted'
           when 'find_navigator'    then 'Find out who the assigned MasterCare Navigator is'
           when 'navigator_checkin' then 'Weekly check-in with the Navigator until the Wrap is approved'
           when 'verify_eligibility' then 'Verify Anthem eligibility'
         end,
         d.base_date, d.due_date,
         md5(d.id::text || ':' || d.kind || ':' || d.due_date::text)::uuid,
         d.lead_name, d.initials
    from d;
$function$;

revoke all on function public.mc_lt_followup_state(date) from public, anon, authenticated;
grant execute on function public.mc_lt_followup_state(date) to service_role;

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
  for r in select * from public.mc_lt_followup_state(v_today) s
             where s.due_date <= v_today or s.kind = 'verify_eligibility' loop  -- the RSC gets hers at once, due next work day
    v_due_now := v_due_now + 1;
    v_items := v_items || jsonb_build_object('lead_id', r.lead_id, 'kind', r.kind, 'due_date', r.due_date);

    for p in
      select distinct on (c.id) c.id, c.role
        from (
          -- 'verify_eligibility' is the RSC's own job: RSC (primary or backup role) only, no placement copy
          select up.id, 'rsc_verify'::text as role, 0 as pri
            from public.user_profile up
            join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
           where r.kind = 'verify_eligibility'
             and up.is_active and not coalesce(up.exclude_from_task_assignment, false)
             and (public.normalize_role(fa.assigned_role) = 'resident_services_coordinator'
                  or exists (select 1 from jsonb_array_elements_text(
                               case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end) ar(r)
                              where public.normalize_role(ar.r) = 'resident_services_coordinator'))
          union all
          select * from (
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
          ) other where r.kind <> 'verify_eligibility'
        ) c
       order by c.id, c.pri
    loop
      if p.role = 'rsc_verify' then
        v_title := 'Verify Anthem eligibility (' || r.initials || ')';
        v_desc  := 'The pre-assessment for ' || r.lead_name || ' is done. Check in Availity that Anthem is active, '
                   'then move the MasterCare Long-Term card to Submit Referral Packet. Open the lead: /leads/' || r.lead_id;
      elsif p.role = 'placement_agent' then
        v_title := 'MasterCare follow-up (' || r.initials || '): ' || r.label;
        v_desc  := r.label || ' for ' || r.lead_name || '. Open the lead: /leads/' || r.lead_id ||
                   E'\nThen log what happened with "Log follow-up" on the MasterCare Long-Term card.';
      else
        v_title := 'Chase placement (' || r.initials || '): ' || r.label;
        v_desc  := 'Placement owes this MasterCare follow-up for ' || r.lead_name || ' (due ' ||
                   to_char(r.due_date, 'Mon DD') || '): ' || lower(left(r.label, 1)) || substr(r.label, 2) ||
                   '. Make sure it happens. Lead: /leads/' || r.lead_id;
      end if;
      v_ac := case when p.role = 'rsc_verify' then
                'Closes by itself once the MasterCare Long-Term card moves past Verify Anthem eligibility. Mark done also closes it.'
              else 'Closes by itself once a follow-up is logged on the lead''s MasterCare Long-Term card, or the step '
              'is recorded (referral accepted, Navigator entered, Wrap approved). Mark done also closes it.' end;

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
                case when p.role in ('resident_services_coordinator', 'rsc_verify') then 'resident_services' end, now())
        on conflict do nothing
        returning id into v_task;
        if v_task is not null then v_created := v_created + 1; end if;
      end if;
    end loop;

    foreach v_tier in array array[2, 5] loop
      if r.kind <> 'verify_eligibility' and v_today >= public.add_work_days(r.due_date, v_tier) then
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

drop trigger if exists trg_lead_mc_lt_followup_sync on public.lead;
create trigger trg_lead_mc_lt_followup_sync
  after update of pre_assessment_completed_at on public.lead
  for each row
  when (old.pre_assessment_completed_at is distinct from new.pre_assessment_completed_at)
  execute function public.mc_lt_followup_sync_trigger();

notify pgrst, 'reload schema';
