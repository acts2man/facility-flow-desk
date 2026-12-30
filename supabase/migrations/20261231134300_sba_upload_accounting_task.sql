-- Every new SBA upload (signed or not, on a resident or on a lead) gives the accountant ONE task:
-- "update billing". The task only reminds; it changes no billing profile, invoice or document.
-- Recipient = the same accounting seat the discharge task uses (app_config task_department_default_accounting),
-- else the first active app_manager. Reviewer = assignee, so Mark done closes it.
-- An SBA = document type 'sba', or a file whose name says SBA (the SBA report's "mislabeled" rule: not "End of SBA", not "Notice").
-- Skipped on purpose: copies a lead conversion makes ("From lead: ..."), imported legacy rows, rows uploaded
-- more than 2 days ago (bulk imports), and anything while app.suppress_sba_task is on.
-- One OPEN task per resident / lead: a second upload while one is open adds a "Newer SBA uploaded" line to that task instead.
-- Writes task rows only. No email, no alert. A failure only raises a WARNING, so an upload always saves.
set local lock_timeout = '3s';

create unique index if not exists uq_task_sba_upload_open
  on public.task (source_entity_type, source_entity_id)
  where task_type = 'sba_upload_billing' and status in ('pending', 'rework', 'submitted');

create or replace function public.sba_upload_task_make(p_kind text, p_entity uuid, p_doc_type text, p_doc_name text,
                                                       p_uploaded timestamptz, p_legacy text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_assignee uuid; v_cfg text; v_name text; v_home text; v_title text; v_desc text;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  if lower(coalesce(current_setting('app.suppress_sba_task', true), '')) in ('on','1','true','yes') then return; end if;
  if p_legacy is not null then return; end if;
  if coalesce(p_uploaded, now()) < now() - interval '2 days' then return; end if;
  if coalesce(p_doc_name, '') ilike 'From lead:%' then return; end if;
  if not (coalesce(p_doc_type, '') in ('sba', 'approved_sba')
          or (coalesce(p_doc_name, '') ilike '%sba%' and p_doc_name not ilike '%end of sba%' and p_doc_name not ilike 'notice%')) then
    return;
  end if;

  select c.value into v_cfg from public.app_config c where c.key = 'task_department_default_accounting';
  if nullif(btrim(coalesce(v_cfg, '')), '') is not null then
    select up.id into v_assignee from public.user_profile up
     where lower(up.email) = lower(btrim(v_cfg)) and coalesce(up.is_active, false) limit 1;
  end if;
  if v_assignee is null then
    select up.id into v_assignee
      from public.functional_assignment fa join public.user_profile up on lower(up.email) = lower(fa.user_email)
     where lower(fa.assigned_role) = 'app_manager' and coalesce(up.is_active, false)
     order by up.created_at, lower(up.email) limit 1;
  end if;
  if v_assignee is null then return; end if;

  -- A task is already open: do not make a second one, but say a newer SBA came in so she does not work from the old file.
  update public.task t
     set description = t.description || E'\n\nNewer SBA uploaded ' || to_char(now() at time zone 'America/Los_Angeles', 'Mon DD, HH12:MI AM')
                       || ' PT (file: ' || coalesce(nullif(btrim(p_doc_name), ''), 'SBA') || '). Use the newest one.',
         last_activity_at = now()
   where t.task_type = 'sba_upload_billing' and t.source_entity_type = p_kind and t.source_entity_id = p_entity
     and t.status in ('pending', 'rework', 'submitted');
  if found then return; end if;

  if p_kind = 'resident' then
    select btrim(r.first_name || ' ' || r.last_name),
           (select f.home_number::text || ' ' || f.name
              from public.assignment a join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
              join public.facility f on f.id = rm.facility_id
             where a.resident_id = r.id and a.status = 'active' and a.end_date is null
             order by a.start_date desc limit 1)
      into v_name, v_home from public.resident r where r.id = p_entity;
    v_title := 'Update billing: new SBA uploaded for ' || coalesce(v_name, 'a resident');
    v_desc := 'An SBA was uploaded for ' || coalesce(v_name, 'a resident') || coalesce(' (home #' || v_home || ')', '')
           || ' (file: ' || coalesce(nullif(btrim(p_doc_name), ''), 'SBA') || '). Open the resident, read the SBA, and update the billing profile '
           || '(rate, dates, home) if it changed. Resident: /residents/' || p_entity;
  else
    select btrim(l.first_name || ' ' || l.last_name) into v_name from public.lead l where l.id = p_entity;
    v_title := 'Update billing: new SBA uploaded for lead ' || coalesce(v_name, '');
    v_desc := 'An SBA was uploaded on the lead ' || coalesce(v_name, '') || ' (file: ' || coalesce(nullif(btrim(p_doc_name), ''), 'SBA')
           || '). Read it (signed or not) and note the rate and dates for billing set-up. Lead: /leads/' || p_entity;
  end if;

  insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                           assigned_to, reviewer_id, status, source_entity_type, source_entity_id, last_activity_at)
  values (v_title, v_desc, 'Mark done once the billing profile matches the SBA (or you checked it already does).',
          v_today + 1, 'normal', 'auto', 'sba_upload_billing',
          v_assignee, v_assignee, 'pending', p_kind, p_entity, now())
  on conflict do nothing;
end;
$fn$;
revoke all on function public.sba_upload_task_make(text, uuid, text, text, timestamptz, text) from public, anon, authenticated;

create or replace function public.sba_upload_task_resident_trigger()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  begin
    perform public.sba_upload_task_make('resident', new.resident_id, new.document_type, new.document_name,
                                        coalesce(new.uploaded_at, new.created_at), new.legacy_base44_id::text);
  exception when others then
    raise warning 'sba_upload_task_resident_trigger failed: %', sqlerrm;
  end;
  return null;
end;
$fn$;
revoke all on function public.sba_upload_task_resident_trigger() from public, anon, authenticated;

create or replace function public.sba_upload_task_lead_trigger()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  begin
    perform public.sba_upload_task_make('lead', new.lead_id, new.document_type, new.document_name,
                                        coalesce(new.uploaded_at, new.created_at), null);
  exception when others then
    raise warning 'sba_upload_task_lead_trigger failed: %', sqlerrm;
  end;
  return null;
end;
$fn$;
revoke all on function public.sba_upload_task_lead_trigger() from public, anon, authenticated;

create or replace trigger trg_resident_document_sba_task after insert on public.resident_document
  for each row execute function public.sba_upload_task_resident_trigger();
create or replace trigger trg_lead_document_sba_task after insert on public.lead_document
  for each row execute function public.sba_upload_task_lead_trigger();
