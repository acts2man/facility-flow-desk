-- Weekly Anthem Insurance Check — PR 1 of 3: data + server functions (no UI).
--
-- Every week (Monday–Sunday, America/Los_Angeles, due Friday) Resident
-- Services checks each resident in scope on the Anthem portal and records the
-- outcome with a screenshot. This file adds the table, the private screenshot
-- bucket, the worklist and the record / spot-check functions. It does NOT
-- schedule anything, does NOT touch billing, coverage_lapse_event, the old
-- monthly insurance_verification tasks or their cron job
-- (insurance-verification-daily stays inactive), and does NOT change
-- v_insurance_verification_targets (sync_insurance_renewal_due_alerts reads it).
--
-- SCOPE (owner decision 2026-10-21) — active residents (status 'active', not
-- soft-deleted) who are EITHER
--   (a) in v_insurance_verification_targets (active MasterCare profile;
--       139 Long-Term on 2026-10-21), OR
--   (b) have ANY non-soft-deleted mastercare_recuperative billing profile and
--       are not in (a) (19 on 2026-10-21: 16 'ended' + 3 'inactive').
-- Everyone is treated as Anthem. no_anthem_policy = no 'Anthem Blue Cross
-- (Medi-Cal)' policy in status active/renewed (6 on 2026-10-21); they stay on
-- the list with the flag.
--
-- ACCESS — PRIMARY functional role (birthday-report pattern; additional_roles,
-- tab_access and platform admin do not widen it), active login:
--   resident_services_coordinator, executive_director, office_manager,
--   accounting_manager, app_manager.
-- public.can_record_weekly_insurance_check(). The table is read under RLS by
-- those roles (and the spot checkers); nobody writes it directly — every
-- insert/update goes through the SECURITY DEFINER functions below, which stamp
-- checked_by / reviewed_by from auth.uid() and checked_at / reviewed_at from
-- now().
--
-- SPOT CHECK — table weekly_insurance_spot_checkers (user_id), seeded with
-- Nina Johnson. RLS on with no policies and no grants to public / anon /
-- authenticated, so the app can neither read nor write it: the list changes
-- ONLY by a migration. (It deliberately does not live in app_config, which any
-- signed-in user can write.) spot_check_pick_10() and mark_spot_check() refuse
-- anyone not listed (or not active), and a reviewer can never review a check
-- they recorded. 'wrong' needs a note; it frees the (resident, week) slot so
-- the name returns to the list.
--
-- SCREENSHOTS — private bucket insurance-check-proofs, png/jpeg/webp, 5 MB.
-- Path {week_start}/{resident_id}/{uuid}.{png|jpg|jpeg|webp}. Read (signed
-- URLs) and upload only for the same roles (+ spot checkers may read). No
-- update or delete policy: proofs are kept. They contain health information.

-- ── 1. gates ─────────────────────────────────────────────────────────────────
create or replace function public.can_record_weekly_insurance_check()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and public.normalize_role(fa.assigned_role) = any (array[
        'resident_services_coordinator', 'executive_director', 'office_manager',
        'accounting_manager', 'app_manager'
      ])
  );
$$;

revoke all on function public.can_record_weekly_insurance_check() from public, anon;
grant execute on function public.can_record_weekly_insurance_check() to authenticated;

-- Spot checkers: changed only by a migration (no app write path).
create table if not exists public.weekly_insurance_spot_checkers (
  user_id  uuid primary key references public.user_profile(id) on delete cascade,
  added_at timestamptz not null default now()
);

alter table public.weekly_insurance_spot_checkers enable row level security;
revoke all on table public.weekly_insurance_spot_checkers from public, anon, authenticated;

-- Nina Johnson (ninaj1984@gmail.com).
insert into public.weekly_insurance_spot_checkers (user_id)
values ('7c46209b-2489-4f63-a2eb-8dacb8e0f1a0')
on conflict (user_id) do nothing;

create or replace function public.is_weekly_insurance_spot_checker()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.weekly_insurance_spot_checkers s
    join public.user_profile up on up.id = s.user_id
    where s.user_id = auth.uid()
      and up.is_active
  );
$$;

revoke all on function public.is_weekly_insurance_spot_checker() from public, anon;
grant execute on function public.is_weekly_insurance_spot_checker() to authenticated;

-- ── 2. week helper (Monday of the given Pacific date) ───────────────────────
create or replace function public.weekly_insurance_week_start(p_day date)
returns date
language sql
immutable
set search_path = public, pg_temp
as $$
  select (p_day - (extract(isodow from p_day)::int - 1))::date;
$$;

revoke all on function public.weekly_insurance_week_start(date) from public, anon;
grant execute on function public.weekly_insurance_week_start(date) to authenticated;

-- ── 3. table ─────────────────────────────────────────────────────────────────
create table if not exists public.weekly_insurance_check (
  id               uuid primary key default gen_random_uuid(),
  resident_id      uuid not null references public.resident(id),
  week_start       date not null,
  checked_at       timestamptz not null default now(),
  checked_by       uuid not null,
  outcome          text not null,
  screenshot_path  text not null,
  note             text,
  lapse_event_id   uuid null,
  review_status    text not null default 'unreviewed',
  reviewed_by      uuid,
  reviewed_at      timestamptz,
  review_note      text,
  constraint weekly_insurance_check_outcome_check
    check (outcome in ('active', 'lapsed', 'unable_to_verify')),
  constraint weekly_insurance_check_review_status_check
    check (review_status in ('unreviewed', 'ok', 'wrong')),
  constraint weekly_insurance_check_week_is_monday
    check (extract(isodow from week_start) = 1),
  constraint weekly_insurance_check_unable_needs_note
    check (outcome <> 'unable_to_verify' or nullif(btrim(note), '') is not null),
  constraint weekly_insurance_check_lapse_link
    check ((outcome = 'lapsed') = (lapse_event_id is not null)),
  constraint weekly_insurance_check_review_stamp
    check ((review_status = 'unreviewed') = (reviewed_by is null and reviewed_at is null)),
  constraint weekly_insurance_check_wrong_needs_note
    check (review_status <> 'wrong' or nullif(btrim(review_note), '') is not null)
);

-- One counting check per resident per week. A 'wrong' spot check or an
-- unable_to_verify does not hold the slot.
create unique index if not exists weekly_insurance_check_one_per_week
  on public.weekly_insurance_check (resident_id, week_start)
  where review_status <> 'wrong' and outcome <> 'unable_to_verify';

-- A screenshot proves one check only.
create unique index if not exists weekly_insurance_check_screenshot_unique
  on public.weekly_insurance_check (screenshot_path);

create index if not exists weekly_insurance_check_week_idx
  on public.weekly_insurance_check (week_start, resident_id);

alter table public.weekly_insurance_check enable row level security;

revoke all on table public.weekly_insurance_check from public, anon, authenticated;
grant select on table public.weekly_insurance_check to authenticated;

create policy weekly_insurance_check_select on public.weekly_insurance_check
  for select to authenticated
  using (public.can_record_weekly_insurance_check() or public.is_weekly_insurance_spot_checker());

-- ── 4. scope (internal) ──────────────────────────────────────────────────────
create or replace function public.weekly_insurance_check_scope()
returns table (resident_id uuid, scope_source text, has_anthem boolean)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with lt as (
    select distinct v.resident_id
    from public.v_insurance_verification_targets v
  ),
  recup as (
    select distinct bp.resident_id
    from public.billing_profile bp
    join public.payer_alias pa on pa.id = bp.payer_alias_id
    join public.resident r on r.id = bp.resident_id
    where pa.canonical = 'mastercare_recuperative'
      and coalesce(bp.is_soft_deleted, false) = false
      and r.status = 'active'
      and coalesce(r.is_soft_deleted, false) = false
      and bp.resident_id not in (select lt.resident_id from lt)
  ),
  s as (
    select lt.resident_id, 'mastercare_active_profile'::text as scope_source from lt
    union all
    select recup.resident_id, 'mastercare_recuperative_profile'::text from recup
  )
  select s.resident_id,
         s.scope_source,
         exists (
           select 1 from public.insurance_policy ip
           where ip.resident_id = s.resident_id
             and ip.policy_name = 'Anthem Blue Cross (Medi-Cal)'
             and ip.status in ('active', 'renewed')
         ) as has_anthem
  from s;
$$;

revoke all on function public.weekly_insurance_check_scope() from public, anon, authenticated;

-- ── 5. worklist ──────────────────────────────────────────────────────────────
-- week_status:
--   done             — a check with outcome active/lapsed not marked 'wrong'
--   unable_to_verify — latest check this week is unable_to_verify (stays on list)
--   reopened         — latest check this week was marked 'wrong' (back on list)
--   not_checked      — nothing this week
create or replace function public.get_weekly_insurance_worklist(p_week_start date default null)
returns table (
  resident_id        uuid,
  resident_name      text,
  facility_id        uuid,
  home_number        text,
  home_name          text,
  insurer            text,
  scope_source       text,
  no_anthem_policy   boolean,
  last_checked_at    timestamptz,
  last_outcome       text,
  week_start         date,
  due_date           date,
  is_overdue         boolean,
  week_status        text,
  week_check_id      uuid,
  week_note          text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_week  date := coalesce(p_week_start, public.weekly_insurance_week_start(v_today));
begin
  if not public.can_record_weekly_insurance_check() then
    raise exception 'Only Resident Services, executives, the office manager or accounting may open the Weekly Insurance Check.'
      using errcode = '42501';
  end if;
  if extract(isodow from v_week) <> 1 then
    raise exception 'week_start must be a Monday' using errcode = '22023';
  end if;

  return query
  with sc as (select * from public.weekly_insurance_check_scope()),
  home as (
    select sc.resident_id,
           (select ro.facility_id
              from public.assignment a
              join public.bed b on b.id = a.bed_id
              join public.room ro on ro.id = b.room_id
             where a.resident_id = sc.resident_id and a.status = 'active'
             order by a.start_date desc nulls last, a.id
             limit 1) as facility_id
    from sc
  ),
  wk as (
    select c.*
    from public.weekly_insurance_check c
    where c.week_start = v_week
  ),
  done as (
    select distinct on (wk.resident_id) wk.resident_id, wk.id
    from wk
    where wk.review_status <> 'wrong' and wk.outcome <> 'unable_to_verify'
    order by wk.resident_id, wk.checked_at desc
  ),
  latest as (
    select distinct on (wk.resident_id) wk.resident_id, wk.id, wk.outcome, wk.review_status, wk.note
    from wk
    order by wk.resident_id, wk.checked_at desc
  ),
  last_any as (
    select distinct on (c.resident_id) c.resident_id, c.checked_at, c.outcome
    from public.weekly_insurance_check c
    where c.review_status <> 'wrong'
    order by c.resident_id, c.checked_at desc
  )
  select sc.resident_id,
         btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
         h.facility_id,
         f.home_number,
         f.name,
         'Anthem Blue Cross (Medi-Cal)'::text,
         sc.scope_source,
         not sc.has_anthem,
         la.checked_at,
         la.outcome,
         v_week,
         (v_week + 4)::date,
         (d.id is null and v_today > v_week + 4),
         case
           when d.id is not null then 'done'
           when l.id is null then 'not_checked'
           when l.review_status = 'wrong' then 'reopened'
           when l.outcome = 'unable_to_verify' then 'unable_to_verify'
           else 'not_checked'
         end,
         coalesce(d.id, l.id),
         l.note
  from sc
  join public.resident r on r.id = sc.resident_id
  left join home h on h.resident_id = sc.resident_id
  left join public.facility f on f.id = h.facility_id
  left join done d on d.resident_id = sc.resident_id
  left join latest l on l.resident_id = sc.resident_id
  left join last_any la on la.resident_id = sc.resident_id
  order by r.last_name, r.first_name, sc.resident_id;
end;
$$;

revoke all on function public.get_weekly_insurance_worklist(date) from public, anon;
grant execute on function public.get_weekly_insurance_worklist(date) to authenticated;

-- ── 6. record a check ────────────────────────────────────────────────────────
-- p_lapse_event_id is required for 'lapsed' (the UI records the check only
-- after CoverageLapseDialog has saved) and refused for the other outcomes.
create or replace function public.record_weekly_insurance_check(
  p_resident_id     uuid,
  p_outcome         text,
  p_screenshot_path text,
  p_note            text default null,
  p_lapse_event_id  uuid default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid  uuid := auth.uid();
  v_week date := public.weekly_insurance_week_start((now() at time zone 'America/Los_Angeles')::date);
  v_path text := nullif(btrim(p_screenshot_path), '');
  v_note text := nullif(btrim(p_note), '');
  v_id   uuid;
begin
  if v_uid is null or not public.can_record_weekly_insurance_check() then
    raise exception 'Only Resident Services, executives, the office manager or accounting may record a weekly insurance check.'
      using errcode = '42501';
  end if;

  if p_outcome is null or p_outcome not in ('active', 'lapsed', 'unable_to_verify') then
    raise exception 'Outcome must be active, lapsed or unable_to_verify.' using errcode = '22023';
  end if;

  if p_resident_id is null
     or not exists (select 1 from public.weekly_insurance_check_scope() s where s.resident_id = p_resident_id) then
    raise exception 'This resident is not on the Weekly Insurance Check list.' using errcode = '22023';
  end if;

  if v_path is null then
    raise exception 'A screenshot is required.' using errcode = '22023';
  end if;

  if v_path !~ ('^' || v_week::text || '/' || p_resident_id::text
                || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp)$') then
    raise exception 'Screenshot path must be %/%/<uuid>.png (or .jpg/.jpeg/.webp).', v_week, p_resident_id
      using errcode = '22023';
  end if;

  -- The file must exist in the private bucket and have been uploaded by the caller.
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'insurance-check-proofs'
      and o.name = v_path
      and (o.owner = v_uid or o.owner_id = v_uid::text)
  ) then
    raise exception 'Screenshot not found. Upload it first.' using errcode = '22023';
  end if;

  if p_outcome = 'unable_to_verify' and v_note is null then
    raise exception 'Unable to verify needs a note saying why.' using errcode = '22023';
  end if;

  if p_outcome = 'lapsed' then
    if p_lapse_event_id is null then
      raise exception 'Lapsed needs the coverage lapse that was just recorded.' using errcode = '22023';
    end if;
    if not exists (
      select 1 from public.coverage_lapse_event e
      where e.id = p_lapse_event_id and e.resident_id = p_resident_id::text
    ) then
      raise exception 'That coverage lapse does not belong to this resident.' using errcode = '22023';
    end if;
  elsif p_lapse_event_id is not null then
    raise exception 'A coverage lapse can only be linked to a lapsed outcome.' using errcode = '22023';
  end if;

  -- Serialise concurrent saves for the same resident/week, then refuse a
  -- second counting check (the unique index is the backstop).
  perform pg_advisory_xact_lock(hashtext('weekly_insurance_check:' || p_resident_id::text || ':' || v_week::text));

  if exists (
    select 1 from public.weekly_insurance_check c
    where c.resident_id = p_resident_id
      and c.week_start = v_week
      and c.review_status <> 'wrong'
      and c.outcome <> 'unable_to_verify'
  ) then
    raise exception 'This resident has already been checked this week.' using errcode = '23505';
  end if;

  if exists (select 1 from public.weekly_insurance_check c where c.screenshot_path = v_path) then
    raise exception 'That screenshot is already attached to another check.' using errcode = '23505';
  end if;

  insert into public.weekly_insurance_check
    (resident_id, week_start, checked_at, checked_by, outcome, screenshot_path, note, lapse_event_id)
  values
    (p_resident_id, v_week, now(), v_uid, p_outcome, v_path, v_note, p_lapse_event_id)
  returning id into v_id;

  return v_id;
end;
$$;

revoke all on function public.record_weekly_insurance_check(uuid, text, text, text, uuid) from public, anon;
grant execute on function public.record_weekly_insurance_check(uuid, text, text, text, uuid) to authenticated;

-- ── 7. spot check ────────────────────────────────────────────────────────────
-- Up to 10 random completed (active / lapsed), unreviewed checks for the week,
-- never the caller's own. Each call draws a fresh sample.
create or replace function public.spot_check_pick_10(p_week_start date)
returns table (
  id              uuid,
  resident_id     uuid,
  resident_name   text,
  outcome         text,
  checked_at      timestamptz,
  checked_by      uuid,
  checked_by_name text,
  screenshot_path text,
  note            text
)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_weekly_insurance_spot_checker() then
    raise exception 'Only the listed spot checkers may review weekly insurance checks.' using errcode = '42501';
  end if;
  if p_week_start is null or extract(isodow from p_week_start) <> 1 then
    raise exception 'week_start must be a Monday' using errcode = '22023';
  end if;

  return query
  select c.id, c.resident_id,
         btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
         c.outcome, c.checked_at, c.checked_by,
         coalesce(nullif(btrim(up.display_name), ''),
                  nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
                  up.email),
         c.screenshot_path, c.note
  from public.weekly_insurance_check c
  join public.resident r on r.id = c.resident_id
  left join public.user_profile up on up.id = c.checked_by
  where c.week_start = p_week_start
    and c.review_status = 'unreviewed'
    and c.outcome in ('active', 'lapsed')
    and c.checked_by <> auth.uid()
  order by random()
  limit 10;
end;
$$;

revoke all on function public.spot_check_pick_10(date) from public, anon;
grant execute on function public.spot_check_pick_10(date) to authenticated;

create or replace function public.mark_spot_check(p_check_id uuid, p_result text, p_note text default null)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.weekly_insurance_check%rowtype;
begin
  if v_uid is null or not public.is_weekly_insurance_spot_checker() then
    raise exception 'Only the listed spot checkers may review weekly insurance checks.' using errcode = '42501';
  end if;
  if p_result is null or p_result not in ('ok', 'wrong') then
    raise exception 'Result must be ok or wrong.' using errcode = '22023';
  end if;
  if p_result = 'wrong' and nullif(btrim(p_note), '') is null then
    raise exception 'Say what is wrong with this check.' using errcode = '22023';
  end if;

  select * into v_row from public.weekly_insurance_check where id = p_check_id for update;
  if not found then
    raise exception 'Check not found.' using errcode = 'P0002';
  end if;
  if v_row.checked_by = v_uid then
    raise exception 'You cannot review a check you recorded.' using errcode = '42501';
  end if;
  if v_row.review_status <> 'unreviewed' then
    raise exception 'This check has already been reviewed.' using errcode = '23505';
  end if;
  if v_row.outcome not in ('active', 'lapsed') then
    raise exception 'Only completed checks (active or lapsed) are spot checked.' using errcode = '22023';
  end if;

  update public.weekly_insurance_check
     set review_status = p_result,
         reviewed_by   = v_uid,
         reviewed_at   = now(),
         review_note   = nullif(btrim(p_note), '')
   where id = p_check_id;
end;
$$;

revoke all on function public.mark_spot_check(uuid, text, text) from public, anon;
grant execute on function public.mark_spot_check(uuid, text, text) to authenticated;

-- ── 8. private bucket insurance-check-proofs ────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('insurance-check-proofs', 'insurance-check-proofs', false, 5242880,
        array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Read (incl. signed-URL creation): recorders + spot checkers.
-- Upload: recorders only, and only at {Monday}/{resident uuid}/{uuid}.{ext}.
-- No update or delete policy: proofs are kept.
create policy "insurance_check_proofs_select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'insurance-check-proofs'
    and (public.can_record_weekly_insurance_check() or public.is_weekly_insurance_spot_checker())
  );

create policy "insurance_check_proofs_insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'insurance-check-proofs'
    and public.can_record_weekly_insurance_check()
    and name ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp)$'
  );

notify pgrst, 'reload schema';
