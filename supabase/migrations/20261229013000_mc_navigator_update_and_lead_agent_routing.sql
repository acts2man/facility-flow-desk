-- MasterCare Navigator update email + lead tasks follow the lead's agent (owner, 2026-12-28).
--
-- 1. mc_lt_record_navigator_update(): the ONLY writer for the "Ask the Navigator for an update" email that the edge
--    function mc-navigator-update sends from the lead card. service_role only. A real send is logged as a follow-up
--    attempt, so it closes the open MasterCare follow-up task and restarts its clock (owner: pressing it counts as an
--    attempt; escalation is unchanged). A test send is logged as a note and counts for nothing.
-- 2. mc_lt_followup_sync(): the placement copy of each MasterCare follow-up now goes to
--    lead_agent_task_recipients(lead) (migration 20261229011000): Mike + Jose until 2027-01-01, then the lead's own
--    Senior Advisor (falls back to both when blank, unmatched or inactive). Before this it went to every holder of the
--    placement_agent role, primary or backup. The Resident Services chase copy and the eligibility task are unchanged.
--    A copy held by someone who is no longer a recipient is closed with a note.
-- 3. lead_followup_set(): the default route (placement department) uses the same recipients. Other routes unchanged.

-- ── 1. the Navigator update email's record ─────────────────────────────────────────────────────────────────────────
create or replace function public.mc_lt_record_navigator_update(
  p_lead_id           uuid,
  p_actor             uuid,
  p_send_id           uuid,
  p_to                text,
  p_subject           text,
  p_test_mode         boolean,
  p_resend_message_id text    default null,
  p_dry_run           boolean default true
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_t    public.mc_lt_track;
  v_id   uuid;
  v_test boolean := coalesce(p_test_mode, false);
begin
  if not public.mc_lt_actor_can_use(p_actor) then
    raise exception 'Your login cannot email the MasterCare Navigator.' using errcode = '42501';
  end if;
  if not public.is_mc_lt_lead(p_lead_id) then
    raise exception 'This lead is not on MasterCare Long-Term.' using errcode = '22023';
  end if;
  if p_send_id is null then
    raise exception 'This send has no id. Open the dialog again.' using errcode = '22023';
  end if;
  select * into v_t from public.mc_lt_track where lead_id = p_lead_id;
  if not found then
    raise exception 'This lead has no MasterCare Long-Term track yet.' using errcode = '22023';
  end if;
  if v_t.wrap_submitted_at is null then
    raise exception 'Submit the Wrap packet first. The Navigator update is for after it is submitted.' using errcode = '22023';
  end if;
  if v_t.wrap_approved_at is not null then
    raise exception 'The Wrap is already approved. No update is needed.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(v_t.navigator_email, '')), '') is null then
    raise exception 'Add the Navigator''s email on the card first.' using errcode = '22023';
  end if;
  if not v_test and lower(btrim(coalesce(p_to, ''))) <> lower(btrim(v_t.navigator_email)) then
    raise exception 'The Navigator''s email changed. Open the dialog again.' using errcode = '22023';
  end if;

  -- the same send recorded twice (a retry) answers with the first record
  select e.id into v_id from public.mc_lt_track_event e
   where e.track_id = v_t.id and e.metadata ->> 'navigator_update_send_id' = p_send_id::text
   limit 1;
  if v_id is not null then
    return jsonb_build_object('ok', true, 'already_recorded', true, 'event_id', v_id);
  end if;

  if coalesce(p_dry_run, true) then
    return jsonb_build_object('ok', true, 'dry_run', true, 'counts_as_attempt', not v_test);
  end if;

  insert into public.mc_lt_track_event (track_id, event_type, notes, actor_user_id, metadata)
  values (v_t.id,
          case when v_test then 'note' else 'followup_attempt' end,
          case when v_test then 'Test of the Navigator update email (sent only to the sender).'
               else 'Emailed the Navigator asking for a case update and any documents still needed.' end,
          public.effective_actor_uuid(p_actor),
          jsonb_build_object('via', 'navigator_update_email', 'navigator_update_send_id', p_send_id::text,
                             'test_mode', v_test, 'to', btrim(coalesce(p_to, '')), 'subject', p_subject,
                             'resend_message_id', p_resend_message_id,
                             'stage', v_t.stage, 'attempt_on', public.mc_lt_today()))
  returning id into v_id;

  return jsonb_build_object('ok', true, 'dry_run', false, 'event_id', v_id, 'counts_as_attempt', not v_test);
end;
$$;

revoke all on function public.mc_lt_record_navigator_update(uuid, uuid, uuid, text, text, boolean, text, boolean)
  from public, anon, authenticated;
grant execute on function public.mc_lt_record_navigator_update(uuid, uuid, uuid, text, text, boolean, text, boolean)
  to service_role;

-- ── 2. MasterCare follow-ups: the placement copy goes to the lead's agent ─────────────────────────────────────────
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

-- ── 3. lead follow-ups: the default route uses the lead's agent ────────────────────────────────────────────────────
create or replace function public.lead_followup_recipients_for_lead(p_lead_id uuid, p_kind text, p_value text)
returns table(user_id uuid, full_name text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select up.id,
         coalesce(nullif(btrim(btrim(coalesce(up.first_name, '')) || ' ' || btrim(coalesce(up.last_name, ''))), ''),
                  'Unnamed user')
    from public.lead_agent_task_recipients(p_lead_id) x
    join public.user_profile up on up.id = x.user_id
   where coalesce(p_kind, 'department') = 'department' and coalesce(p_value, 'placement') = 'placement'
  union
  select x.user_id, x.full_name
    from public.lead_followup_recipients(p_kind, p_value) x
   where not (coalesce(p_kind, 'department') = 'department' and coalesce(p_value, 'placement') = 'placement');
$$;

revoke all on function public.lead_followup_recipients_for_lead(uuid, text, text) from public, anon, authenticated;

create or replace function public.lead_followup_set(
  p_lead_id     uuid,
  p_due_date    date,
  p_note        text    default null,
  p_route_kind  text    default null,
  p_route_value text    default null,
  p_dry_run     boolean default true
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_lead      record;
  v_kind      text := nullif(btrim(coalesce(p_route_kind, '')), '');
  v_value     text := nullif(btrim(coalesce(p_route_value, '')), '');
  v_today     date := (now() at time zone 'America/Los_Angeles')::date;
  v_actor     uuid := public.effective_actor_uuid(auth.uid());
  v_name      text;
  v_initials  text;
  v_note      text := nullif(btrim(coalesce(p_note, '')), '');
  v_cancelled integer := 0;
  v_created   integer := 0;
  v_people    jsonb := '[]'::jsonb;
  r           record;
  v_task      uuid;
begin
  if not public.can_access_pipeline() then
    raise exception 'Only pipeline staff can set lead follow-ups.' using errcode = '42501';
  end if;

  select l.id, l.first_name, l.last_name, l.status into v_lead from public.lead l where l.id = p_lead_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'This lead was not found.');
  end if;

  -- The default route is the placement department; store NULL for it.
  if v_kind is null then
    v_kind := 'department'; v_value := 'placement';
  end if;
  if v_kind not in ('department', 'role', 'person') then
    return jsonb_build_object('ok', false, 'error', 'Choose a department, a role or a person.');
  end if;
  if v_value is null then
    return jsonb_build_object('ok', false, 'error', 'Choose who should get this follow-up.');
  end if;
  if v_kind = 'department' and public.lead_followup_department_role(v_value) is null then
    return jsonb_build_object('ok', false, 'error', 'That department is not one follow-ups can go to.');
  end if;
  if v_kind = 'role' then v_value := public.normalize_role(v_value); end if;

  if p_due_date is not null then
    if v_lead.status in ('placed', 'closed_lost') then
      return jsonb_build_object('ok', false, 'error', 'This lead is placed or closed, so it needs no follow-up.');
    end if;
    if p_due_date < v_today then
      return jsonb_build_object('ok', false, 'error', 'The follow-up date cannot be in the past.');
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', x.user_id, 'name', x.full_name) order by x.full_name), '[]'::jsonb)
      into v_people from public.lead_followup_recipients_for_lead(p_lead_id, v_kind, v_value) x;
    if jsonb_array_length(v_people) = 0 then
      return jsonb_build_object('ok', false, 'error',
        'Nobody active holds that ' || case when v_kind = 'person' then 'login' else 'role' end ||
        ' right now. Choose someone else.');
    end if;
  end if;

  v_name := btrim(coalesce(v_lead.first_name, '') || ' ' || coalesce(v_lead.last_name, ''));
  v_initials := upper(left(coalesce(v_lead.first_name, ''), 1) || left(coalesce(v_lead.last_name, ''), 1));
  if v_initials = '' then v_initials := '?'; end if;

  if coalesce(p_dry_run, true) then
    select count(*) into v_cancelled from public.task t
     where t.task_type = 'lead_followup' and t.source_entity_id = p_lead_id
       and t.status in ('pending', 'rework', 'submitted');
    return jsonb_build_object('ok', true, 'dry_run', true, 'route_kind', v_kind, 'route_value', v_value,
                              'recipients', v_people, 'would_cancel', v_cancelled,
                              'would_create', case when p_due_date is null then 0 else jsonb_array_length(v_people) end);
  end if;

  perform pg_advisory_xact_lock(hashtext('lead_followup_set:' || p_lead_id::text));

  update public.task t
     set status = 'cancelled', closed_at = now(), last_activity_at = now(),
         review_note = case when p_due_date is null
                            then 'Cancelled: the follow-up date was cleared on the lead.'
                            else 'Replaced by a newer follow-up on the lead.' end
   where t.task_type = 'lead_followup' and t.source_entity_id = p_lead_id
     and t.status in ('pending', 'rework', 'submitted');
  get diagnostics v_cancelled = row_count;

  update public.lead l
     set followup_route_kind  = case when v_kind = 'department' and v_value = 'placement' then null else v_kind end,
         followup_route_value = case when v_kind = 'department' and v_value = 'placement' then null else v_value end
   where l.id = p_lead_id;

  if p_due_date is not null then
    for r in select * from public.lead_followup_recipients_for_lead(p_lead_id, v_kind, v_value) loop
      v_task := null;
      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                               department, last_activity_at)
      values ('Lead follow-up (' || v_initials || ')',
              'Follow up with ' || coalesce(nullif(v_name, ''), 'this lead') || ' on ' || to_char(p_due_date, 'Mon DD') || '.' ||
                coalesce(E'\nNote: ' || v_note, '') || E'\nOpen the lead: /leads/' || p_lead_id,
              'Follow up with the lead, log a Working Update on it, then mark this done. '
              'If others got the same follow-up, theirs closes too.',
              p_due_date, 'normal', 'auto', 'lead_followup',
              r.user_id, v_actor, r.user_id, 'pending', 'lead', p_lead_id,
              -- task.department has its own CHECK (resident_services / accounting / office)
              case when v_kind = 'department' and v_value in ('resident_services', 'accounting') then v_value end, now())
      on conflict do nothing
      returning id into v_task;
      if v_task is not null then v_created := v_created + 1; end if;
    end loop;
  end if;

  return jsonb_build_object('ok', true, 'dry_run', false, 'route_kind', v_kind, 'route_value', v_value,
                            'recipients', v_people, 'cancelled', v_cancelled, 'created', v_created);
end;
$$;

revoke all on function public.lead_followup_set(uuid, date, text, text, text, boolean) from public, anon;
grant execute on function public.lead_followup_set(uuid, date, text, text, text, boolean) to authenticated;
