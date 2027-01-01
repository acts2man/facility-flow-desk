-- Both AI medication readers stay OFF until the AI provider's health-data agreement is confirmed, and the overseer may scan.
--
-- 1. Medication list upload gets its own switch, seeded OFF (it had none). While it is off the button is hidden and
--    med_list_read_start() refuses with 'switched_off' before any file is read or any model is called. Live body plus that one check.
-- 2. med_bottle_read_start(): an Administrator Overseer may scan for a resident in her own or covered homes
--    (overseer_can_access_resident, the same rule that lets her add and edit that resident's medications). Everything else is the
--    live body. The switch 'bottle_scan_enabled' is not touched: it stays false. med_list_can_review() is not touched, so the
--    overseer still cannot upload, approve or reject a medication list.
--
-- overseer_rule has no client grant, so no login can turn either switch on; that is a migration:
--   update public.overseer_rule set value = 'true'::jsonb where key in ('bottle_scan_enabled', 'med_list_read_enabled');
-- Who can read / write: no new table. The new function answers yes or no to signed-in logins only.

insert into public.overseer_rule (key, value, note)
values ('med_list_read_enabled', 'false'::jsonb,
        'Master switch for the MAR "Upload updated list" button (AI reads a medication list). ON only after the AI provider health-data agreement is confirmed.')
on conflict (key) do nothing;

create or replace function public.med_list_read_enabled() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select r.value in ('true'::jsonb, '"true"'::jsonb) from public.overseer_rule r where r.key = 'med_list_read_enabled'), false)
$$;
revoke all on function public.med_list_read_enabled() from public, anon;
grant execute on function public.med_list_read_enabled() to authenticated, service_role;

create or replace function public.med_list_read_start(p_resident_id uuid, p_file_path text, p_file_name text default null,
                                                      p_scope text default 'complete')
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid  uuid := auth.uid();
  v_path text := nullif(btrim(p_file_path), '');
  v_scope text := coalesce(nullif(btrim(p_scope), ''), 'complete');
  n integer;
  v_id uuid;
begin
  if v_uid is null or not public.med_list_can_review() then
    raise exception 'Only the people who can edit a resident''s MAR can upload a medication list.' using errcode = '42501';
  end if;
  if not public.med_list_read_enabled() then
    return jsonb_build_object('ok', false, 'reason', 'switched_off');
  end if;
  if v_scope not in ('complete', 'changes_only') then
    raise exception 'Say whether this is the complete current list or only changes.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.resident r where r.id = p_resident_id) then
    raise exception 'Resident not found.' using errcode = '22023';
  end if;
  if v_path is null or v_path !~ ('^' || p_resident_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|pdf)$') then
    raise exception 'The file is not stored under this resident.' using errcode = '22023';
  end if;
  if not exists (select 1 from storage.objects o
                  where o.bucket_id = 'medication-lists' and o.name = v_path and (o.owner = v_uid or o.owner_id = v_uid::text)) then
    raise exception 'The file was not found. Upload it again.' using errcode = '22023';
  end if;
  if exists (select 1 from public.med_list_import where file_path = v_path) then
    raise exception 'This file was already read.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('med_list_read_start', 0));
  select count(*) into n from public.med_list_import where requested_by = v_uid and requested_at > now() - interval '1 hour';
  if n >= 20 then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  select count(*) into n from public.med_list_import where resident_id = p_resident_id and requested_at > now() - interval '1 day';
  if n >= 15 then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  select count(*) into n from public.med_list_import where requested_at > now() - interval '1 day';
  if n >= 200 then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;

  insert into public.med_list_import (resident_id, requested_by, file_path, file_name, list_scope)
  values (p_resident_id, v_uid, v_path, left(p_file_name, 200), v_scope)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'import_id', v_id, 'list_scope', v_scope);
end $$;
revoke all on function public.med_list_read_start(uuid, text, text, text) from public, anon;
grant execute on function public.med_list_read_start(uuid, text, text, text) to authenticated, service_role;

create or replace function public.med_bottle_read_start(p_resident_id uuid)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  n integer;
begin
  if v_uid is null or not (coalesce(public.med_list_can_review(), false)
                             or coalesce(public.overseer_can_access_resident(p_resident_id::text), false)) then
    raise exception 'Only the people who can edit this resident''s MAR can scan a medication bottle.' using errcode = '42501';
  end if;
  if not public.bottle_scan_enabled() then
    return jsonb_build_object('ok', false, 'reason', 'switched_off');
  end if;
  if not exists (select 1 from public.resident r where r.id = p_resident_id) then
    raise exception 'Resident not found.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('med_bottle_read_start', 0));
  select count(*) into n from public.med_bottle_read where requested_by = v_uid and requested_at > now() - interval '1 hour';
  if n >= 40 then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  select count(*) into n from public.med_bottle_read where resident_id = p_resident_id and requested_at > now() - interval '1 day';
  if n >= 30 then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  select count(*) into n from public.med_bottle_read where requested_at > now() - interval '1 day';
  if n >= 300 then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  insert into public.med_bottle_read (resident_id, requested_by) values (p_resident_id, v_uid);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.med_bottle_read_start(uuid) from public, anon;
grant execute on function public.med_bottle_read_start(uuid) to authenticated, service_role;
