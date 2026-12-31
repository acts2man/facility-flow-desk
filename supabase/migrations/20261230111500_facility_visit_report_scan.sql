-- Licensing / ombudsman visits: fill the visit form from a scanned report (owner request 2026-12-29).
--
-- WHAT IT ADDS
--   public.facility_visit_report_read: one row per AI read of a scanned visit report (who asked, which home, which file,
--   when, ok / failed and why). It keeps NO text from the report: the read is shown on the form, the person checks it and
--   presses Save like any hand-typed visit. The rows exist only for the cost limits and to show who sent which file.
--   Written ONLY by the edge function read-visit-report: facility_visit_report_read_start() runs AS THE CALLER and
--   facility_visit_report_read_finish() is service_role only.
--
-- WHO CAN READ / WRITE
--   facility_visit_report_read: RLS on, no policy, no privilege for PUBLIC / anon / authenticated. service_role only.
--   facility_visit_report_read_start(home, path): SECURITY DEFINER, authenticated. Re-checks can_use_facility_visits(home)
--     (licensing seats, or the overseer for her own homes), that the file is directly in <home>/licensing_visit/ of the
--     private facility-documents bucket with an image or PDF extension, that it exists and the caller uploaded it, and the
--     cost limits: 20 per login per hour, 200 per day for everyone.
--   facility_visit_report_read_finish(read, ok, reason): SECURITY DEFINER, service_role only.
--
-- WHAT IT DOES NOT CHANGE: no visit, citation, task, document row or alert is written by this file or by a read.

create table if not exists public.facility_visit_report_read (
  id             uuid primary key default gen_random_uuid(),
  facility_id    uuid not null references public.facility (id) on delete cascade,
  file_path      text not null,
  requested_by   uuid not null,
  requested_at   timestamptz not null default now(),
  status         text not null default 'pending' check (status in ('pending', 'ok', 'failed')),
  failure_reason text check (failure_reason is null or length(failure_reason) <= 64),
  finished_at    timestamptz
);

comment on table public.facility_visit_report_read is
  'AI reads of scanned licensing / ombudsman visit reports (read-visit-report edge function). Service-role only; stores no report text.';

create index if not exists facility_visit_report_read_user_idx on public.facility_visit_report_read (requested_by, requested_at desc);
create index if not exists facility_visit_report_read_time_idx on public.facility_visit_report_read (requested_at desc);

alter table public.facility_visit_report_read enable row level security;
revoke all on table public.facility_visit_report_read from public, anon, authenticated;
grant all on table public.facility_visit_report_read to service_role;

create or replace function public.facility_visit_report_read_start(p_facility uuid, p_path text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid  uuid := auth.uid();
  v_path text := nullif(btrim(p_path), '');
  n      integer;
  v_id   uuid;
begin
  if v_uid is null or p_facility is null or not public.can_use_facility_visits(p_facility) then
    raise exception 'You cannot use visits for this home.' using errcode = '42501';
  end if;

  -- One file directly in this home's visit folder, an image or a PDF.
  if v_path is null
     or left(v_path, length(p_facility::text || '/licensing_visit/')) <> p_facility::text || '/licensing_visit/'
     or position('/' in substr(v_path, length(p_facility::text || '/licensing_visit/') + 1)) > 0
     or v_path ~ '\.\.'
     or lower(v_path) !~ '\.(png|jpg|jpeg|webp|pdf)$' then
    raise exception 'The scan is not stored under this home''s visits.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from storage.objects o
     where o.bucket_id = 'facility-documents' and o.name = v_path
       and (o.owner = v_uid or o.owner_id = v_uid::text)
  ) then
    raise exception 'The scan was not found. Upload it again.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('facility_visit_report_read_start', 0));
  select count(*) into n from public.facility_visit_report_read
   where requested_by = v_uid and requested_at > now() - interval '1 hour';
  if n >= 20 then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  select count(*) into n from public.facility_visit_report_read
   where requested_at > now() - interval '1 day';
  if n >= 200 then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;

  insert into public.facility_visit_report_read (facility_id, file_path, requested_by)
  values (p_facility, v_path, v_uid)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'read_id', v_id);
end;
$$;

revoke all on function public.facility_visit_report_read_start(uuid, text) from public, anon;
grant execute on function public.facility_visit_report_read_start(uuid, text) to authenticated, service_role;

create or replace function public.facility_visit_report_read_finish(p_read_id uuid, p_ok boolean, p_failure_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.facility_visit_report_read
     set status = case when p_ok then 'ok' else 'failed' end,
         failure_reason = case when p_ok then null else left(coalesce(p_failure_reason, 'failed'), 64) end,
         finished_at = now()
   where id = p_read_id and status = 'pending';
  return jsonb_build_object('ok', found);
end;
$$;

revoke all on function public.facility_visit_report_read_finish(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.facility_visit_report_read_finish(uuid, boolean, text) to service_role;
