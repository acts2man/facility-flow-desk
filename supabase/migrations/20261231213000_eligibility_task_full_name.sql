set local lock_timeout = '3s';
-- Tasks that check eligibility show the person's FULL name in the title (owner request 2026-12-30).
-- Before, the MasterCare Long-Term "Verify Anthem eligibility" task showed initials only, e.g. "(C.B.)".
-- Two creators of that task exist and both are changed here (bodies are the latest committed ones plus the
-- one title line): mc_lt_anthem_task_trigger() (20261231080000) and mc_lt_followup_sync() (20261229013000).
-- Other eligibility tasks already carry the name: the monthly "Verify Anthem coverage - <name>" task (20260909120100)
-- and the weekly insurance check is a screen, not a per-person task. The "Anthem is active (initials): submit the
-- referral packet" and follow-up tasks are not eligibility checks and are unchanged.
-- Open "Verify Anthem eligibility" tasks are renamed in place (live had none on 2026-12-30). Task rows only; no alert,
-- email or billing object is touched.

create or replace function public.mc_lt_anthem_task_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_name text; v_ini text; p record; v_due date;
begin
  begin
    select btrim(coalesce(l.first_name,'') || ' ' || coalesce(l.last_name,'')),
           upper(left(btrim(coalesce(l.last_name,'')), 1)) || '.'
      into v_name, v_ini from public.lead l where l.id = new.lead_id;
    v_due := public.add_work_days((now() at time zone 'America/Los_Angeles')::date, 1);

    if tg_op = 'INSERT' and new.stage = 'verify_eligibility' then
      for p in
        select distinct up.id from public.user_profile up
          join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
         where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
           and (public.normalize_role(fa.assigned_role) = 'resident_services_coordinator'
                or exists (select 1 from jsonb_array_elements_text(
                             case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end) x
                            where public.normalize_role(x) = 'resident_services_coordinator'))
      loop
        insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                                 assigned_to, reviewer_id, status, source_entity_type, source_entity_id,
                                 department, last_activity_at)
        values ('Verify Anthem eligibility: ' || coalesce(nullif(v_name, ''), v_ini),
                'Check ' || coalesce(v_name, 'this lead') || ' on the Availity portal. Lead: /leads/' || new.lead_id ||
                E'\nIf Anthem is active: open the lead and move the MasterCare Long-Term track to Submit Referral Packet (placement is told automatically).' ||
                E'\nIf not active: log a follow-up note on the MasterCare Long-Term card and tell the placement agent.',
                'Closes by itself when the track moves to Submit Referral Packet. Mark done also closes it.',
                v_due, 'normal', 'auto', 'mc_lt_anthem_verify', p.id, p.id, 'pending',
                'mc_lt_anthem_verify', new.lead_id, 'resident_services', now())
        on conflict do nothing;
      end loop;
    elsif tg_op = 'UPDATE' and old.stage = 'verify_eligibility' and new.stage = 'referral_packet' then
      update public.task t
         set status = 'approved', closed_at = now(), reviewed_at = now(), last_activity_at = now(),
             review_note = 'Closed automatically: Anthem eligibility was checked and the track moved on.'
       where t.task_type = 'mc_lt_anthem_verify' and t.source_entity_id = new.lead_id
         and t.status in ('pending', 'rework', 'submitted');
      for p in select r.user_id as id from public.lead_agent_task_recipients(new.lead_id, null) r
      loop
        insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                                 assigned_to, reviewer_id, status, source_entity_type, source_entity_id,
                                 department, last_activity_at)
        values ('Anthem is active (' || v_ini || '): submit the referral packet',
                'Anthem eligibility is cleared for ' || coalesce(v_name, 'this lead') ||
                '. Upload the referral document and send it from the MasterCare Long-Term card. Lead: /leads/' || new.lead_id,
                'Mark done once the referral packet is sent.',
                (now() at time zone 'America/Los_Angeles')::date, 'normal', 'auto', 'mc_lt_anthem_cleared', p.id, p.id,
                'pending', 'mc_lt_anthem_cleared', new.lead_id, 'placement', now())
        on conflict do nothing;
      end loop;
    end if;
  exception when others then
    raise warning 'mc_lt_anthem_task_trigger failed: %', sqlerrm;
  end;
  return null;
end;
$fn$;

revoke all on function public.mc_lt_anthem_task_trigger() from public, anon, authenticated;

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
  v_want     uuid[];
  v_n        integer;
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
    v_want := '{}';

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
          -- Resident Services chase copy (primary role), unchanged
          select up.id, 'resident_services_coordinator'::text as role, 0 as pri
            from public.user_profile up
            join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
           where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
             and public.normalize_role(fa.assigned_role) = 'resident_services_coordinator'
          union all
          -- the placement copy (owner 2026-12-28): Mike + Jose until 2027-01-01, then the lead's own agent
          select x.user_id, 'placement_agent'::text, 1
            from public.lead_agent_task_recipients(r.lead_id, v_today) x
          ) other where r.kind <> 'verify_eligibility'
        ) c
       order by c.id, c.pri
    loop
      v_want := v_want || p.id;
      if p.role = 'rsc_verify' then
        v_title := 'Verify Anthem eligibility: ' || coalesce(nullif(btrim(r.lead_name), ''), r.initials);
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

    -- a copy held by someone who is no longer a recipient (e.g. a backup placement agent before 2026-12-28) closes
    if coalesce(p_dry_run, true) then
      select count(*) into v_n from public.task t
       where t.task_type = 'mc_lt_followup' and t.status in ('pending', 'rework', 'submitted')
         and t.source_entity_id = r.followup_key and not (t.assigned_to = any (v_want));
    else
      update public.task t
         set status = 'approved', closed_at = now(), reviewed_at = now(), last_activity_at = now(),
             review_note = 'Closed automatically: this follow-up now goes to the lead''s placement agent.'
       where t.task_type = 'mc_lt_followup' and t.status in ('pending', 'rework', 'submitted')
         and t.source_entity_id = r.followup_key and not (t.assigned_to = any (v_want));
      get diagnostics v_n = row_count;
    end if;
    v_closed := v_closed + v_n;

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

update public.task t
   set title = 'Verify Anthem eligibility: ' || btrim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, ''))
  from public.lead l
 where t.task_type = 'mc_lt_anthem_verify' and l.id = t.source_entity_id
   and t.status in ('pending', 'rework', 'submitted')
   and btrim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) <> ''
   and t.title like 'Verify Anthem eligibility (%';

notify pgrst, 'reload schema';
