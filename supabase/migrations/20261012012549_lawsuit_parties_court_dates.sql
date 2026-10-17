-- ─────────────────────────────────────────────────────────────────────────────
-- Lawsuits: parties, court dates, judge / department.
--
-- WHAT: a real docket did not fit legal_case — several court dates, several
-- parties each with their own attorney and default status, a cross-complaint,
-- a judge and department. Adds:
--   legal_party       one row per party (side, our side or not, attorney, default status)
--   legal_court_date  one row per hearing / conference / trial date
--   legal_case        + judge, department, also_known_as, court_url (nullable)
--   legal_case_summary + next_court_date, next_court_event,
--                        earliest_scheduled_court_date, default_party_count
--   review_due_items() lawsuit block: also due when a scheduled court date is
--                      within 14 days (or today / past and still scheduled)
--
-- WHO: is_legal_exec() only, exactly like every other legal_* table. Nothing
-- here calls or changes is_legal_exec(), is_exec_projects_access() or
-- is_licensing_access(). anon has no grant on anything new.
--
-- WRITES: only through legal_party_add / _update / _remove and
-- legal_court_date_add / _update / _remove. They copy the legal_case_* RPC
-- pattern: SECURITY INVOKER (RLS still applies inside), an is_legal_exec()
-- check, and the transaction-local flag app.legal_case_rpc that the stamp
-- trigger requires — a direct insert/update from a client is refused. There
-- is no delete grant: Remove is a soft delete (deleted_at / deleted_by), the
-- same pattern as legal_document. Every change is written to legal_audit by
-- the existing legal_audit_write() trigger (user ids only).
--
-- review_due_items(): the permit and licensing blocks are word for word the
-- ones 20261009042645_licensing.sql shipped. Only the lawsuit block changes.
--
-- Existing legal_case columns (incl. individuals_named, individuals_removed,
-- attorney_name, attorney_firm) are untouched. No rows are seeded.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. legal_case: four nullable columns ────────────────────────────────────

alter table public.legal_case
  add column judge         text,
  add column department    text,
  add column also_known_as text,
  add column court_url     text;

-- ── 2. Tables ───────────────────────────────────────────────────────────────

create table public.legal_party (
  id                  uuid primary key default gen_random_uuid(),
  case_id             uuid not null references public.legal_case(id) on delete restrict,
  name                text not null check (length(btrim(name)) > 0),
  side                text not null check (side in
                        ('plaintiff', 'defendant', 'cross_complainant', 'cross_defendant', 'other')),
  is_our_side         boolean not null default false,
  attorney_name       text,
  attorney_firm       text,
  default_status      text not null default 'none' check (default_status in
                        ('none', 'default_entered', 'default_denied', 'default_judgment_requested',
                         'default_set_aside', 'judgment_entered')),
  default_status_date date,
  notes               text,
  created_by          uuid default auth.uid(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  deleted_at          timestamptz,
  deleted_by          uuid,
  constraint legal_party_deleted_pair_check check ((deleted_at is null) = (deleted_by is null))
);
comment on table public.legal_party is
  'Lawsuit parties (Executive section). is_legal_exec() only. Written only through legal_party_add / _update / _remove. Soft-delete only. Never seeded.';
create index legal_party_case_idx on public.legal_party (case_id) where deleted_at is null;

create table public.legal_court_date (
  id          uuid primary key default gen_random_uuid(),
  case_id     uuid not null references public.legal_case(id) on delete restrict,
  event_type  text not null check (length(btrim(event_type)) > 0),
  event_date  date not null,
  event_time  time,
  department  text,
  location    text,
  status      text not null default 'scheduled' check (status in
                ('scheduled', 'held', 'continued', 'vacated', 'rescheduled')),
  notes       text,
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  deleted_by  uuid,
  constraint legal_court_date_deleted_pair_check check ((deleted_at is null) = (deleted_by is null))
);
comment on table public.legal_court_date is
  'Lawsuit court dates (Executive section). is_legal_exec() only. Written only through legal_court_date_add / _update / _remove. Soft-delete only. Never seeded.';
create index legal_court_date_case_idx on public.legal_court_date (case_id, event_date) where deleted_at is null;

-- ── 3. Triggers: actor stamping, RPC-only writes, audit ─────────────────────

-- Who did it is ALWAYS the signed-in user; created_* and case_id never change;
-- deleted_by is stamped when deleted_at is first set. Any write without the
-- RPC flag is refused.
create or replace function public.legal_child_stamp()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if coalesce(current_setting('app.legal_case_rpc', true), '') <> 'on' then
    raise exception 'Use the Lawsuits page to change parties and court dates.' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    new.created_by := coalesce(v_uid, new.created_by);
    new.created_at := now();
    new.deleted_at := null;
    new.deleted_by := null;
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.case_id    := old.case_id;
    if new.deleted_at is not null and old.deleted_at is null then
      new.deleted_by := coalesce(v_uid, new.deleted_by);
    elsif new.deleted_at is null then
      new.deleted_by := null;
    else
      new.deleted_at := old.deleted_at;
      new.deleted_by := old.deleted_by;
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger trg_legal_party_stamp before insert or update on public.legal_party
  for each row execute function public.legal_child_stamp();
create trigger trg_legal_court_date_stamp before insert or update on public.legal_court_date
  for each row execute function public.legal_child_stamp();

-- The existing audit writer, unchanged (user ids only).
create trigger trg_legal_party_audit after insert or update or delete on public.legal_party
  for each row execute function public.legal_audit_write();
create trigger trg_legal_court_date_audit after insert or update or delete on public.legal_court_date
  for each row execute function public.legal_audit_write();

-- ── 4. RLS + grants ─────────────────────────────────────────────────────────

alter table public.legal_party      enable row level security;
alter table public.legal_court_date enable row level security;

revoke all on public.legal_party, public.legal_court_date from public, anon, authenticated;

-- Insert / update are needed by the SECURITY INVOKER RPCs; the stamp trigger
-- refuses them outside an RPC. No delete: Remove is a soft delete.
grant select, insert, update on public.legal_party      to authenticated;
grant select, insert, update on public.legal_court_date to authenticated;

create policy legal_party_exec_all on public.legal_party
  for all to authenticated using (public.is_legal_exec()) with check (public.is_legal_exec());
create policy legal_court_date_exec_all on public.legal_court_date
  for all to authenticated using (public.is_legal_exec()) with check (public.is_legal_exec());

-- ── 5. RPCs ─────────────────────────────────────────────────────────────────

-- Shared checks: caller, open case.
create or replace function public.legal_child_open_case(p_case_id uuid)
returns public.legal_case
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_case public.legal_case;
begin
  if not public.is_legal_exec() then
    raise exception 'Not authorized.' using errcode = '42501';
  end if;
  select * into v_case from public.legal_case where id = p_case_id;
  if not found then
    raise exception 'Case not found.' using errcode = 'P0002';
  end if;
  if v_case.stage = 'resolved' then
    raise exception 'This case is resolved.' using errcode = '22023';
  end if;
  return v_case;
end;
$$;

create or replace function public.legal_party_add(p_case_id uuid, p_party jsonb)
returns public.legal_party
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_row public.legal_party;
begin
  perform public.legal_child_open_case(p_case_id);
  perform set_config('app.legal_case_rpc', 'on', true);

  insert into public.legal_party (
    case_id, name, side, is_our_side, attorney_name, attorney_firm,
    default_status, default_status_date, notes
  )
  select
    p_case_id, btrim(r.name), r.side, coalesce(r.is_our_side, false),
    nullif(btrim(r.attorney_name), ''), nullif(btrim(r.attorney_firm), ''),
    coalesce(r.default_status, 'none'),
    case when coalesce(r.default_status, 'none') = 'none' then null else r.default_status_date end,
    nullif(btrim(r.notes), '')
  from jsonb_populate_record(null::public.legal_party, p_party) r
  returning * into v_row;

  perform set_config('app.legal_case_rpc', 'off', true);
  return v_row;
end;
$$;

-- Keys left out of p_party keep their current value.
create or replace function public.legal_party_update(p_party_id uuid, p_party jsonb)
returns public.legal_party
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_old public.legal_party;
  v_new public.legal_party;
begin
  if not public.is_legal_exec() then
    raise exception 'Not authorized.' using errcode = '42501';
  end if;
  select * into v_old from public.legal_party where id = p_party_id for update;
  if not found then
    raise exception 'Party not found.' using errcode = 'P0002';
  end if;
  if v_old.deleted_at is not null then
    raise exception 'This party was removed.' using errcode = '22023';
  end if;
  perform public.legal_child_open_case(v_old.case_id);

  v_new := jsonb_populate_record(v_old, p_party);
  perform set_config('app.legal_case_rpc', 'on', true);

  update public.legal_party
     set name                = btrim(v_new.name),
         side                = v_new.side,
         is_our_side         = coalesce(v_new.is_our_side, false),
         attorney_name       = nullif(btrim(v_new.attorney_name), ''),
         attorney_firm       = nullif(btrim(v_new.attorney_firm), ''),
         default_status      = coalesce(v_new.default_status, 'none'),
         default_status_date = case when coalesce(v_new.default_status, 'none') = 'none' then null
                                    else v_new.default_status_date end,
         notes               = nullif(btrim(v_new.notes), '')
   where id = p_party_id
  returning * into v_new;

  perform set_config('app.legal_case_rpc', 'off', true);
  return v_new;
end;
$$;

create or replace function public.legal_party_remove(p_party_id uuid)
returns public.legal_party
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_row public.legal_party;
begin
  if not public.is_legal_exec() then
    raise exception 'Not authorized.' using errcode = '42501';
  end if;
  select * into v_row from public.legal_party where id = p_party_id for update;
  if not found then
    raise exception 'Party not found.' using errcode = 'P0002';
  end if;
  if v_row.deleted_at is not null then
    raise exception 'This party was already removed.' using errcode = '22023';
  end if;

  perform set_config('app.legal_case_rpc', 'on', true);
  update public.legal_party set deleted_at = now() where id = p_party_id returning * into v_row;
  perform set_config('app.legal_case_rpc', 'off', true);
  return v_row;
end;
$$;

create or replace function public.legal_court_date_add(p_case_id uuid, p_court_date jsonb)
returns public.legal_court_date
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_row public.legal_court_date;
begin
  perform public.legal_child_open_case(p_case_id);
  perform set_config('app.legal_case_rpc', 'on', true);

  insert into public.legal_court_date (
    case_id, event_type, event_date, event_time, department, location, status, notes
  )
  select
    p_case_id, btrim(r.event_type), r.event_date, r.event_time,
    nullif(btrim(r.department), ''), nullif(btrim(r.location), ''),
    coalesce(r.status, 'scheduled'), nullif(btrim(r.notes), '')
  from jsonb_populate_record(null::public.legal_court_date, p_court_date) r
  returning * into v_row;

  perform set_config('app.legal_case_rpc', 'off', true);
  return v_row;
end;
$$;

-- Keys left out of p_court_date keep their current value.
create or replace function public.legal_court_date_update(p_court_date_id uuid, p_court_date jsonb)
returns public.legal_court_date
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_old public.legal_court_date;
  v_new public.legal_court_date;
begin
  if not public.is_legal_exec() then
    raise exception 'Not authorized.' using errcode = '42501';
  end if;
  select * into v_old from public.legal_court_date where id = p_court_date_id for update;
  if not found then
    raise exception 'Court date not found.' using errcode = 'P0002';
  end if;
  if v_old.deleted_at is not null then
    raise exception 'This court date was removed.' using errcode = '22023';
  end if;
  perform public.legal_child_open_case(v_old.case_id);

  v_new := jsonb_populate_record(v_old, p_court_date);
  perform set_config('app.legal_case_rpc', 'on', true);

  update public.legal_court_date
     set event_type = btrim(v_new.event_type),
         event_date = v_new.event_date,
         event_time = v_new.event_time,
         department = nullif(btrim(v_new.department), ''),
         location   = nullif(btrim(v_new.location), ''),
         status     = coalesce(v_new.status, 'scheduled'),
         notes      = nullif(btrim(v_new.notes), '')
   where id = p_court_date_id
  returning * into v_new;

  perform set_config('app.legal_case_rpc', 'off', true);
  return v_new;
end;
$$;

create or replace function public.legal_court_date_remove(p_court_date_id uuid)
returns public.legal_court_date
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_row public.legal_court_date;
begin
  if not public.is_legal_exec() then
    raise exception 'Not authorized.' using errcode = '42501';
  end if;
  select * into v_row from public.legal_court_date where id = p_court_date_id for update;
  if not found then
    raise exception 'Court date not found.' using errcode = 'P0002';
  end if;
  if v_row.deleted_at is not null then
    raise exception 'This court date was already removed.' using errcode = '22023';
  end if;

  perform set_config('app.legal_case_rpc', 'on', true);
  update public.legal_court_date set deleted_at = now() where id = p_court_date_id returning * into v_row;
  perform set_config('app.legal_case_rpc', 'off', true);
  return v_row;
end;
$$;

revoke all on function public.legal_child_stamp() from public, anon, authenticated;
revoke all on function public.legal_child_open_case(uuid) from public, anon;
revoke all on function public.legal_party_add(uuid, jsonb) from public, anon;
revoke all on function public.legal_party_update(uuid, jsonb) from public, anon;
revoke all on function public.legal_party_remove(uuid) from public, anon;
revoke all on function public.legal_court_date_add(uuid, jsonb) from public, anon;
revoke all on function public.legal_court_date_update(uuid, jsonb) from public, anon;
revoke all on function public.legal_court_date_remove(uuid) from public, anon;
grant execute on function public.legal_child_open_case(uuid) to authenticated;
grant execute on function public.legal_party_add(uuid, jsonb) to authenticated;
grant execute on function public.legal_party_update(uuid, jsonb) to authenticated;
grant execute on function public.legal_party_remove(uuid) to authenticated;
grant execute on function public.legal_court_date_add(uuid, jsonb) to authenticated;
grant execute on function public.legal_court_date_update(uuid, jsonb) to authenticated;
grant execute on function public.legal_court_date_remove(uuid) to authenticated;

-- ── 6. legal_case_summary: existing columns unchanged, four added at the end ─

-- security_invoker: the caller's RLS applies to every table read, so a
-- non-legal caller still gets zero rows. Dates are Pacific, never UTC.
create or replace view public.legal_case_summary
with (security_invoker = true) as
select
  c.id,
  c.nickname,
  c.legal_name,
  c.llc_id,
  c.stage,
  c.status_summary,
  c.discovery_turn,
  c.resolved_on,
  c.task_id,
  t.status   as task_status,
  coalesce(
    case when t.status in ('pending', 'rework') then t.due_date end,
    case when c.stage <> 'resolved' then lu.next_review_date end
  )          as next_review_date,
  lu.update_date as last_update_date,
  coalesce(p.total_paid, 0)::numeric(14,2) as total_paid,
  nc.event_date  as next_court_date,
  nc.event_type  as next_court_event,
  ec.event_date  as earliest_scheduled_court_date,
  coalesce(dp.n, 0)::integer as default_party_count
from public.legal_case c
left join public.task t on t.id = c.task_id
left join lateral (
  select u.update_date, u.next_review_date
  from public.legal_case_update u
  where u.case_id = c.id
  order by u.update_date desc, u.created_at desc
  limit 1
) lu on true
left join lateral (
  select sum(lp.amount) as total_paid from public.legal_payment lp where lp.case_id = c.id
) p on true
left join lateral (
  -- Earliest scheduled court date on or after today (Pacific).
  select d.event_date, d.event_type
  from public.legal_court_date d
  where d.case_id = c.id
    and d.deleted_at is null
    and d.status = 'scheduled'
    and d.event_date >= (now() at time zone 'America/Los_Angeles')::date
  order by d.event_date, d.event_time nulls last, d.created_at
  limit 1
) nc on true
left join lateral (
  -- Earliest date still marked scheduled, past ones included (the tile uses it).
  select min(d.event_date) as event_date
  from public.legal_court_date d
  where d.case_id = c.id
    and d.deleted_at is null
    and d.status = 'scheduled'
) ec on true
left join lateral (
  select count(*) as n
  from public.legal_party lp2
  where lp2.case_id = c.id
    and lp2.deleted_at is null
    and lp2.default_status in ('default_entered', 'default_judgment_requested')
) dp on true;
comment on view public.legal_case_summary is
  'Lawsuits list rows: next review date (open task due date, else latest update), total paid, next court date (Pacific), earliest still-scheduled court date and parties in default — computed on read.';
revoke all on public.legal_case_summary from public, anon, authenticated;
grant select on public.legal_case_summary to authenticated;

-- ── 7. Dashboard tile source ────────────────────────────────────────────────

-- Lawsuit block: due when the review date is today or earlier, OR the earliest
-- still-scheduled court date is within 14 days (today / past included). The
-- reason leads the status line ("Review", "Hearing Nov 4", "Review + hearing
-- Nov 4"), like the licensing block. Permit and licensing blocks: unchanged.
create or replace function public.review_due_items()
returns table (
  source           text,
  item_id          uuid,
  label            text,
  stage            text,
  status_summary   text,
  next_review_date date,
  is_overdue       boolean
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  -- Source: lawsuits. Gate: is_legal_exec(), nothing else.
  if public.is_legal_exec() then
    return query
      select 'lawsuit'::text, d.id, d.nickname, d.stage,
             concat_ws(' · ',
               case when d.review_due and d.hearing_due
                      then 'Review + hearing ' || to_char(d.hearing_date, 'Mon FMDD')
                    when d.hearing_due then 'Hearing ' || to_char(d.hearing_date, 'Mon FMDD')
                    else 'Review' end,
               d.status_summary),
             least(case when d.review_due then d.next_review_date end,
                   case when d.hearing_due then d.hearing_date end),
             (d.review_due and d.next_review_date < v_today)
               or (d.hearing_due and d.hearing_date < v_today)
        from (
          select s.id, s.nickname, s.stage, s.status_summary, s.next_review_date,
                 s.earliest_scheduled_court_date as hearing_date,
                 coalesce(s.next_review_date <= v_today, false)                    as review_due,
                 coalesce(s.earliest_scheduled_court_date <= v_today + 14, false) as hearing_due
            from public.legal_case_summary s
           where s.stage <> 'resolved'
        ) d
       where d.review_due or d.hearing_due
       order by 6, 3;
  end if;
  -- Source: permits & projects. Gate: is_exec_projects_access(), nothing else.
  if public.is_exec_projects_access() then
    return query
      select 'permit'::text, s.id, s.nickname, s.stage, s.status_summary, s.next_review_date,
             s.next_review_date < v_today
        from public.permit_item_summary s
       where s.resolved_on is null
         and s.deleted_at is null
         and s.next_review_date is not null
         and s.next_review_date <= v_today
       order by s.next_review_date, s.nickname;
  end if;
  -- Source: licensing. Gate: is_licensing_access(), nothing else.
  if public.is_licensing_access() then
    return query
      select 'licensing'::text, d.id, d.nickname, d.stage,
             concat_ws(' · ',
               case when d.review_due and d.deadline_due
                      then 'Review + deadline ' || to_char(d.next_deadline_date, 'Mon DD')
                    when d.deadline_due then 'Deadline ' || to_char(d.next_deadline_date, 'Mon DD')
                    else 'Review' end,
               d.status_summary),
             least(case when d.review_due then d.next_review_date end,
                   case when d.deadline_due then d.next_deadline_date end),
             least(case when d.review_due then d.next_review_date end,
                   case when d.deadline_due then d.next_deadline_date end) < v_today
        from (
          select s.id, s.nickname, s.stage, s.status_summary, s.next_review_date, s.next_deadline_date,
                 coalesce(s.next_review_date <= v_today, false)   as review_due,
                 coalesce(s.next_deadline_date <= v_today, false) as deadline_due
            from public.licensing_item_summary s
           where s.resolved_on is null
             and s.deleted_at is null
        ) d
       where d.review_due or d.deadline_due
       order by 6, 3;
  end if;
  return;
end;
$$;
revoke all on function public.review_due_items() from public, anon;
grant execute on function public.review_due_items() to authenticated;

notify pgrst, 'reload schema';
