-- MC-LT paperwork fixes (owner asks 2026-12-28 training, call 394):
--  1. The MC-LT tasks (Verify Anthem eligibility, Anthem cleared, MasterCare Score reminder, follow-ups) never wrote a
--     task_assigned alert, so the daily task email (send-alert-task-emails) never mentioned them. An AFTER INSERT
--     trigger now writes the same alert every other task creator writes. It can never block the task insert.
--  2. The Score reminder goes to every placement agent (department), not one person.
--  3. Lead -> resident document carry-over used a data-dependent test for the document type; now a fixed list.
-- Writes: system_alert rows for new tasks only; a function replacement each for score reminder and carry-over.

create or replace function public.mc_lt_task_assigned_alert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.task_type in ('mc_lt_followup', 'mc_lt_anthem_verify', 'mc_lt_anthem_cleared', 'mc_lt_score_reminder')
     and new.assigned_to is not null then
    begin
      if not exists (select 1 from public.system_alert a
                      where a.context_key = 'task_assigned_' || new.id::text and a.resolved_at is null) then
        insert into public.system_alert (
          alert_type, alert_domain, severity, assigned_to_user_id,
          title, description, action_url, context_key,
          source_entity_type, source_entity_id, triggered_by_action, escalation_status,
          task_id, promotable)
        values (
          'task_assigned', 'task', 'info', new.assigned_to::text,
          'New task: ' || left(coalesce(new.title, 'MasterCare task'), 160)
            || coalesce(' (due ' || new.due_date::text || ')', ''),
          'Open the task for what to do.',
          '/tasks?task=' || new.id::text, 'task_assigned_' || new.id::text,
          'task', new.id, new.task_type, 'none', new.id, false);
      end if;
    exception when others then
      raise warning 'mc_lt_task_assigned_alert failed for task %: %', new.id, sqlerrm;
    end;
  end if;
  return null;
end $$;
revoke all on function public.mc_lt_task_assigned_alert() from public, anon, authenticated;

drop trigger if exists trg_mc_lt_task_assigned_alert on public.task;
create trigger trg_mc_lt_task_assigned_alert
  after insert on public.task
  for each row execute function public.mc_lt_task_assigned_alert();

create or replace function public.mc_lt_score_reminder_sync(p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r record;
  p record;
  v_created int := 0;
  v_closed int := 0;
  v_task uuid;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  if not coalesce(p_dry_run, true) then
    update public.task t
       set status = 'approved', closed_at = now(), reviewed_at = now(), last_activity_at = now(),
           review_note = 'Closed automatically: the MasterCare Score is checked off or the lead is closed.'
     where t.task_type = 'mc_lt_score_reminder' and t.status in ('pending', 'rework', 'submitted')
       and exists (select 1 from public.mc_lt_track k join public.lead l on l.id = k.lead_id
                    where k.lead_id = t.source_entity_id
                      and (k.mc_score_completed_at is not null or l.status = 'closed_lost'));
    get diagnostics v_closed = row_count;
  end if;

  for r in
    select k.lead_id, l.first_name, l.last_name, l.assigned_agent,
           min(s.sent_at) as first_sent
      from public.mc_lt_track k
      join public.lead l on l.id = k.lead_id
      join public.mc_lt_send_log s on s.track_id = k.id and s.kind = 'wrap' and not s.test_mode
     where k.mc_score_completed_at is null
       and coalesce(l.status, '') <> 'closed_lost'
     group by k.lead_id, l.first_name, l.last_name, l.assigned_agent
    having min(s.sent_at) <= now() - interval '72 hours'
  loop
    -- The whole placement department, not one person (owner request 2026-12-28): whoever is free completes it.
    for p in select distinct up.id
               from public.user_profile up
               join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
              where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
                and public.normalize_role(fa.assigned_role) = 'placement_agent'
    loop
      if coalesce(p_dry_run, true) then
        if not exists (select 1 from public.task t where t.task_type = 'mc_lt_score_reminder'
                        and t.source_entity_id = r.lead_id and t.assigned_to = p.id) then
          v_created := v_created + 1;
        end if;
      else
        v_task := null;
        insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                                 assigned_to, reviewer_id, status, source_entity_type, source_entity_id,
                                 department, last_activity_at)
        values ('Check off the MasterCare Score (' || left(coalesce(r.first_name, ''), 1) || '.' || left(coalesce(r.last_name, ''), 1) || '.)',
                'The Wrap packet went to MasterCare on ' || to_char(r.first_sent at time zone 'America/Los_Angeles', 'Mon DD') ||
                ' and the MasterCare Score is not checked off yet. Open the lead''s MasterCare Long-Term card, then complete the Score online from the link MasterCare emailed (it cannot be attached) and check it off there: /leads/' || r.lead_id,
                'Closes by itself once "Mark MasterCare Score completed" is recorded on the lead. Mark done also closes it.',
                v_today, 'normal', 'auto', 'mc_lt_score_reminder', p.id, p.id, 'pending',
                'mc_lt_score_reminder', r.lead_id, 'placement', now())
        on conflict do nothing
        returning id into v_task;
        if v_task is not null then v_created := v_created + 1; end if;
      end if;
    end loop;
  end loop;

  return jsonb_build_object('dry_run', coalesce(p_dry_run, true), 'would_create_or_created', v_created, 'closed', v_closed);
end $$;

revoke all on function public.mc_lt_score_reminder_sync(boolean) from public, anon, authenticated;

create or replace function public.lead_carry_over(p_lead_id uuid, p_dry_run boolean default true,
                                                  p_allow_unlinked boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_lead      public.lead%rowtype;
  v_res       public.resident%rowtype;
  v_actor     uuid := public.effective_actor_uuid(auth.uid());
  v_pa        public.pre_assessment%rowtype;
  v_body      text := '';
  v_updates   text := '';
  v_note_id   uuid;
  v_doc       record;
  v_doc_type  text;
  v_doc_id    uuid;
  v_trk       public.mc_lt_track%rowtype;
  v_contact   uuid;
  v_keys      text[] := '{}';
  v_key       text;
  v_flag      text;
  v_flag_id   uuid;
  v_rhf       uuid;
  v_notes     int := 0; v_docs int := 0; v_navs int := 0; v_flags int := 0;
  v_items     jsonb := '[]'::jsonb;
  r           record;
begin
  select * into v_lead from public.lead where id = p_lead_id;
  if v_lead.id is null then return jsonb_build_object('ok', false, 'error', 'lead_not_found'); end if;
  if v_lead.converted_resident_id is null then return jsonb_build_object('ok', false, 'error', 'lead_not_converted'); end if;
  select * into v_res from public.resident where id = v_lead.converted_resident_id;
  if v_res.id is null then return jsonb_build_object('ok', false, 'error', 'resident_not_found'); end if;
  -- The resident must really come from this lead. p_allow_unlinked (backfill only, never the trigger) also accepts a
  -- resident converted before source_lead_id existed (2026-10-29): source_lead_id NULL and no OTHER lead linked to it.
  if v_res.source_lead_id is distinct from v_lead.id and v_lead.reactivated_existing_resident_at is null
     and not (p_allow_unlinked and v_res.source_lead_id is null
              and not exists (select 1 from public.lead o where o.converted_resident_id = v_res.id and o.id <> v_lead.id)) then
    return jsonb_build_object('ok', false, 'error', 'resident_not_from_this_lead');
  end if;

  -- Newest completed pre-assessment written on the lead (lead-phase rows carry resident_id = lead id).
  select * into v_pa from public.pre_assessment
   where resident_id = v_lead.id order by completed_at desc nulls last, created_at desc limit 1;

  -- 1. NOTES ------------------------------------------------------------------------------------------------------
  if not exists (select 1 from public.lead_carry_over_item where lead_id = v_lead.id and kind = 'notes' and source_key = 'lead') then
    if coalesce(btrim(v_lead.notes), '') <> '' then
      v_body := v_body || E'Lead notes:\n' || btrim(v_lead.notes) || E'\n\n';
    end if;
    for r in select occurred_at, detail from public.lead_event
              where lead_id = v_lead.id and event_type = 'working_update' and coalesce(btrim(detail), '') <> ''
              order by occurred_at loop
      v_updates := v_updates || '- ' || to_char(r.occurred_at at time zone 'America/Los_Angeles', 'Mon DD, YYYY') || ': '
                   || btrim(r.detail) || E'\n';
    end loop;
    if v_updates <> '' then v_body := v_body || E'Working updates:\n' || v_updates || E'\n'; end if;
    if coalesce(btrim(v_pa.summary_notes), '') <> '' then
      v_body := v_body || E'Pre-assessment summary:\n' || btrim(v_pa.summary_notes) || E'\n\n';
    end if;
    if coalesce(btrim(v_pa.internal_agent_notes), '') <> '' then
      v_body := v_body || E'Placement agent notes:\n' || btrim(v_pa.internal_agent_notes) || E'\n\n';
    end if;
    if v_body <> '' then
      v_body := E'Carried over from the lead at conversion.\n\n' || btrim(v_body, E'\n');
      v_notes := 1;
      v_items := v_items || jsonb_build_object('kind', 'notes', 'chars', length(v_body));
      if not p_dry_run then
        insert into public.resident_note (resident_id, llc_id, note_type, body, author_user_id, author_role, pinned)
        values (v_res.id, v_res.llc_id, 'administrative', v_body, v_actor, 'system', false)
        returning id into v_note_id;
        insert into public.lead_carry_over_item (lead_id, resident_id, kind, source_key, target_id, created_by)
        values (v_lead.id, v_res.id, 'notes', 'lead', v_note_id, v_actor);
      end if;
    end if;
  end if;

  -- 2. DOCUMENTS --------------------------------------------------------------------------------------------------
  for v_doc in select * from public.lead_document d where d.lead_id = v_lead.id and d.file_url is not null order by d.uploaded_at loop
    continue when exists (select 1 from public.lead_carry_over_item
                           where lead_id = v_lead.id and kind = 'document' and source_key = v_doc.id::text);
    -- Fixed list, not "does the resident side already hold one of this type" (that test sent the first
    -- medications list, approved SBA, eligibility proof and referral on any fresh database to 'other').
    v_doc_type := case when v_doc.document_type in ('lic_602', 'rate_justification', 'poi_charity_letter',
                         'discharge_paperwork', 'medications_list', 'wrap_packet_other', 'mc_scorecard',
                         'approved_sba', 'anthem_eligibility_proof', 'mc_referral')
                       or exists (select 1 from public.resident_document rd where rd.document_type = v_doc.document_type)
                       then v_doc.document_type else 'other' end;
    v_docs := v_docs + 1;
    v_items := v_items || jsonb_build_object('kind', 'document', 'source', v_doc.id, 'type', v_doc_type);
    if not p_dry_run then
      insert into public.resident_document (resident_id, document_type, document_name, file_url, uploaded_at, uploaded_by)
      values (v_res.id, v_doc_type,
              'From lead: ' || coalesce(nullif(btrim(v_doc.document_name), ''), v_doc.document_type, 'document'),
              v_doc.file_url, coalesce(v_doc.uploaded_at, now()), v_doc.uploaded_by)
      returning id into v_doc_id;
      insert into public.lead_carry_over_item (lead_id, resident_id, kind, source_key, target_id, created_by)
      values (v_lead.id, v_res.id, 'document', v_doc.id::text, v_doc_id, v_actor);
    end if;
  end loop;

  -- 3. NAVIGATOR --------------------------------------------------------------------------------------------------
  select * into v_trk from public.mc_lt_track where lead_id = v_lead.id;
  if v_trk.id is not null and coalesce(btrim(v_trk.navigator_name), '') <> ''
     and not exists (select 1 from public.lead_carry_over_item where lead_id = v_lead.id and kind = 'navigator' and source_key = 'mc_lt_track')
     and not exists (select 1 from public.resident_contact c where c.resident_id = v_res.id and c.type = 'mastercare_navigator'
                       and lower(btrim(c.name)) = lower(btrim(v_trk.navigator_name))) then
    v_navs := 1;
    v_items := v_items || jsonb_build_object('kind', 'navigator');
    if not p_dry_run then
      insert into public.resident_contact (resident_id, name, relationship, phone, email, type, notes)
      values (v_res.id, btrim(v_trk.navigator_name), 'MasterCare Navigator', nullif(btrim(v_trk.navigator_phone), ''),
              nullif(btrim(v_trk.navigator_email), ''), 'mastercare_navigator', 'From the lead')
      returning id into v_contact;
      insert into public.lead_carry_over_item (lead_id, resident_id, kind, source_key, target_id, created_by)
      values (v_lead.id, v_res.id, 'navigator', 'mc_lt_track', v_contact, v_actor);
    end if;
  end if;

  -- 4. HEALTH FLAGS -----------------------------------------------------------------------------------------------
  if v_pa.id is not null then
    if v_pa.flag_dementia then v_keys := v_keys || 'dementia'; end if;
    if v_pa.flag_alzheimers then v_keys := v_keys || 'alzheimers'; end if;
    if v_pa.flag_sundowning then v_keys := v_keys || 'sundowning'; end if;
    if v_pa.flag_fall_risk then v_keys := v_keys || 'fall_risk'; end if;
    if v_pa.flag_aggressive then v_keys := v_keys || 'aggressive'; end if;
    if v_pa.flag_wandering then v_keys := v_keys || 'wandering'; end if;
    if v_pa.flag_hospice then v_keys := v_keys || 'hospice'; end if;
    if v_pa.flag_bedridden then v_keys := v_keys || 'bedridden'; end if;
    if v_pa.flag_oxygen then v_keys := v_keys || 'oxygen'; end if;
    if v_pa.flag_wound_care then v_keys := v_keys || 'wound_care'; end if;
    if v_pa.flag_catheter then v_keys := v_keys || 'catheter'; end if;
    if v_pa.flag_dialysis then v_keys := v_keys || 'dialysis'; end if;
    if v_pa.flag_two_person_transfer then v_keys := v_keys || 'two_person_transfer'; end if;
    if v_pa.flag_insulin_dependent then v_keys := v_keys || 'insulin_dependent'; end if;
    if v_pa.flag_tube_feeding then v_keys := v_keys || 'tube_feeding'; end if;
    if coalesce(btrim(v_pa.allergies), '') <> ''
       and lower(regexp_replace(btrim(v_pa.allergies), '[^a-zA-Z/ ]', '', 'g'))
           not in ('none', 'nka', 'nkda', 'na', 'n/a', 'no', 'no known allergies', 'no known drug allergies', 'unknown') then
      v_keys := v_keys || 'allergy';
    end if;
  end if;
  for r in select condition_code from public.lead_condition where lead_id = v_lead.id and present loop
    v_keys := v_keys || r.condition_code;
  end loop;

  foreach v_key in array v_keys loop
    v_flag := public.lead_carry_over_flag_name(v_key);
    continue when v_flag is null;
    continue when exists (select 1 from public.lead_carry_over_item
                           where lead_id = v_lead.id and kind = 'health_flag' and source_key = v_flag);
    continue when exists (select 1 from public.resident_health_flag rhf
                           where rhf.resident_id = v_res.id and lower(btrim(rhf.health_flag_name)) = lower(v_flag));
    continue when v_items @> jsonb_build_array(jsonb_build_object('kind', 'health_flag', 'flag', v_flag));
    v_flags := v_flags + 1;
    v_items := v_items || jsonb_build_object('kind', 'health_flag', 'flag', v_flag);
    if not p_dry_run then
      select id, name into v_flag_id, v_flag from public.health_flag where lower(btrim(name)) = lower(v_flag)
       order by created_at limit 1;
      if v_flag_id is null then
        v_flag := public.lead_carry_over_flag_name(v_key);
        insert into public.health_flag (name) values (v_flag) returning id into v_flag_id;
      end if;
      insert into public.resident_health_flag (resident_id, health_flag_id, health_flag_name)
      values (v_res.id, v_flag_id, v_flag) returning id into v_rhf;
      insert into public.lead_carry_over_item (lead_id, resident_id, kind, source_key, target_id, created_by)
      values (v_lead.id, v_res.id, 'health_flag', public.lead_carry_over_flag_name(v_key), v_rhf, v_actor);
      v_flag_id := null;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'dry_run', p_dry_run, 'lead_id', v_lead.id, 'resident_id', v_res.id,
                            'notes', v_notes, 'documents', v_docs, 'navigator', v_navs, 'health_flags', v_flags,
                            'items', v_items);
end;
$fn$;
revoke all on function public.lead_carry_over(uuid, boolean, boolean) from public, anon, authenticated;
