-- Bottle label reading: the cost / access gate for the "Scan a bottle" button on a resident's MAR tab.
--
-- The photo of a medication bottle is sent straight to the edge function read-bottle-label, which asks the AI to copy what is
-- printed on the label and returns it to the screen. NOTHING is stored: not the photo, not the label text. A person then confirms
-- each value; only the supply boxes (Rx number, refills, pharmacy, filled, expires, quantity, bottle start, days of supply) can be
-- saved, and never the order itself (drug, dose, frequency). This migration adds only the log row that lets the database say
-- who may scan and stop runaway cost: 40 per login per hour, 30 per resident per day, 300 per day overall.
--
-- Who can read it: nobody (RLS on, no policy, no grant). Who can write it: only med_bottle_read_start(), which refuses anyone who
-- cannot edit the MAR (same rule as the medication list upload). The row holds no resident name, no medication and no file.

create table if not exists public.med_bottle_read (
  id           uuid primary key default gen_random_uuid(),
  resident_id  uuid not null references public.resident(id) on delete cascade,
  requested_by uuid not null,
  requested_at timestamptz not null default now()
);
alter table public.med_bottle_read enable row level security;
revoke all on public.med_bottle_read from public, anon, authenticated;
create index if not exists med_bottle_read_requested_at_idx on public.med_bottle_read (requested_at);

create or replace function public.med_bottle_read_start(p_resident_id uuid)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  n integer;
begin
  if v_uid is null or not public.med_list_can_review() then
    raise exception 'Only the people who can edit a resident''s MAR can scan a medication bottle.' using errcode = '42501';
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
