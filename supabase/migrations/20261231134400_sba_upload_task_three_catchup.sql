-- One-time catch-up for three SBAs sent to the accountant on Dec 29 that got no task (found 2026-12-30).
-- Looks the records up by id, makes ONE task each for the same accounting seat as the SBA-upload trigger,
-- and does nothing for a record that already has an open sba_upload_billing task or whose id is not found.
-- Writes task rows only. No billing, document, alert or email change.
set local lock_timeout = '3s';

do $do$
declare
  v_assignee uuid; v_cfg text; v_name text;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  x record;
begin
  select c.value into v_cfg from public.app_config c where c.key = 'task_department_default_accounting';
  select up.id into v_assignee from public.user_profile up
   where lower(up.email) = lower(btrim(coalesce(v_cfg, ''))) and coalesce(up.is_active, false) limit 1;
  if v_assignee is null then return; end if;

  for x in
    select * from (values
      ('resident', '61453e25-0ee5-419d-bafa-9a718bbcf57d'::uuid, 'uploaded'),
      ('resident', 'f6d6d545-cca6-4c8c-bc25-e1ff425a7914'::uuid, 'not_uploaded'),
      ('lead',     '8379a14c-28b0-431d-8763-ab12e9256773'::uuid, 'unsigned_only')
    ) v(kind, id, state)
  loop
    if exists (select 1 from public.task t where t.task_type = 'sba_upload_billing'
                and t.source_entity_type = x.kind and t.source_entity_id = x.id
                and t.status in ('pending','rework','submitted')) then continue; end if;
    if x.kind = 'resident' then
      select btrim(first_name || ' ' || last_name) into v_name from public.resident where id = x.id;
    else
      select btrim(first_name || ' ' || last_name) into v_name from public.lead where id = x.id;
    end if;
    if v_name is null then continue; end if;
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, reviewer_id, status, source_entity_type, source_entity_id, last_activity_at)
    values (
      'Update billing: new SBA for ' || case when x.kind = 'lead' then 'lead ' else '' end || v_name,
      case x.state
        when 'uploaded' then 'A new SBA was uploaded on the resident record on Dec 29. Read it and update the billing profile (rate, dates, home) if it changed. Resident: /residents/' || x.id
        when 'not_uploaded' then 'An updated, signed SBA was sent to accounting on Dec 29 but is NOT on the resident record yet (the newest one there is from September). Upload it on the Documents tab as type SBA, then update the billing profile (rate, dates, home). Resident: /residents/' || x.id
        else 'An SBA for this lead was sent to accounting on Dec 29. The "SBA - unsigned" file already on the lead is enough to work from (a signed copy is not required). Read it, then note the rate and dates for billing set-up. Lead: /leads/' || x.id
      end,
      'Mark done once the billing profile matches the SBA (or you checked it already does).',
      v_today, 'normal', 'auto', 'sba_upload_billing', v_assignee, v_assignee, 'pending', x.kind, x.id, now());
  end loop;
end
$do$;
