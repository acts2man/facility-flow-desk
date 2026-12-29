-- Licensing / ombudsman visit form: photos and documents can be added by everyone who can use the visit tab,
-- including the Administrator Overseer for her own homes (owner request 2026-12-29).
--
-- Before this, licensing_visit documents and their storage objects were for the five licensing seats only
-- (is_facility_licensing_access), and an overseer could not write any facility_document row at all.
--
-- What changes:
--   1. storage.objects, folder <facility>/licensing_visit/...: READ and ADD = licensing seats, or an overseer for a
--      home of hers. CHANGE and REMOVE stay licensing seats only.
--   2. facility_document rows with entity_type 'licensing_visit': READ = can_use_facility_visits(home) (licensing
--      seats, or an overseer for her home). Direct INSERT / UPDATE / DELETE stay licensing seats only.
--   3. public.facility_visit_attach_document(...): the one way an overseer (or anyone) records an uploaded file on a
--      visit. It checks the caller may use that home's visits, the path is that home's licensing_visit folder, and
--      the object exists and was uploaded by the caller.
--   4. Responsible person: only the home's overseer(s) and administrator(s). An administrator with no CRM login is
--      picked by staff record (new column responsible_staff_id) and the correction task goes to the home's overseer.
--   5. Citation type (Type A / Type B, the existing deficiency_type column): a Type A task is due ON the correction
--      date (Type A is usually due the next business day); Type B and other stay due the day before.
--   6. Who was on site: new table facility_visit_onsite_staff (links to staff), picked from the home's licensee(s),
--      administrator(s) and caregivers listed as staff there. RLS on, no client grant; facility_visit_onsite_candidates,
--      facility_visit_onsite_list and facility_visit_set_onsite are the only doors.
-- The overseer still cannot delete a document (facility_document_overseer_no_delete).

set local lock_timeout = '3s';

-- 1. Storage ------------------------------------------------------------------------------------------------
drop policy if exists facility_documents_licensing_visit_access on storage.objects;

drop policy if exists facility_documents_licensing_visit_read on storage.objects;
create policy facility_documents_licensing_visit_read on storage.objects
  as restrictive for select to authenticated
  using (bucket_id is distinct from 'facility-documents'
         or (storage.foldername(name))[2] is distinct from 'licensing_visit'
         or public.is_facility_licensing_access()
         or public.overseer_folder_home_ok(name));

drop policy if exists facility_documents_licensing_visit_add on storage.objects;
create policy facility_documents_licensing_visit_add on storage.objects
  as restrictive for insert to authenticated
  with check (bucket_id is distinct from 'facility-documents'
              or (storage.foldername(name))[2] is distinct from 'licensing_visit'
              or public.is_facility_licensing_access()
              or public.overseer_folder_home_ok(name));

drop policy if exists facility_documents_licensing_visit_change on storage.objects;
create policy facility_documents_licensing_visit_change on storage.objects
  as restrictive for update to authenticated
  using (bucket_id is distinct from 'facility-documents'
         or (storage.foldername(name))[2] is distinct from 'licensing_visit'
         or public.is_facility_licensing_access())
  with check (bucket_id is distinct from 'facility-documents'
              or (storage.foldername(name))[2] is distinct from 'licensing_visit'
              or public.is_facility_licensing_access());

drop policy if exists facility_documents_licensing_visit_remove on storage.objects;
create policy facility_documents_licensing_visit_remove on storage.objects
  as restrictive for delete to authenticated
  using (bucket_id is distinct from 'facility-documents'
         or (storage.foldername(name))[2] is distinct from 'licensing_visit'
         or public.is_facility_licensing_access());

-- 2. facility_document rows ----------------------------------------------------------------------------------
drop policy if exists facility_document_licensing_visit_access on public.facility_document;

drop policy if exists facility_document_licensing_visit_read on public.facility_document;
create policy facility_document_licensing_visit_read on public.facility_document
  as restrictive for select to authenticated
  using (entity_type is distinct from 'licensing_visit' or public.can_use_facility_visits(facility_id));

drop policy if exists facility_document_licensing_visit_add on public.facility_document;
create policy facility_document_licensing_visit_add on public.facility_document
  as restrictive for insert to authenticated
  with check (entity_type is distinct from 'licensing_visit' or public.is_facility_licensing_access());

drop policy if exists facility_document_licensing_visit_change on public.facility_document;
create policy facility_document_licensing_visit_change on public.facility_document
  as restrictive for update to authenticated
  using (entity_type is distinct from 'licensing_visit' or public.is_facility_licensing_access())
  with check (entity_type is distinct from 'licensing_visit' or public.is_facility_licensing_access());

drop policy if exists facility_document_licensing_visit_remove on public.facility_document;
create policy facility_document_licensing_visit_remove on public.facility_document
  as restrictive for delete to authenticated
  using (entity_type is distinct from 'licensing_visit' or public.is_facility_licensing_access());

-- 3. The attach function -------------------------------------------------------------------------------------
create or replace function public.facility_visit_attach_document(
  p_visit uuid,
  p_storage_path text,
  p_file_name text,
  p_mime_type text default null,
  p_file_size bigint default null,
  p_document_type text default null
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_facility uuid;
  v_email text;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select v.facility_id into v_facility from public.facility_licensing_visit v where v.id = p_visit;
  if v_facility is null or not public.can_use_facility_visits(v_facility) then
    raise exception 'You cannot add documents to this visit.' using errcode = '42501';
  end if;
  if p_storage_path is null or p_storage_path not like v_facility::text || '/licensing_visit/%'
     or p_storage_path like '%..%' then
    raise exception 'That file is not stored under this home''s visit folder.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'facility-documents' and o.name = p_storage_path
      and (o.owner = v_uid or o.owner_id = v_uid::text)
  ) then
    raise exception 'Upload the file first.' using errcode = '22023';
  end if;
  if exists (select 1 from public.facility_document d
             where d.storage_bucket = 'facility-documents' and d.storage_path = p_storage_path) then
    select d.id into v_id from public.facility_document d
     where d.storage_bucket = 'facility-documents' and d.storage_path = p_storage_path;
    return v_id;
  end if;
  select up.email into v_email from public.user_profile up where up.id = v_uid;
  insert into public.facility_document (
    facility_id, entity_type, entity_id, document_type, file_name, storage_bucket, storage_path,
    mime_type, file_size_bytes, uploaded_by_user_id, uploaded_by_email
  ) values (
    v_facility, 'licensing_visit', p_visit, nullif(btrim(coalesce(p_document_type, '')), ''),
    coalesce(nullif(btrim(coalesce(p_file_name, '')), ''), 'file'), 'facility-documents', p_storage_path,
    nullif(p_mime_type, ''), p_file_size, v_uid, v_email
  ) returning id into v_id;
  return v_id;
end;
$$;

comment on function public.facility_visit_attach_document(uuid, text, text, text, bigint, text) is
  'Records a file the caller already uploaded to <home>/licensing_visit/ as a document on that visit. Caller must pass can_use_facility_visits(home). Owner request 2026-12-29.';
revoke all on function public.facility_visit_attach_document(uuid, text, text, text, bigint, text) from public, anon;
grant execute on function public.facility_visit_attach_document(uuid, text, text, text, bigint, text) to authenticated, service_role;

-- 4. Who is responsible: the home's overseer(s) and administrator(s) only (owner rule 2026-12-29) -------------
-- An administrator = an active staff record with an active 'stationed_administrator' role row at the home, or an
-- administrator certificate on record for the home. Most administrators have no CRM login: they are picked by staff
-- record, and the correction task then goes to the home's overseer (when the home has exactly one).

alter table public.facility_licensing_deficiency
  add column if not exists responsible_staff_id uuid references public.staff(id) on delete set null;

comment on column public.facility_licensing_deficiency.responsible_staff_id is
  'Administrator named responsible who has no CRM login (2026-12-29). The correction task goes to the home''s overseer.';

create or replace function public.facility_visit_is_home_overseer(p_user uuid, p_facility uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_user is not null and exists (
    select 1 from public.user_profile up
     where up.id = p_user and up.is_active and coalesce(up.exclude_from_task_assignment, false) = false
       and exists (select 1 from public.functional_assignment fa
                    where lower(fa.user_email) = lower(up.email) and fa.assigned_role = 'home_overseer')
       and exists (select 1 from public.user_facility_access ufa
                    where ufa.facility_id = p_facility
                      and (ufa.user_id = up.id or lower(ufa.user_email) = lower(up.email))));
$$;
revoke all on function public.facility_visit_is_home_overseer(uuid, uuid) from public, anon, authenticated;

-- The single overseer of a home, or null when it has none or more than one.
create or replace function public.facility_visit_home_overseer(p_facility uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select case when count(*) = 1 then min(up.id::text)::uuid end
    from public.user_profile up
   where public.facility_visit_is_home_overseer(up.id, p_facility);
$$;
revoke all on function public.facility_visit_home_overseer(uuid) from public, anon, authenticated;

create or replace function public.facility_visit_is_home_admin_staff(p_staff uuid, p_facility uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_staff is not null and exists (
    select 1 from public.staff s
     where s.id = p_staff and coalesce(s.status, 'active') = 'active'
       and (exists (select 1 from public.staff_role_assignment r
                     where r.staff_id = s.id and r.facility_id = p_facility and r.status = 'active'
                       and lower(coalesce(r.staff_role, '')) = 'stationed_administrator')
            or exists (select 1 from public.admin_cert_person p
                         join public.admin_certificate c on c.person_id = p.id
                         join public.admin_cert_home h on h.certificate_id = c.id
                        where p.staff_id = s.id and h.facility_id = p_facility and h.is_on_record)));
$$;
revoke all on function public.facility_visit_is_home_admin_staff(uuid, uuid) from public, anon, authenticated;

-- The active, assignable CRM login of a staff record (matched on the staff contact email), or null.
create or replace function public.facility_visit_staff_login(p_staff uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select up.id from public.staff s
    join public.user_profile up on lower(up.email) = lower(btrim(s.contact_email))
   where s.id = p_staff and nullif(btrim(s.contact_email), '') is not null
     and up.is_active and coalesce(up.exclude_from_task_assignment, false) = false
   order by up.created_at nulls last
   limit 1;
$$;
revoke all on function public.facility_visit_staff_login(uuid) from public, anon, authenticated;

-- Who may be named: an overseer of the home, or an administrator of the home who has a CRM login.
create or replace function public.facility_visit_assignable_user(p_user uuid, p_facility uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_user is not null
    and (public.facility_visit_is_home_overseer(p_user, p_facility)
         or exists (select 1 from public.staff s
                     where public.facility_visit_staff_login(s.id) = p_user
                       and public.facility_visit_is_home_admin_staff(s.id, p_facility)));
$$;
revoke all on function public.facility_visit_assignable_user(uuid, uuid) from public, anon, authenticated;

create or replace function public.facility_visit_check_responsible(p_user uuid, p_staff uuid, p_facility uuid) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_user is not null and not public.facility_visit_assignable_user(p_user, p_facility) then
    raise exception 'Pick the home''s overseer or an administrator of this home.' using errcode = '22023';
  end if;
  if p_staff is not null and not public.facility_visit_is_home_admin_staff(p_staff, p_facility) then
    raise exception 'Pick the home''s overseer or an administrator of this home.' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public.facility_visit_check_responsible(uuid, uuid, uuid) from public, anon, authenticated;

-- The list on the form. A person with a login comes back with user_id; an administrator without one with staff_id.
drop function if exists public.facility_visit_responsible_candidates(uuid);
create function public.facility_visit_responsible_candidates(p_facility uuid)
returns table (user_id uuid, staff_id uuid, display_name text, role text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.can_use_facility_visits(p_facility) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return query
    with people as (
      select up.id as user_id, null::uuid as staff_id,
             coalesce(nullif(btrim(up.display_name), ''), nullif(btrim(concat_ws(' ', up.first_name, up.last_name)), ''), up.email) as display_name,
             'overseer'::text as role
        from public.user_profile up
       where public.facility_visit_is_home_overseer(up.id, p_facility)
      union all
      select public.facility_visit_staff_login(s.id),
             case when public.facility_visit_staff_login(s.id) is null then s.id end,
             nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''),
             'administrator'
        from public.staff s
       where public.facility_visit_is_home_admin_staff(s.id, p_facility)
    )
    select distinct on (coalesce(p.user_id, p.staff_id)) p.user_id, p.staff_id, p.display_name, p.role
      from people p
     where p.display_name is not null
     order by coalesce(p.user_id, p.staff_id), case p.role when 'overseer' then 0 else 1 end;
end;
$$;
revoke all on function public.facility_visit_responsible_candidates(uuid) from public, anon;
grant execute on function public.facility_visit_responsible_candidates(uuid) to authenticated;

-- 5. The task and the save door, re-made for the narrowed Responsible list -------------------------------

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
  v_who    uuid;
begin
  select * into v from public.facility_licensing_visit where id = p_visit;
  if not found then return; end if;
  select coalesce(nullif(regexp_replace(coalesce(f.name, ''), '^#\d+\s*', ''), ''), 'the home') into v_home
    from public.facility f where f.id = v.facility_id;

  for d in select * from public.facility_licensing_deficiency where visit_id = p_visit order by created_at loop
    -- The task goes to the responsible login; an administrator with no CRM login hands it to the home's overseer.
    v_who := coalesce(d.responsible_user_id,
                      case when d.responsible_staff_id is not null then public.facility_visit_home_overseer(v.facility_id) end);
    v_want := coalesce(v.cited, false)
              and v_who is not null
              and d.poc_due_date is not null
              and d.status not in ('cleared', 'overturned');
    -- Type A citations are due the next business day, so their task is due ON the correction date; others the day before
    -- (owner rule 2026-12-29).
    v_due := case when d.deficiency_type = 'type_a' then d.poc_due_date else d.poc_due_date - 1 end;
    v_tstat := null; v_tdue := null;
    if d.task_id is not null then
      select status, due_date into v_tstat, v_tdue from public.task where id = d.task_id;
    end if;

    v_title := left(case d.deficiency_type when 'type_a' then 'Fix Type A citation: ' when 'type_b' then 'Fix Type B citation: ' else 'Fix citation: ' end || coalesce(nullif(btrim(d.regulation_title), ''), 'visit citation') || ' (' || v_home || ')', 200);
    v_desc := concat_ws(E'\n',
      case when v.visit_agency = 'ombudsman' then 'Ombudsman visit on ' || to_char(v.visit_date, 'Mon DD, YYYY')
           else 'Licensing visit on ' || to_char(v.visit_date, 'Mon DD, YYYY') end,
      case when nullif(btrim(coalesce(d.section_cited, '')), '') is not null then 'Section: ' || btrim(d.section_cited) end,
      case when nullif(btrim(coalesce(d.deficiency_text, '')), '') is not null then 'Cited for: ' || btrim(d.deficiency_text) end,
      case when nullif(btrim(coalesce(d.poc_text, '')), '') is not null then 'Plan of action: ' || btrim(d.poc_text) end,
      case when d.responsible_user_id is null and d.responsible_staff_id is not null
           then 'Responsible: ' || coalesce(d.responsible_name, 'the administrator') || ' (no CRM login, so this task is yours to follow up).' end,
      'Correction due ' || to_char(d.poc_due_date, 'Mon DD, YYYY') || '.');

    if v_want then
      if v_tstat in ('pending', 'rework') then
        if v_tdue is distinct from v_due
           or (select assigned_to from public.task where id = d.task_id) is distinct from v_who then
          update public.task
             set due_date = v_due, assigned_to = v_who, assigned_by = coalesce(assigned_by, v_actor),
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
          'pending', 'high', v_due, v_who, v_actor,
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
                   when v_who is null then 'No responsible person'
                   when d.poc_due_date is null then 'No correction due date'
                   else 'The visit is no longer marked cited' end);
    end if;
  end loop;
end;
$$;
revoke all on function public.facility_visit_sync_tasks(uuid) from public, anon, authenticated;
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
  v_rstaff  uuid;
  v_rname   text;
  v_dtype   text;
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
    v_dtype := coalesce(nullif(btrim(c ->> 'deficiency_type'), ''), 'other');
    if v_dtype not in ('type_a', 'type_b', 'other') then
      raise exception 'Choose Type A or Type B.' using errcode = '22023';
    end if;
    v_resp := nullif(btrim(c ->> 'responsible_user_id'), '')::uuid;
    v_rstaff := nullif(btrim(c ->> 'responsible_staff_id'), '')::uuid;
    v_rname := null;
    if v_resp is not null then
      v_rstaff := null;
    elsif v_rstaff is not null then
      -- An administrator with no CRM login, picked by staff record. A login of theirs is used when there is one.
      v_resp := public.facility_visit_staff_login(v_rstaff);
      if v_resp is not null then
        v_rstaff := null;
      else
        select nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), '') into v_rname from public.staff s where s.id = v_rstaff;
      end if;
    end if;
    if c ->> 'status' is not null and (c ->> 'status') not in ('open', 'poc_submitted', 'cleared', 'appealed', 'overturned') then
      raise exception 'Unknown citation status.' using errcode = '22023';
    end if;

    v_cid := nullif(btrim(c ->> 'id'), '')::uuid;
    if v_cid is not null then
      select * into v_old from public.facility_licensing_deficiency where id = v_cid and visit_id = v_id;
      if not found then raise exception 'A citation does not belong to this visit.' using errcode = 'P0002'; end if;
      if v_resp is distinct from v_old.responsible_user_id or v_rstaff is distinct from v_old.responsible_staff_id then
        perform public.facility_visit_check_responsible(v_resp, v_rstaff, p_facility);
      end if;
      -- An overseer cannot move the due date of, or hand off, a task assigned to her (she asks for more time instead).
      if v_locked and v_old.task_id is not null then
        select * into v_ttask from public.task where id = v_old.task_id;
        if v_ttask.assigned_to = v_uid and v_ttask.status in ('pending', 'rework')
           and (v_old.poc_due_date is distinct from v_due or v_old.responsible_user_id is distinct from v_resp) then
          raise exception 'You cannot change the due date or the person on your own task. Use "Ask for more time" on the task.' using errcode = '42501';
        end if;
      end if;
      update public.facility_licensing_deficiency
         set deficiency_type = v_dtype,
             section_cited = nullif(btrim(c ->> 'section_cited'), ''),
             regulation_title = v_title,
             deficiency_text = nullif(btrim(c ->> 'deficiency_text'), ''),
             poc_text = nullif(btrim(c ->> 'poc_text'), ''),
             poc_due_date = v_due,
             responsible_user_id = v_resp,
             responsible_staff_id = v_rstaff,
             responsible_name = case when v_rstaff is not null then v_rname
                                     -- A name typed before 2026-12-29 is kept while it is left as it is; no new typed names.
                                     when v_resp is null and nullif(btrim(c ->> 'responsible_name'), '') = v_old.responsible_name
                                       then v_old.responsible_name
                                     else null end,
             status = coalesce(nullif(c ->> 'status', ''), status),
             date_cleared = case when coalesce(nullif(c ->> 'status', ''), status) = 'cleared'
                                 then coalesce(date_cleared, (now() at time zone 'America/Los_Angeles')::date) else date_cleared end,
             updated_at = now()
       where id = v_cid;
    else
      perform public.facility_visit_check_responsible(v_resp, v_rstaff, p_facility);
      insert into public.facility_licensing_deficiency
        (visit_id, deficiency_type, section_cited, regulation_title, deficiency_text, poc_text, poc_due_date,
         responsible_user_id, responsible_staff_id, responsible_name, status)
      values
        (v_id, v_dtype, nullif(btrim(c ->> 'section_cited'), ''), v_title, nullif(btrim(c ->> 'deficiency_text'), ''),
         nullif(btrim(c ->> 'poc_text'), ''), v_due, v_resp, v_rstaff, v_rname,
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
-- 6. Who was on site at the time of the visit (owner request 2026-12-29) -------------------------------------
-- A pick list of the home's licensee(s), administrator(s) and caregivers listed as staff there. Saved as links to
-- the staff record, so Plan of Correction training can be assigned from it. Leaders follow the home staff rule
-- (staff_shown_on_home_list). RLS on, no client grant: read and written only through the functions below.

create table if not exists public.facility_visit_onsite_staff (
  visit_id   uuid not null references public.facility_licensing_visit(id) on delete cascade,
  staff_id   uuid not null references public.staff(id) on delete cascade,
  shown_as   text not null check (shown_as in ('licensee', 'administrator', 'caregiver')),
  created_at timestamptz not null default now(),
  created_by uuid,
  primary key (visit_id, staff_id)
);
alter table public.facility_visit_onsite_staff enable row level security;
revoke all on table public.facility_visit_onsite_staff from public, anon, authenticated;
create index if not exists facility_visit_onsite_staff_staff_idx on public.facility_visit_onsite_staff (staff_id);

comment on table public.facility_visit_onsite_staff is
  'Who was on site at a licensing / ombudsman visit (2026-12-29). Links to staff. Written only by facility_visit_set_onsite().';

-- 'licensee' | 'administrator' | 'caregiver' | null: how a staff member of this home can be picked as on site.
create or replace function public.facility_visit_onsite_role(p_staff uuid, p_facility uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when not exists (select 1 from public.staff s where s.id = p_staff and coalesce(s.status, 'active') = 'active') then null
    when not public.staff_shown_on_home_list(p_staff, p_facility) then null
    when exists (select 1 from public.staff_role_assignment r
                  where r.staff_id = p_staff and r.facility_id = p_facility and r.status = 'active'
                    and lower(coalesce(r.staff_role, '')) = 'licensee') then 'licensee'
    when public.facility_visit_is_home_admin_staff(p_staff, p_facility) then 'administrator'
    when exists (select 1 from public.staff_role_assignment r
                  where r.staff_id = p_staff and r.facility_id = p_facility and r.status = 'active'
                    and lower(coalesce(r.staff_role, '')) in ('caregiver', 'primary_caregiver', 'care_home_staff', 'reliever_volunteer')) then 'caregiver'
  end
  where p_staff is not null and p_facility is not null;
$$;
revoke all on function public.facility_visit_onsite_role(uuid, uuid) from public, anon, authenticated;

create or replace function public.facility_visit_onsite_candidates(p_facility uuid)
returns table (staff_id uuid, display_name text, shown_as text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.can_use_facility_visits(p_facility) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return query
    select x.id, x.name, x.shown_as from (
      select s.id, nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), '') as name,
             public.facility_visit_onsite_role(s.id, p_facility) as shown_as
        from public.staff s
       where s.id in (select r.staff_id from public.staff_role_assignment r where r.facility_id = p_facility and r.status = 'active'
                      union
                      select p.staff_id from public.admin_cert_person p
                        join public.admin_certificate c on c.person_id = p.id
                        join public.admin_cert_home h on h.certificate_id = c.id
                       where h.facility_id = p_facility and h.is_on_record and p.staff_id is not null)
    ) x
    where x.shown_as is not null and x.name is not null
    order by case x.shown_as when 'licensee' then 0 when 'administrator' then 1 else 2 end, x.name;
end;
$$;
revoke all on function public.facility_visit_onsite_candidates(uuid) from public, anon;
grant execute on function public.facility_visit_onsite_candidates(uuid) to authenticated;

create or replace function public.facility_visit_onsite_list(p_visit uuid)
returns table (staff_id uuid, display_name text, shown_as text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_fac uuid;
begin
  select facility_id into v_fac from public.facility_licensing_visit where id = p_visit;
  if auth.uid() is null or v_fac is null or not public.can_use_facility_visits(v_fac) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return query
    select o.staff_id, nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''), o.shown_as
      from public.facility_visit_onsite_staff o join public.staff s on s.id = o.staff_id
     where o.visit_id = p_visit
     order by case o.shown_as when 'licensee' then 0 when 'administrator' then 1 else 2 end, 2;
end;
$$;
revoke all on function public.facility_visit_onsite_list(uuid) from public, anon;
grant execute on function public.facility_visit_onsite_list(uuid) to authenticated;

-- Replaces the visit's on-site list with p_staff. Each person must be on the home's pick list today; a person
-- already saved on the visit is kept even if they have since left the home.
create or replace function public.facility_visit_set_onsite(p_visit uuid, p_staff uuid[]) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_fac  uuid;
  v_sid  uuid;
  v_as   text;
  v_n    int := 0;
begin
  select facility_id into v_fac from public.facility_licensing_visit where id = p_visit;
  if auth.uid() is null or v_fac is null or not public.can_use_facility_visits(v_fac) then
    raise exception 'You cannot change who was on site for this visit.' using errcode = '42501';
  end if;
  if coalesce(array_length(p_staff, 1), 0) > 200 then
    raise exception 'Too many people.' using errcode = '22023';
  end if;
  foreach v_sid in array coalesce(p_staff, '{}'::uuid[]) loop
    if exists (select 1 from public.facility_visit_onsite_staff where visit_id = p_visit and staff_id = v_sid) then
      continue;
    end if;
    v_as := public.facility_visit_onsite_role(v_sid, v_fac);
    if v_as is null then
      raise exception 'Pick the licensee, an administrator or a caregiver listed as staff at this home.' using errcode = '22023';
    end if;
    insert into public.facility_visit_onsite_staff (visit_id, staff_id, shown_as, created_by)
    values (p_visit, v_sid, v_as, public.effective_actor_uuid(auth.uid()));
  end loop;
  delete from public.facility_visit_onsite_staff
   where visit_id = p_visit and not (staff_id = any (coalesce(p_staff, '{}'::uuid[])));
  select count(*) into v_n from public.facility_visit_onsite_staff where visit_id = p_visit;
  return v_n;
end;
$$;
revoke all on function public.facility_visit_set_onsite(uuid, uuid[]) from public, anon;
grant execute on function public.facility_visit_set_onsite(uuid, uuid[]) to authenticated;
