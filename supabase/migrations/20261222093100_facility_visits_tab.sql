-- ─────────────────────────────────────────────────────────────────────────────
-- Care-home "Licensing & Ombudsman Visits" tab (owner request 2026-12-18, built 2026-12-22).
--
-- Reuses the CCLD visit tables (facility_licensing_visit + facility_licensing_deficiency) instead of
-- starting a second visit table. Adds:
--   * visit_agency ('licensing' | 'ombudsman') and cited (true / false; NULL on rows saved before this)
--   * a citation's responsible person (CRM login or a typed name), its task, and when leadership was told
--   * public.can_use_facility_visits(facility): the five seats that already read the CCLD tables
--     (is_facility_licensing_access()) PLUS an Administrator Overseer, for her own homes only
--   * READ for an overseer on those two tables, home-scoped. She still writes nothing directly.
--   * public.facility_visit_save(): the one door the new tab writes through. It saves the visit and its
--     citations, keeps ONE task per citation (assigned to the responsible CRM person, due the day before the
--     correction due date), and tells leadership once when a citation is first recorded.
--   * public.facility_visit_responsible_candidates(): the people who can be named responsible.
--
-- Not changed: who may read facility_license (PINs, portal logins), allegations, penalties, or the
-- licensing_visit documents and their storage objects. An overseer gets none of those.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Columns ──────────────────────────────────────────────────────────────

alter table public.facility_licensing_visit
  add column if not exists visit_agency text not null default 'licensing',
  add column if not exists cited boolean,
  add column if not exists leadership_notified_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'facility_licensing_visit_agency_check') then
    alter table public.facility_licensing_visit
      add constraint facility_licensing_visit_agency_check check (visit_agency in ('licensing', 'ombudsman'));
  end if;
end $$;

alter table public.facility_licensing_deficiency
  add column if not exists responsible_user_id uuid references public.user_profile(id) on delete set null,
  add column if not exists responsible_name text,
  add column if not exists task_id uuid references public.task(id) on delete set null,
  add column if not exists leadership_notified_at timestamptz;

create index if not exists idx_fld_task on public.facility_licensing_deficiency(task_id) where task_id is not null;

-- ── 2. Who may use the visits tab ───────────────────────────────────────────

create or replace function public.can_use_facility_visits(p_facility uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_facility is not null
    and exists (select 1 from public.user_profile up where up.id = auth.uid() and up.is_active)
    and (public.is_facility_licensing_access() or public.overseer_home_facility_ok(p_facility));
$$;
comment on function public.can_use_facility_visits(uuid) is
  'Licensing / Ombudsman visits tab: an active login that is a care-home licensing seat (is_facility_licensing_access(): executive_director, app_manager, home_director, compliance_manager, office_manager) for any home, or an Administrator Overseer for one of her own homes. Client twin: canUseFacilityVisits().';
revoke all on function public.can_use_facility_visits(uuid) from public, anon;
grant execute on function public.can_use_facility_visits(uuid) to authenticated;

-- Who may be NAMED responsible for a citation. Never trusted from the browser.
create or replace function public.facility_visit_assignable_user(p_user uuid, p_facility uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_user is not null
    and exists (
      select 1
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where up.id = p_user
        and up.is_active
        and coalesce(up.exclude_from_task_assignment, false) = false
        and (
          fa.assigned_role in ('executive_director', 'home_director', 'compliance_manager', 'office_manager')
          or (fa.assigned_role = 'home_overseer'
              and exists (select 1 from public.user_facility_access ufa
                           where ufa.facility_id = p_facility
                             and (ufa.user_id = up.id or lower(ufa.user_email) = lower(up.email))))
        )
    );
$$;
revoke all on function public.facility_visit_assignable_user(uuid, uuid) from public, anon, authenticated;

create or replace function public.facility_visit_responsible_candidates(p_facility uuid)
returns table (user_id uuid, display_name text, role text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.can_use_facility_visits(p_facility) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return query
    select up.id,
           coalesce(nullif(btrim(up.display_name), ''), nullif(btrim(concat_ws(' ', up.first_name, up.last_name)), ''), up.email),
           fa.assigned_role
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where public.facility_visit_assignable_user(up.id, p_facility)
     order by 2;
end;
$$;
revoke all on function public.facility_visit_responsible_candidates(uuid) from public, anon;
grant execute on function public.facility_visit_responsible_candidates(uuid) to authenticated;

-- ── 3. Read policies (the overseer's home-scoped read) ──────────────────────
-- Permissive policies OR together, so the existing licensing-seat policies are untouched. An overseer's write
-- stays refused: the old lock is replaced by a read lock that lets her own homes through, plus an unchanged
-- write lock.

drop policy if exists facility_licensing_visit_visits_tab_read on public.facility_licensing_visit;
create policy facility_licensing_visit_visits_tab_read on public.facility_licensing_visit
  for select to authenticated
  using (public.can_use_facility_visits(facility_id));

drop policy if exists facility_licensing_deficiency_visits_tab_read on public.facility_licensing_deficiency;
create policy facility_licensing_deficiency_visits_tab_read on public.facility_licensing_deficiency
  for select to authenticated
  using (exists (select 1 from public.facility_licensing_visit v
                  where v.id = visit_id and public.can_use_facility_visits(v.facility_id)));

drop policy if exists facility_licensing_visit_overseer_lock on public.facility_licensing_visit;
drop policy if exists facility_licensing_visit_overseer_read_lock on public.facility_licensing_visit;
create policy facility_licensing_visit_overseer_read_lock on public.facility_licensing_visit
  as restrictive for select to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(facility_id));
drop policy if exists facility_licensing_visit_overseer_no_insert on public.facility_licensing_visit;
create policy facility_licensing_visit_overseer_no_insert on public.facility_licensing_visit
  as restrictive for insert to authenticated
  with check (not (select public.overseer_lock_applies()));
drop policy if exists facility_licensing_visit_overseer_no_update on public.facility_licensing_visit;
create policy facility_licensing_visit_overseer_no_update on public.facility_licensing_visit
  as restrictive for update to authenticated
  using (not (select public.overseer_lock_applies()))
  with check (not (select public.overseer_lock_applies()));
drop policy if exists facility_licensing_visit_overseer_no_delete on public.facility_licensing_visit;
create policy facility_licensing_visit_overseer_no_delete on public.facility_licensing_visit
  as restrictive for delete to authenticated
  using (not (select public.overseer_lock_applies()));

-- ── 4. Tasks for the citations ──────────────────────────────────────────────
-- ONE task per citation (facility_licensing_deficiency.task_id). Wanted while the citation has a responsible CRM
-- person, a correction due date, an open status, and the visit is marked cited. The task is due the DAY BEFORE the
-- correction due date. Anything else cancels an open task. A task its assignee already finished is left alone
-- unless the date moved, in which case a new one is made (the old stays as history).

create or replace function public.facility_visit_sync_tasks(p_visit uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v        public.facility_licensing_visit;
  d        record;
  v_home   text;
  v_actor  uuid := public.effective_actor_uuid(auth.uid());
  v_want   boolean;
  v_due    date;
  v_ts     text;
  v_tstat  text;
  v_tdue   date;
  v_new    uuid;
  v_title  text;
  v_desc   text;
begin
  select * into v from public.facility_licensing_visit where id = p_visit;
  if not found then return; end if;
  select coalesce(nullif(regexp_replace(coalesce(f.name, ''), '^#\d+\s*', ''), ''), 'the home') into v_home
    from public.facility f where f.id = v.facility_id;

  for d in select * from public.facility_licensing_deficiency where visit_id = p_visit order by created_at loop
    v_want := coalesce(v.cited, false)
              and d.responsible_user_id is not null
              and d.poc_due_date is not null
              and d.status not in ('cleared', 'overturned');
    v_due := d.poc_due_date - 1;
    v_tstat := null; v_tdue := null;
    if d.task_id is not null then
      select status, due_date into v_tstat, v_tdue from public.task where id = d.task_id;
    end if;

    v_title := left('Fix citation: ' || coalesce(nullif(btrim(d.regulation_title), ''), 'visit citation') || ' (' || v_home || ')', 200);
    v_desc := concat_ws(E'\n',
      case when v.visit_agency = 'ombudsman' then 'Ombudsman visit on ' || to_char(v.visit_date, 'Mon DD, YYYY')
           else 'Licensing visit on ' || to_char(v.visit_date, 'Mon DD, YYYY') end,
      case when nullif(btrim(coalesce(d.section_cited, '')), '') is not null then 'Section: ' || btrim(d.section_cited) end,
      case when nullif(btrim(coalesce(d.deficiency_text, '')), '') is not null then 'Cited for: ' || btrim(d.deficiency_text) end,
      case when nullif(btrim(coalesce(d.poc_text, '')), '') is not null then 'Plan of action: ' || btrim(d.poc_text) end,
      'Correction due ' || to_char(d.poc_due_date, 'Mon DD, YYYY') || '.');

    if v_want then
      if v_tstat in ('pending', 'rework') then
        if v_tdue is distinct from v_due
           or (select assigned_to from public.task where id = d.task_id) is distinct from d.responsible_user_id then
          update public.task
             set due_date = v_due, assigned_to = d.responsible_user_id, assigned_by = coalesce(assigned_by, v_actor),
                 title = v_title, description = v_desc,
                 reminder_stage = null, last_reminder_at = null, escalated_at = null, last_activity_at = now()
           where id = d.task_id;
          insert into public.task_event (task_id, event, actor_id, detail)
          values (d.task_id, 'edited', auth.uid(), 'The citation was updated: due ' || to_char(v_due, 'Mon DD, YYYY'));
        else
          update public.task set title = v_title, description = v_desc where id = d.task_id
            and (title is distinct from v_title or description is distinct from v_desc);
        end if;
      elsif v_tstat is null or (v_tstat in ('approved', 'cancelled') and v_tdue is distinct from v_due) then
        insert into public.task (
          title, description, task_type, source, source_entity_type, source_entity_id, facility_id,
          status, priority, due_date, assigned_to, assigned_by, acceptance_criteria, last_activity_at
        ) values (
          v_title, v_desc, 'facility_visit_correction', 'manual', 'facility_licensing_deficiency', d.id, v.facility_id,
          'pending', 'high', v_due, d.responsible_user_id, v_actor,
          'Carry out the plan of action for this citation and mark the task done when the correction is complete. It closes by itself if the citation is cleared.',
          now()
        ) returning id into v_new;
        update public.facility_licensing_deficiency set task_id = v_new where id = d.id;
        insert into public.task_event (task_id, event, actor_id, detail)
        values (v_new, 'created', auth.uid(), 'Task created from a licensing / ombudsman visit citation, due ' || to_char(v_due, 'Mon DD, YYYY'));
      end if;
    elsif v_tstat in ('pending', 'rework') then
      update public.task
         set status = 'cancelled', closed_at = coalesce(closed_at, now()), snoozed_until = null, last_activity_at = now()
       where id = d.task_id;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (d.task_id, 'cancelled', v_tstat, 'cancelled', auth.uid(),
              case when d.status in ('cleared', 'overturned') then 'The citation was cleared'
                   when d.responsible_user_id is null then 'No responsible person'
                   when d.poc_due_date is null then 'No correction due date'
                   else 'The visit is no longer marked cited' end);
    end if;
  end loop;
end;
$$;
revoke all on function public.facility_visit_sync_tasks(uuid) from public, anon, authenticated;

-- ── 5. Tell leadership once, when a citation is first recorded ──────────────
-- One in-app alert per active Team Lead / Home Director / executive login (system_alert, assigned_to_user_id). No names,
-- no email, no task. A citation is announced once (its leadership_notified_at is stamped), so re-saving never repeats it.

create or replace function public.facility_visit_notify_leadership(p_visit uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v        public.facility_licensing_visit;
  v_home   text;
  v_n      int := 0;
  v_new    int;
  v_label  text;
  r        record;
begin
  select * into v from public.facility_licensing_visit where id = p_visit;
  if not found or not coalesce(v.cited, false) then return 0; end if;

  select count(*) into v_new from public.facility_licensing_deficiency
   where visit_id = p_visit and leadership_notified_at is null;
  if v_new = 0 then return 0; end if;

  select coalesce(nullif(regexp_replace(coalesce(f.name, ''), '^#\d+\s*', ''), ''), 'a home') into v_home
    from public.facility f where f.id = v.facility_id;
  v_label := case when v.visit_agency = 'ombudsman' then 'Ombudsman' else 'Licensing' end;

  for r in
    select distinct up.id
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.is_active
       and fa.assigned_role in ('compliance_manager', 'home_director', 'executive_director', 'app_manager')
  loop
    insert into public.system_alert
      (alert_type, alert_domain, severity, assigned_to_user_id, facility_id, title, description, action_url,
       context_key, source_entity_type, source_entity_id, triggered_by_action, escalation_status, promotable)
    values
      ('facility_visit_cited', 'compliance', 'critical', r.id::text, v.facility_id,
       v_label || ' visit: citation at ' || v_home,
       v_new || case when v_new = 1 then ' citation was' else ' citations were' end
         || ' recorded from the ' || lower(v_label) || ' visit on ' || to_char(v.visit_date, 'Mon DD, YYYY')
         || ' at ' || v_home || '. Open the home''s Licensing & Ombudsman Visits tab to see what was cited and who is fixing it.',
       '/care-home?facility_id=' || v.facility_id::text || '&tab=visits',
       'facility_visit_cited:' || p_visit::text || ':' || r.id::text || ':' || to_char(now(), 'YYYYMMDDHH24MISSMS'),
       'facility_licensing_visit', p_visit::text, 'facility_visit', 'none', false)
    on conflict do nothing;
    v_n := v_n + 1;
  end loop;

  update public.facility_licensing_deficiency set leadership_notified_at = now()
   where visit_id = p_visit and leadership_notified_at is null;
  update public.facility_licensing_visit set leadership_notified_at = coalesce(leadership_notified_at, now())
   where id = p_visit;
  return v_n;
end;
$$;
revoke all on function public.facility_visit_notify_leadership(uuid) from public, anon, authenticated;

-- ── 6. The save door ────────────────────────────────────────────────────────

create or replace function public.facility_visit_save(
  p_facility  uuid,
  p_visit_id  uuid,
  p_visit     jsonb,
  p_citations jsonb default '[]'::jsonb,
  p_remove    uuid[] default '{}'
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_visit   public.facility_licensing_visit;
  v_id      uuid;
  v_date    date;
  v_agency  text;
  v_cited   boolean;
  v_locked  boolean;
  c         jsonb;
  v_cid     uuid;
  v_old     public.facility_licensing_deficiency;
  v_resp    uuid;
  v_due     date;
  v_title   text;
  v_count   int := 0;
  v_alerts  int;
  v_ttask   public.task;
begin
  if v_uid is null or not public.can_use_facility_visits(p_facility) then
    raise exception 'You do not have access to this home''s visits.' using errcode = '42501';
  end if;
  v_locked := (select public.overseer_lock_applies());

  v_agency := coalesce(nullif(btrim(p_visit ->> 'visit_agency'), ''), 'licensing');
  if v_agency not in ('licensing', 'ombudsman') then
    raise exception 'Choose licensing or ombudsman.' using errcode = '22023';
  end if;
  begin
    v_date := nullif(btrim(p_visit ->> 'visit_date'), '')::date;
  exception when others then
    raise exception 'The visit date is not a valid date.' using errcode = '22023';
  end;
  if v_date is null then raise exception 'Enter the visit date.' using errcode = '22023'; end if;
  if not (p_visit ? 'cited') or jsonb_typeof(p_visit -> 'cited') <> 'boolean' then
    raise exception 'Say whether the home was cited.' using errcode = '22023';
  end if;
  v_cited := (p_visit ->> 'cited')::boolean;
  if jsonb_typeof(coalesce(p_citations, '[]'::jsonb)) <> 'array' then
    raise exception 'Citations must be a list.' using errcode = '22023';
  end if;
  if v_cited and jsonb_array_length(coalesce(p_citations, '[]'::jsonb)) = 0 and p_visit_id is null then
    raise exception 'Add at least one citation, or mark the visit as not cited.' using errcode = '22023';
  end if;
  if not v_cited and jsonb_array_length(coalesce(p_citations, '[]'::jsonb)) > 0 then
    raise exception 'A visit marked not cited cannot have citations.' using errcode = '22023';
  end if;

  if p_visit_id is null then
    insert into public.facility_licensing_visit
      (facility_id, visit_date, visit_type, visit_agency, cited, outcome, notes, lpa_name, internal_status)
    values
      (p_facility, v_date,
       coalesce(nullif(btrim(p_visit ->> 'visit_type'), ''), 'other'),
       v_agency, v_cited,
       case when v_cited then 'deficiencies_cited' else 'no_deficiencies' end,
       nullif(btrim(p_visit ->> 'notes'), ''), nullif(btrim(p_visit ->> 'lpa_name'), ''),
       case when v_cited then 'open' else 'closed' end)
    returning id into v_id;
  else
    select * into v_visit from public.facility_licensing_visit where id = p_visit_id and facility_id = p_facility;
    if not found then raise exception 'That visit was not found at this home.' using errcode = 'P0002'; end if;
    v_id := v_visit.id;
    update public.facility_licensing_visit
       set visit_date = v_date,
           visit_agency = v_agency,
           visit_type = coalesce(nullif(btrim(p_visit ->> 'visit_type'), ''), visit_type),
           cited = v_cited,
           outcome = case when outcome is null or outcome in ('deficiencies_cited', 'no_deficiencies')
                          then case when v_cited then 'deficiencies_cited' else 'no_deficiencies' end
                          else outcome end,
           notes = nullif(btrim(p_visit ->> 'notes'), ''),
           lpa_name = nullif(btrim(p_visit ->> 'lpa_name'), ''),
           updated_at = now()
     where id = v_id;
  end if;

  -- Removing a citation is for the licensing seats; an overseer adds and edits.
  if coalesce(array_length(p_remove, 1), 0) > 0 then
    if v_locked or not public.is_facility_licensing_access() then
      raise exception 'Only a Team Lead, Home Director or executive can remove a citation.' using errcode = '42501';
    end if;
    update public.task set status = 'cancelled', closed_at = coalesce(closed_at, now()), last_activity_at = now()
     where status in ('pending', 'rework')
       and id in (select task_id from public.facility_licensing_deficiency where visit_id = v_id and id = any (p_remove) and task_id is not null);
    delete from public.facility_licensing_deficiency where visit_id = v_id and id = any (p_remove);
  end if;

  for c in select * from jsonb_array_elements(coalesce(p_citations, '[]'::jsonb)) loop
    v_title := nullif(btrim(c ->> 'regulation_title'), '');
    if v_title is null then raise exception 'Choose what the home was cited for.' using errcode = '22023'; end if;
    begin
      v_due := nullif(btrim(c ->> 'poc_due_date'), '')::date;
    exception when others then
      raise exception 'A correction due date is not a valid date.' using errcode = '22023';
    end;
    v_resp := nullif(btrim(c ->> 'responsible_user_id'), '')::uuid;
    if v_resp is not null and not public.facility_visit_assignable_user(v_resp, p_facility) then
      raise exception 'That person cannot be named responsible for this home.' using errcode = '22023';
    end if;
    if c ->> 'status' is not null and (c ->> 'status') not in ('open', 'poc_submitted', 'cleared', 'appealed', 'overturned') then
      raise exception 'Unknown citation status.' using errcode = '22023';
    end if;

    v_cid := nullif(btrim(c ->> 'id'), '')::uuid;
    if v_cid is not null then
      select * into v_old from public.facility_licensing_deficiency where id = v_cid and visit_id = v_id;
      if not found then raise exception 'A citation does not belong to this visit.' using errcode = 'P0002'; end if;
      -- An overseer cannot move the due date of, or hand off, a task assigned to her (she asks for more time instead).
      if v_locked and v_old.task_id is not null then
        select * into v_ttask from public.task where id = v_old.task_id;
        if v_ttask.assigned_to = v_uid and v_ttask.status in ('pending', 'rework')
           and (v_old.poc_due_date is distinct from v_due or v_old.responsible_user_id is distinct from v_resp) then
          raise exception 'You cannot change the due date or the person on your own task. Use "Ask for more time" on the task.' using errcode = '42501';
        end if;
      end if;
      update public.facility_licensing_deficiency
         set section_cited = nullif(btrim(c ->> 'section_cited'), ''),
             regulation_title = v_title,
             deficiency_text = nullif(btrim(c ->> 'deficiency_text'), ''),
             poc_text = nullif(btrim(c ->> 'poc_text'), ''),
             poc_due_date = v_due,
             responsible_user_id = v_resp,
             responsible_name = case when v_resp is null then nullif(btrim(c ->> 'responsible_name'), '') else null end,
             status = coalesce(nullif(c ->> 'status', ''), status),
             date_cleared = case when coalesce(nullif(c ->> 'status', ''), status) = 'cleared'
                                 then coalesce(date_cleared, (now() at time zone 'America/Los_Angeles')::date) else date_cleared end,
             updated_at = now()
       where id = v_cid;
    else
      insert into public.facility_licensing_deficiency
        (visit_id, deficiency_type, section_cited, regulation_title, deficiency_text, poc_text, poc_due_date,
         responsible_user_id, responsible_name, status)
      values
        (v_id, 'other', nullif(btrim(c ->> 'section_cited'), ''), v_title, nullif(btrim(c ->> 'deficiency_text'), ''),
         nullif(btrim(c ->> 'poc_text'), ''), v_due, v_resp,
         case when v_resp is null then nullif(btrim(c ->> 'responsible_name'), '') end,
         coalesce(nullif(c ->> 'status', ''), 'open'));
    end if;
    v_count := v_count + 1;
  end loop;

  perform public.facility_visit_sync_tasks(v_id);
  v_alerts := public.facility_visit_notify_leadership(v_id);

  return jsonb_build_object('ok', true, 'visit_id', v_id, 'citations_saved', v_count, 'leadership_alerts', v_alerts);
end;
$$;
revoke all on function public.facility_visit_save(uuid, uuid, jsonb, jsonb, uuid[]) from public, anon;
grant execute on function public.facility_visit_save(uuid, uuid, jsonb, jsonb, uuid[]) to authenticated;
