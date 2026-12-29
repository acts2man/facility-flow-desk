-- ─────────────────────────────────────────────────────────────────────────────
-- Anthem Recuperative Care, phases 1-3 (owner decision 2026-12-29: "Start phases 1-3 now").
--
-- Sacramento Senior Care LLC holds the Anthem Recuperative Care contract directly with Anthem (NOT through
-- MasterCare) and subcontracts every home a member stays in: one of our own homes, or an outside licensed home.
-- This migration adds:
--   1. the payer "Anthem Recuperative Care" (canonical anthem_recuperative). Automation is OFF and the schedule is
--      manual: NOTHING bills this payer until phase 4 (billing), which needs the owner's OK. No billing profile,
--      invoice or customer is created here.
--   2. outside subcontracted homes: recup_home + documents (license, MOU), inspections and corrective action notices.
--      A stay in an outside home is NOT a resident and never touches occupancy (no assignment, bed or resident row).
--   3. the Recuperative track per lead (recup_track), modelled on mc_lt_track but in its own tables:
--      home choice (our home / outside home), intake and admission dates, Anthem authorizations (one row per span,
--      up to 91 days each), the 182-day global cap over a rolling 12 months, and the dated duties:
--        - Housing Transition Navigation referral within 3 days of the intake assessment;
--        - progress update within 10 days of admission, then at least monthly (sent through the Return
--          Transmission File in Care Central);
--        - reauthorization filed no earlier than 30 days before the authorization ends (task opens that day);
--        - unplanned exit notice to Anthem's CS Service Coordinator / ECM provider within 24 hours;
--        - discharge summary to Anthem by secure email within 1 business day of the exit.
--      Sources: CalAIM CS Provider Guide p.49-51, Anthem onboarding (Dec 23), P&Ps SSC-CS-006 / 011.
--      Each due duty becomes a task for every active Resident Services Coordinator (task_type 'recup_duty',
--      reviewer = assignee so Mark done closes it); recording the duty on the card closes the tasks.
--
-- Access: public.can_use_recup_track() = the same seats as the MasterCare Long-Term track (placement,
-- Resident Services, office manager, executives). Every table is RLS-on with no client grant; every read and write
-- goes through the SECURITY DEFINER functions below. Private bucket recup-home-documents, signed links only.
-- Touches no billing table other than the one payer_alias insert. lead.status is read, never written.
-- ─────────────────────────────────────────────────────────────────────────────


-- ── 1. payer (automation off: phase 4 decides billing) ──────────────────────
insert into public.payer_alias (alias, canonical, category, active, billing_type, prepaid, proration_allowed,
  move_in_proration_allowed, move_out_proration_allowed, hold_adjustment_type, invoice_schedule,
  billing_period_direction, billing_calculation_method, manual_only, automation_enabled, rate_type, default_rate,
  payment_terms_days, authorization_required, collections_track, notes)
select 'Anthem Recuperative Care', 'anthem_recuperative', 'government', true, 'usage_based', false, true,
  true, false, 'none', 'manual', 'reverse', 'daily_rate_by_days', true, false, 'daily', 213.37,
  45, true, 'program_slow',
  'Anthem Blue Cross Community Supports, Recuperative Care (T2033 U6, per diem). Contract held by Sacramento Senior Care LLC directly with Anthem, not MasterCare. Claims are entered in Care Central (Availity), one line per date of service. Billing in the CRM is not built yet (phase 4): automation is off and nothing generates invoices for this payer. Members may not be charged.'
where not exists (select 1 from public.payer_alias where canonical = 'anthem_recuperative');


-- ── 2. access + helpers ─────────────────────────────────────────────────────
-- Its own function so Recuperative access can move without moving MasterCare Long-Term access. Today: same seats.
create or replace function public.can_use_recup_track()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select public.can_use_mc_lt_track(); $$;
revoke all on function public.can_use_recup_track() from public, anon;
grant execute on function public.can_use_recup_track() to authenticated;

create or replace function public.is_recup_lead(p_lead_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$
  select exists (select 1 from public.lead l join public.payer_alias pa on pa.id = l.payer_alias_id
                  where l.id = p_lead_id and pa.canonical = 'anthem_recuperative');
$$;
revoke all on function public.is_recup_lead(uuid) from public, anon;
grant execute on function public.is_recup_lead(uuid) to authenticated;

create or replace function public.recup_today()
returns date language sql stable set search_path = public, pg_temp
as $$ select (now() at time zone 'America/Los_Angeles')::date; $$;

create or replace function public.recup_assert_seat()
returns void language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.can_use_recup_track() then
    raise exception 'Only placement, Resident Services, the office manager or an executive may use Recuperative Care.'
      using errcode = '42501';
  end if;
end;
$$;
revoke all on function public.recup_assert_seat() from public, anon, authenticated;


-- ── 3. outside subcontracted homes ──────────────────────────────────────────
create table if not exists public.recup_home (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null,
  address            text,
  phone              text,
  contact_name       text,
  contact_email      text,
  license_number     text,
  licensed_capacity  integer,
  license_expires_on date,
  mou_signed_on      date,
  status             text not null default 'active',
  notes              text,
  created_at         timestamptz not null default now(),
  created_by         uuid references public.user_profile(id) on delete set null,
  updated_at         timestamptz not null default now(),
  constraint recup_home_name_check check (btrim(name) <> ''),
  constraint recup_home_status_check check (status in ('active', 'inactive')),
  constraint recup_home_capacity_check check (licensed_capacity is null or licensed_capacity between 1 and 500)
);
create unique index if not exists uq_recup_home_name on public.recup_home (lower(btrim(name)));
alter table public.recup_home enable row level security;
revoke all on table public.recup_home from public, anon, authenticated;
create or replace trigger trg_recup_home_updated before update on public.recup_home
  for each row execute function public.set_updated_at();

create table if not exists public.recup_home_document (
  id          uuid primary key default gen_random_uuid(),
  home_id     uuid not null references public.recup_home(id) on delete cascade,
  kind        text not null,
  label       text,
  path        text not null,
  uploaded_by uuid references public.user_profile(id) on delete set null,
  uploaded_at timestamptz not null default now(),
  constraint recup_home_document_kind_check check (kind in ('license', 'mou', 'other'))
);
alter table public.recup_home_document enable row level security;
revoke all on table public.recup_home_document from public, anon, authenticated;

create table if not exists public.recup_home_inspection (
  id            uuid primary key default gen_random_uuid(),
  home_id       uuid not null references public.recup_home(id) on delete cascade,
  inspected_on  date not null,
  inspector     text,
  result        text not null,
  notes         text,
  document_path text,
  created_by    uuid references public.user_profile(id) on delete set null,
  created_at    timestamptz not null default now(),
  constraint recup_home_inspection_result_check check (result in ('passed', 'findings'))
);
alter table public.recup_home_inspection enable row level security;
revoke all on table public.recup_home_inspection from public, anon, authenticated;

create table if not exists public.recup_home_corrective_action (
  id            uuid primary key default gen_random_uuid(),
  home_id       uuid not null references public.recup_home(id) on delete cascade,
  inspection_id uuid references public.recup_home_inspection(id) on delete set null,
  issued_on     date not null,
  finding       text not null,
  due_on        date not null,
  status        text not null default 'open',
  closed_on     date,
  closed_note   text,
  document_path text,
  created_by    uuid references public.user_profile(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint recup_ca_finding_check check (btrim(finding) <> ''),
  constraint recup_ca_due_check check (due_on >= issued_on),
  constraint recup_ca_status_check check (status in ('open', 'closed')),
  constraint recup_ca_closed_check check ((status = 'closed') = (closed_on is not null))
);
alter table public.recup_home_corrective_action enable row level security;
revoke all on table public.recup_home_corrective_action from public, anon, authenticated;
create or replace trigger trg_recup_ca_updated before update on public.recup_home_corrective_action
  for each row execute function public.set_updated_at();


-- ── 4. the track ────────────────────────────────────────────────────────────
create table if not exists public.recup_track (
  id                     uuid primary key default gen_random_uuid(),
  lead_id                uuid not null unique references public.lead(id) on delete cascade,
  home_kind              text,
  facility_id            uuid references public.facility(id) on delete set null,
  recup_home_id          uuid references public.recup_home(id) on delete set null,
  intake_date            date,
  admission_date         date,
  -- Global-cap days Anthem's Total Member View showed as already used (other providers), and the date it was read.
  prior_cap_days         integer not null default 0,
  prior_cap_as_of        date,
  htns_referral_on       date,
  htns_referral_by       uuid references public.user_profile(id) on delete set null,
  discharge_date         date,
  discharge_kind         text,
  discharge_recorded_by  uuid references public.user_profile(id) on delete set null,
  unplanned_notice_at    timestamptz,
  unplanned_notice_by    uuid references public.user_profile(id) on delete set null,
  discharge_summary_at   timestamptz,
  discharge_summary_by   uuid references public.user_profile(id) on delete set null,
  created_at             timestamptz not null default now(),
  created_by             uuid references public.user_profile(id) on delete set null,
  updated_at             timestamptz not null default now(),
  constraint recup_track_home_kind_check check (home_kind is null or home_kind in ('our_home', 'outside_home')),
  constraint recup_track_home_match_check check (
    (home_kind is null and facility_id is null and recup_home_id is null)
    or (home_kind = 'our_home' and recup_home_id is null)
    or (home_kind = 'outside_home' and facility_id is null)),
  constraint recup_track_prior_days_check check (prior_cap_days between 0 and 182),
  constraint recup_track_admission_check check (admission_date is null or intake_date is null or admission_date >= intake_date),
  constraint recup_track_discharge_kind_check check (
    (discharge_date is null and discharge_kind is null) or (discharge_date is not null and discharge_kind in ('planned', 'unplanned'))),
  constraint recup_track_notice_check check (unplanned_notice_at is null or discharge_kind = 'unplanned'),
  constraint recup_track_summary_check check (discharge_summary_at is null or discharge_date is not null)
);
alter table public.recup_track enable row level security;
revoke all on table public.recup_track from public, anon, authenticated;
create or replace trigger trg_recup_track_updated before update on public.recup_track
  for each row execute function public.set_updated_at();

create table if not exists public.recup_authorization (
  id            uuid primary key default gen_random_uuid(),
  track_id      uuid not null references public.recup_track(id) on delete cascade,
  kind          text not null default 'initial',
  auth_number   text,
  submitted_on  date,
  status        text not null default 'pending',
  start_date    date not null,
  end_date      date not null,
  notes         text,
  created_by    uuid references public.user_profile(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint recup_auth_kind_check check (kind in ('initial', 'reauth')),
  constraint recup_auth_status_check check (status in ('pending', 'approved', 'denied')),
  -- Anthem authorizes up to 91 days per span.
  constraint recup_auth_span_check check (end_date >= start_date and end_date - start_date + 1 <= 91)
);
create index if not exists recup_authorization_track_idx on public.recup_authorization (track_id, start_date);
alter table public.recup_authorization enable row level security;
revoke all on table public.recup_authorization from public, anon, authenticated;
create or replace trigger trg_recup_auth_updated before update on public.recup_authorization
  for each row execute function public.set_updated_at();

create table if not exists public.recup_track_event (
  id            uuid primary key default gen_random_uuid(),
  track_id      uuid not null references public.recup_track(id) on delete cascade,
  event_type    text not null,
  event_on      date,
  notes         text,
  actor_user_id uuid references public.user_profile(id) on delete set null,
  metadata      jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  constraint recup_track_event_type_check check (event_type in (
    'started', 'details', 'authorization', 'htns_referral', 'progress_update', 'discharge',
    'unplanned_notice', 'discharge_summary', 'note'))
);
create index if not exists recup_track_event_track_idx on public.recup_track_event (track_id, created_at desc);
alter table public.recup_track_event enable row level security;
revoke all on table public.recup_track_event from public, anon, authenticated;


-- ── 5. cap and due items (derived, never stored) ────────────────────────────
-- Global-cap days in the 12 months ending at the latest authorization end: approved and pending authorization days
-- inside that window, plus the days Total Member View showed (when read inside the window). Must stay <= 182.
create or replace function public.recup_cap_used(p_track_id uuid)
returns integer language sql stable security definer set search_path = public, pg_temp
as $$
  with w as (
    select coalesce(max(a.end_date), public.recup_today()) as win_end
      from public.recup_authorization a where a.track_id = p_track_id and a.status <> 'denied'
  )
  select coalesce((
      select sum(greatest(0, least(a.end_date, w.win_end) - greatest(a.start_date, w.win_end - 364) + 1))
        from public.recup_authorization a
       where a.track_id = p_track_id and a.status <> 'denied'), 0)::integer
       + coalesce((select case when t.prior_cap_as_of is null or t.prior_cap_as_of >= w.win_end - 364
                               then t.prior_cap_days else 0 end
                     from public.recup_track t where t.id = p_track_id), 0)
    from w;
$$;
revoke all on function public.recup_cap_used(uuid) from public, anon, authenticated;

create or replace function public.recup_due_items(p_today date default null)
returns table (track_id uuid, lead_id uuid, kind text, label text, open_date date, due_date date,
               item_key uuid, lead_name text, initials text)
language sql stable security definer set search_path = public, pg_temp
as $$
  with t as (
    select tr.*,
           btrim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) as lead_name,
           upper(left(btrim(coalesce(l.first_name, '')), 1)) || '.' ||
           upper(left(btrim(coalesce(l.last_name, '')), 1)) || '.' as initials,
           (select max(e.event_on) from public.recup_track_event e
             where e.track_id = tr.id and e.event_type = 'progress_update') as last_progress_on,
           (select a.end_date from public.recup_authorization a
             where a.track_id = tr.id and a.status = 'approved'
             order by a.end_date desc limit 1) as last_auth_end
      from public.recup_track tr
      join public.lead l on l.id = tr.lead_id
     where coalesce(l.status, '') <> 'closed_lost'
       and public.is_recup_lead(tr.lead_id)
  ),
  items as (
    select t.id, t.lead_id, 'htns_referral'::text as kind,
           'Refer the member to a Housing Transition Navigation provider'::text as label,
           t.intake_date as open_date, t.intake_date + 3 as due_date, t.lead_name, t.initials
      from t where t.intake_date is not null and t.htns_referral_on is null and t.discharge_date is null
    union all
    select t.id, t.lead_id, 'progress_update',
           case when t.last_progress_on is null then 'Send the 10-day progress update (Return Transmission File)'
                else 'Send the monthly progress update (Return Transmission File)' end,
           coalesce((t.last_progress_on + interval '1 month')::date, t.admission_date + 10) - 3,
           coalesce((t.last_progress_on + interval '1 month')::date, t.admission_date + 10),
           t.lead_name, t.initials
      from t where t.admission_date is not null and t.discharge_date is null
    union all
    select t.id, t.lead_id, 'reauthorization',
           'File the reauthorization (new referral + Reauthorization Form) in Care Central',
           t.last_auth_end - 30, t.last_auth_end - 30, t.lead_name, t.initials
      from t
     where t.last_auth_end is not null and t.discharge_date is null
       and not exists (select 1 from public.recup_authorization a2
                        where a2.track_id = t.id and a2.status <> 'denied' and a2.start_date > t.last_auth_end - 1
                          and a2.end_date > t.last_auth_end)
    union all
    select t.id, t.lead_id, 'unplanned_notice',
           'Notify Anthem''s CS Service Coordinator and the ECM provider of the unplanned exit',
           t.discharge_date, t.discharge_date + 1, t.lead_name, t.initials
      from t where t.discharge_kind = 'unplanned' and t.unplanned_notice_at is null
    union all
    select t.id, t.lead_id, 'discharge_summary',
           'Send the discharge summary to Anthem by secure email',
           t.discharge_date, public.add_work_days(t.discharge_date, 1), t.lead_name, t.initials
      from t where t.discharge_date is not null and t.discharge_summary_at is null
  )
  select i.id, i.lead_id, i.kind, i.label, i.open_date, i.due_date,
         md5(i.id::text || ':' || i.kind || ':' || i.due_date::text)::uuid, i.lead_name, i.initials
    from items i;
$$;
revoke all on function public.recup_due_items(date) from public, anon, authenticated;


-- ── 6. tasks for due duties ─────────────────────────────────────────────────
create unique index if not exists uq_task_recup_duty_once
  on public.task (source_entity_id, assigned_to) where task_type = 'recup_duty';

create or replace function public.recup_duty_sync(p_dry_run boolean default true, p_today date default null)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
  v_today   date := coalesce(p_today, public.recup_today());
  v_keys    uuid[];
  r         record;
  p         record;
  v_task    uuid;
  v_created integer := 0;
  v_closed  integer := 0;
  v_open    integer := 0;
begin
  perform pg_advisory_xact_lock(hashtext('recup_duty_sync'));
  select coalesce(array_agg(d.item_key), '{}') into v_keys from public.recup_due_items(v_today) d;

  if coalesce(p_dry_run, true) then
    select count(*) into v_closed from public.task t
     where t.task_type = 'recup_duty' and t.status in ('pending', 'rework', 'submitted')
       and not (t.source_entity_id = any (v_keys));
  else
    update public.task t
       set status = 'approved', closed_at = now(), reviewed_at = now(), last_activity_at = now(),
           review_note = 'Closed automatically on ' || to_char(v_today, 'Mon DD') ||
                         ': the duty was recorded on the Recuperative Care card, or is no longer needed.'
     where t.task_type = 'recup_duty' and t.status in ('pending', 'rework', 'submitted')
       and not (t.source_entity_id = any (v_keys));
    get diagnostics v_closed = row_count;
  end if;

  for r in select * from public.recup_due_items(v_today) d where d.open_date <= v_today loop
    v_open := v_open + 1;
    for p in
      select distinct up.id
        from public.user_profile up
        join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
         and public.normalize_role(fa.assigned_role) = 'resident_services_coordinator'
    loop
      if coalesce(p_dry_run, true) then
        if not exists (select 1 from public.task t where t.task_type = 'recup_duty'
                        and t.source_entity_id = r.item_key and t.assigned_to = p.id) then
          v_created := v_created + 1;
        end if;
      else
        v_task := null;
        insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                                 assigned_to, reviewer_id, status, source_entity_type, source_entity_id,
                                 department, last_activity_at)
        values ('Recuperative Care (' || r.initials || '): ' || r.label,
                r.label || ' for ' || r.lead_name || ', due ' || to_char(r.due_date, 'Mon DD') ||
                  '. Open the lead: /leads/' || r.lead_id ||
                  E'\nThen record it on the Recuperative Care card.',
                'Closes by itself once it is recorded on the lead''s Recuperative Care card. Mark done also closes it.',
                r.due_date, case when r.kind in ('unplanned_notice', 'discharge_summary') then 'high' else 'normal' end,
                'auto', 'recup_duty', p.id, p.id, 'pending', 'recup_duty', r.item_key,
                'resident_services', now())
        on conflict do nothing
        returning id into v_task;
        if v_task is not null then v_created := v_created + 1; end if;
      end if;
    end loop;
  end loop;

  return jsonb_build_object('ok', true, 'dry_run', coalesce(p_dry_run, true), 'today', v_today,
                            'open_items', v_open, 'tasks_created', v_created, 'tasks_closed', v_closed);
end;
$$;
revoke all on function public.recup_duty_sync(boolean, date) from public, anon, authenticated;

create or replace function public.recup_duty_sync_trigger()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  begin
    perform public.recup_duty_sync(false, null);
  exception when others then
    raise warning 'recup_duty_sync failed: %', sqlerrm;
  end;
  return null;
end;
$$;
revoke all on function public.recup_duty_sync_trigger() from public, anon, authenticated;

create or replace trigger trg_recup_track_duty_sync after insert or update on public.recup_track
  for each statement execute function public.recup_duty_sync_trigger();
create or replace trigger trg_recup_event_duty_sync after insert on public.recup_track_event
  for each statement execute function public.recup_duty_sync_trigger();
create or replace trigger trg_recup_auth_duty_sync after insert or update on public.recup_authorization
  for each statement execute function public.recup_duty_sync_trigger();

-- 15:15 UTC daily (the 24-hour and 1-business-day duties do not wait for Monday). Created only when missing.
do $$
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed here - recup-duty-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'recup-duty-daily') then return; end if;
  perform cron.schedule('recup-duty-daily', '15 15 * * *', 'select public.recup_duty_sync(false);');
end $$;


-- ── 7. reads ────────────────────────────────────────────────────────────────
create or replace function public.recup_track_json(p_track_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'track', to_jsonb(t) || jsonb_build_object(
       'status', case when t.discharge_date is not null then 'discharged'
                      when t.admission_date is not null and exists (select 1 from public.recup_authorization a
                             where a.track_id = t.id and a.status = 'approved') then 'in_stay'
                      when exists (select 1 from public.recup_authorization a
                             where a.track_id = t.id and a.status = 'approved') then 'authorized'
                      else 'referral' end,
       'cap_used', public.recup_cap_used(t.id),
       'facility_name', (select f.name from public.facility f where f.id = t.facility_id),
       'recup_home_name', (select h.name from public.recup_home h where h.id = t.recup_home_id)),
    'authorizations', coalesce((select jsonb_agg(to_jsonb(a) order by a.start_date, a.created_at)
                                  from public.recup_authorization a where a.track_id = t.id), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(to_jsonb(e) order by e.created_at desc, e.id)
                          from public.recup_track_event e where e.track_id = t.id), '[]'::jsonb),
    'due', coalesce((select jsonb_agg(jsonb_build_object('kind', d.kind, 'label', d.label,
                                                         'open_date', d.open_date, 'due_date', d.due_date)
                                      order by d.due_date)
                       from public.recup_due_items(null) d where d.track_id = t.id), '[]'::jsonb)
  )
  from public.recup_track t where t.id = p_track_id;
$$;
revoke all on function public.recup_track_json(uuid) from public, anon, authenticated;

create or replace function public.recup_track_get(p_lead_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
  perform public.recup_assert_seat();
  if not public.is_recup_lead(p_lead_id) then
    raise exception 'This lead''s payer is not Anthem Recuperative Care.' using errcode = '22023';
  end if;
  select id into v_id from public.recup_track where lead_id = p_lead_id;
  return jsonb_build_object('ok', true, 'today', public.recup_today(), 'cap_limit', 182,
           'homes', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'home_number', f.home_number)
                                                order by f.home_number nulls last, f.name)
                                from public.facility f where f.facility_type = 'main' and f.status = 'active'), '[]'::jsonb),
           'outside_homes', coalesce((select jsonb_agg(jsonb_build_object('id', h.id, 'name', h.name) order by h.name)
                                        from public.recup_home h where h.status = 'active'), '[]'::jsonb))
         || coalesce(public.recup_track_json(v_id), jsonb_build_object('track', null));
end;
$$;
revoke all on function public.recup_track_get(uuid) from public, anon;
grant execute on function public.recup_track_get(uuid) to authenticated;


-- ── 8. track writes ─────────────────────────────────────────────────────────
create or replace function public.recup_track_for(p_lead_id uuid)
returns uuid language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
  perform public.recup_assert_seat();
  if not public.is_recup_lead(p_lead_id) then
    raise exception 'This lead''s payer is not Anthem Recuperative Care.' using errcode = '22023';
  end if;
  select id into v_id from public.recup_track where lead_id = p_lead_id;
  if v_id is null then
    perform pg_advisory_xact_lock(hashtext('recup_track_start:' || p_lead_id::text));
    select id into v_id from public.recup_track where lead_id = p_lead_id;
    if v_id is null then
      insert into public.recup_track (lead_id, created_by) values (p_lead_id, public.effective_actor_uuid())
      returning id into v_id;
      insert into public.recup_track_event (track_id, event_type, notes, actor_user_id)
      values (v_id, 'started', 'Recuperative Care track started', public.effective_actor_uuid());
    end if;
  end if;
  return v_id;
end;
$$;
revoke all on function public.recup_track_for(uuid) from public, anon, authenticated;

-- Home choice, intake / admission dates and the Total Member View days. Keys absent from p are left as they are.
create or replace function public.recup_track_save(p_lead_id uuid, p jsonb)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
  v_id   uuid := public.recup_track_for(p_lead_id);
  t      public.recup_track;
  v_kind text;
begin
  select * into t from public.recup_track where id = v_id for update;
  if p ? 'home_kind' then
    v_kind := nullif(p->>'home_kind', '');
    t.home_kind := v_kind;
    t.facility_id := case when v_kind = 'our_home' then nullif(p->>'facility_id', '')::uuid end;
    t.recup_home_id := case when v_kind = 'outside_home' then nullif(p->>'recup_home_id', '')::uuid end;
    if t.facility_id is not null and not exists (select 1 from public.facility f where f.id = t.facility_id
                                                   and f.facility_type = 'main' and f.status = 'active') then
      raise exception 'Pick one of our active homes.' using errcode = '22023';
    end if;
    if t.recup_home_id is not null and not exists (select 1 from public.recup_home h where h.id = t.recup_home_id
                                                     and h.status = 'active') then
      raise exception 'Pick an active outside home.' using errcode = '22023';
    end if;
  end if;
  if p ? 'intake_date' then t.intake_date := nullif(p->>'intake_date', '')::date; end if;
  if p ? 'admission_date' then t.admission_date := nullif(p->>'admission_date', '')::date; end if;
  if p ? 'prior_cap_days' then
    t.prior_cap_days := coalesce(nullif(p->>'prior_cap_days', '')::integer, 0);
    t.prior_cap_as_of := coalesce(nullif(p->>'prior_cap_as_of', '')::date, public.recup_today());
  end if;
  if t.admission_date is not null and t.intake_date is not null and t.admission_date < t.intake_date then
    raise exception 'The move-in date cannot be before the intake date.' using errcode = '22023';
  end if;
  update public.recup_track
     set home_kind = t.home_kind, facility_id = t.facility_id, recup_home_id = t.recup_home_id,
         intake_date = t.intake_date, admission_date = t.admission_date,
         prior_cap_days = t.prior_cap_days, prior_cap_as_of = t.prior_cap_as_of
   where id = v_id;
  insert into public.recup_track_event (track_id, event_type, notes, actor_user_id, metadata)
  values (v_id, 'details', 'Details saved', public.effective_actor_uuid(), coalesce(p, '{}'::jsonb));
  return jsonb_build_object('ok', true) || public.recup_track_json(v_id);
end;
$$;
revoke all on function public.recup_track_save(uuid, jsonb) from public, anon;
grant execute on function public.recup_track_save(uuid, jsonb) to authenticated;

-- Add or update one authorization. p: id (to update), kind, auth_number, submitted_on, status, start_date,
-- end_date, notes.
create or replace function public.recup_authorization_save(p_lead_id uuid, p jsonb)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
  v_id    uuid := public.recup_track_for(p_lead_id);
  v_auth  uuid := nullif(p->>'id', '')::uuid;
  v_kind  text := coalesce(nullif(p->>'kind', ''), 'initial');
  v_start date := nullif(p->>'start_date', '')::date;
  v_end   date := nullif(p->>'end_date', '')::date;
  v_sub   date := nullif(p->>'submitted_on', '')::date;
  v_prev  date;
  v_used  integer;
begin
  if v_start is null or v_end is null then
    raise exception 'Enter the authorization start and end dates.' using errcode = '22023';
  end if;
  if v_end < v_start or v_end - v_start + 1 > 91 then
    raise exception 'An authorization covers 1 to 91 days.' using errcode = '22023';
  end if;
  if v_kind = 'reauth' and v_sub is not null then
    select max(a.end_date) into v_prev from public.recup_authorization a
     where a.track_id = v_id and a.status = 'approved' and a.end_date < v_end
       and (v_auth is null or a.id <> v_auth);
    if v_prev is not null and v_sub < v_prev - 30 then
      raise exception 'Anthem takes a reauthorization no earlier than 30 days before the authorization ends (% or later).',
        to_char(v_prev - 30, 'Mon DD, YYYY') using errcode = '22023';
    end if;
  end if;
  if exists (select 1 from public.recup_authorization a where a.track_id = v_id and a.status <> 'denied'
              and (v_auth is null or a.id <> v_auth)
              and coalesce(nullif(p->>'status', ''), 'pending') <> 'denied'
              and a.start_date <= v_end and a.end_date >= v_start) then
    raise exception 'These dates overlap another authorization on this track.' using errcode = '22023';
  end if;

  if v_auth is null then
    insert into public.recup_authorization (track_id, kind, auth_number, submitted_on, status, start_date, end_date,
                                            notes, created_by)
    values (v_id, v_kind, nullif(btrim(p->>'auth_number'), ''), v_sub, coalesce(nullif(p->>'status', ''), 'pending'),
            v_start, v_end, nullif(btrim(p->>'notes'), ''), public.effective_actor_uuid())
    returning id into v_auth;
  else
    update public.recup_authorization
       set kind = v_kind, auth_number = nullif(btrim(p->>'auth_number'), ''), submitted_on = v_sub,
           status = coalesce(nullif(p->>'status', ''), status), start_date = v_start, end_date = v_end,
           notes = nullif(btrim(p->>'notes'), '')
     where id = v_auth and track_id = v_id;
    if not found then raise exception 'Authorization not found on this track.' using errcode = '22023'; end if;
  end if;
  v_used := public.recup_cap_used(v_id);
  insert into public.recup_track_event (track_id, event_type, notes, actor_user_id, metadata)
  values (v_id, 'authorization', 'Authorization saved', public.effective_actor_uuid(),
          jsonb_build_object('authorization_id', v_auth, 'status', coalesce(nullif(p->>'status', ''), 'pending'),
                             'start_date', v_start, 'end_date', v_end, 'cap_used', v_used));
  return jsonb_build_object('ok', true, 'over_cap', v_used > 182, 'cap_used', v_used) || public.recup_track_json(v_id);
end;
$$;
revoke all on function public.recup_authorization_save(uuid, jsonb) from public, anon;
grant execute on function public.recup_authorization_save(uuid, jsonb) to authenticated;

-- Record a dated duty: htns_referral, progress_update, unplanned_notice, discharge_summary, note.
create or replace function public.recup_record(p_lead_id uuid, p_kind text, p_on date default null, p_notes text default null)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
  v_id    uuid := public.recup_track_for(p_lead_id);
  v_on    date := coalesce(p_on, public.recup_today());
  v_actor uuid := public.effective_actor_uuid();
  t       public.recup_track;
begin
  if p_kind not in ('htns_referral', 'progress_update', 'unplanned_notice', 'discharge_summary', 'note') then
    raise exception 'Unknown entry.' using errcode = '22023';
  end if;
  if v_on > public.recup_today() then
    raise exception 'The date cannot be in the future.' using errcode = '22023';
  end if;
  select * into t from public.recup_track where id = v_id for update;
  if p_kind = 'note' and coalesce(btrim(p_notes), '') = '' then
    raise exception 'Type the note first.' using errcode = '22023';
  elsif p_kind = 'progress_update' and t.admission_date is null then
    raise exception 'Enter the move-in date first.' using errcode = '22023';
  elsif p_kind = 'unplanned_notice' and coalesce(t.discharge_kind, '') <> 'unplanned' then
    raise exception 'Record the unplanned exit first.' using errcode = '22023';
  elsif p_kind = 'discharge_summary' and t.discharge_date is null then
    raise exception 'Record the discharge first.' using errcode = '22023';
  end if;

  if p_kind = 'htns_referral' then
    update public.recup_track set htns_referral_on = v_on, htns_referral_by = v_actor where id = v_id;
  elsif p_kind = 'unplanned_notice' then
    update public.recup_track set unplanned_notice_at = now(), unplanned_notice_by = v_actor where id = v_id;
  elsif p_kind = 'discharge_summary' then
    update public.recup_track set discharge_summary_at = now(), discharge_summary_by = v_actor where id = v_id;
  end if;
  insert into public.recup_track_event (track_id, event_type, event_on, notes, actor_user_id)
  values (v_id, p_kind, v_on, nullif(btrim(p_notes), ''), v_actor);
  return jsonb_build_object('ok', true) || public.recup_track_json(v_id);
end;
$$;
revoke all on function public.recup_record(uuid, text, date, text) from public, anon;
grant execute on function public.recup_record(uuid, text, date, text) to authenticated;

create or replace function public.recup_discharge(p_lead_id uuid, p_date date, p_kind text, p_notes text default null)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare v_id uuid := public.recup_track_for(p_lead_id);
begin
  if p_date is null or p_kind not in ('planned', 'unplanned') then
    raise exception 'Enter the exit date and whether it was planned.' using errcode = '22023';
  end if;
  if p_date > public.recup_today() then
    raise exception 'The exit date cannot be in the future.' using errcode = '22023';
  end if;
  update public.recup_track
     set discharge_date = p_date, discharge_kind = p_kind, discharge_recorded_by = public.effective_actor_uuid(),
         unplanned_notice_at = case when p_kind = 'unplanned' then unplanned_notice_at end,
         unplanned_notice_by = case when p_kind = 'unplanned' then unplanned_notice_by end
   where id = v_id;
  insert into public.recup_track_event (track_id, event_type, event_on, notes, actor_user_id, metadata)
  values (v_id, 'discharge', p_date, nullif(btrim(p_notes), ''), public.effective_actor_uuid(),
          jsonb_build_object('kind', p_kind));
  return jsonb_build_object('ok', true) || public.recup_track_json(v_id);
end;
$$;
revoke all on function public.recup_discharge(uuid, date, text, text) from public, anon;
grant execute on function public.recup_discharge(uuid, date, text, text) to authenticated;


-- ── 9. outside homes: reads and writes ──────────────────────────────────────
create or replace function public.recup_homes_overview()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  perform public.recup_assert_seat();
  return jsonb_build_object('today', public.recup_today(), 'homes', coalesce((
    select jsonb_agg(to_jsonb(h) || jsonb_build_object(
             'documents', coalesce((select jsonb_agg(to_jsonb(d) order by d.uploaded_at desc)
                                      from public.recup_home_document d where d.home_id = h.id), '[]'::jsonb),
             'inspections', coalesce((select jsonb_agg(to_jsonb(i) order by i.inspected_on desc)
                                        from public.recup_home_inspection i where i.home_id = h.id), '[]'::jsonb),
             'corrective_actions', coalesce((select jsonb_agg(to_jsonb(c) order by c.status desc, c.due_on)
                                               from public.recup_home_corrective_action c where c.home_id = h.id), '[]'::jsonb),
             'members_in_stay', (select count(*) from public.recup_track t
                                  where t.recup_home_id = h.id and t.discharge_date is null))
           order by h.status, h.name)
      from public.recup_home h), '[]'::jsonb));
end;
$$;
revoke all on function public.recup_homes_overview() from public, anon;
grant execute on function public.recup_homes_overview() to authenticated;

create or replace function public.recup_home_save(p jsonb)
returns uuid language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare v_id uuid := nullif(p->>'id', '')::uuid;
begin
  perform public.recup_assert_seat();
  if coalesce(btrim(p->>'name'), '') = '' then
    raise exception 'Enter the home''s name.' using errcode = '22023';
  end if;
  if v_id is null then
    insert into public.recup_home (name, address, phone, contact_name, contact_email, license_number,
                                   licensed_capacity, license_expires_on, mou_signed_on, status, notes, created_by)
    values (btrim(p->>'name'), nullif(btrim(p->>'address'), ''), nullif(btrim(p->>'phone'), ''),
            nullif(btrim(p->>'contact_name'), ''), nullif(btrim(p->>'contact_email'), ''),
            nullif(btrim(p->>'license_number'), ''), nullif(p->>'licensed_capacity', '')::integer,
            nullif(p->>'license_expires_on', '')::date, nullif(p->>'mou_signed_on', '')::date,
            coalesce(nullif(p->>'status', ''), 'active'), nullif(btrim(p->>'notes'), ''), public.effective_actor_uuid())
    returning id into v_id;
  else
    update public.recup_home
       set name = btrim(p->>'name'), address = nullif(btrim(p->>'address'), ''), phone = nullif(btrim(p->>'phone'), ''),
           contact_name = nullif(btrim(p->>'contact_name'), ''), contact_email = nullif(btrim(p->>'contact_email'), ''),
           license_number = nullif(btrim(p->>'license_number'), ''),
           licensed_capacity = nullif(p->>'licensed_capacity', '')::integer,
           license_expires_on = nullif(p->>'license_expires_on', '')::date,
           mou_signed_on = nullif(p->>'mou_signed_on', '')::date,
           status = coalesce(nullif(p->>'status', ''), status), notes = nullif(btrim(p->>'notes'), '')
     where id = v_id;
    if not found then raise exception 'Home not found.' using errcode = '22023'; end if;
  end if;
  return v_id;
end;
$$;
revoke all on function public.recup_home_save(jsonb) from public, anon;
grant execute on function public.recup_home_save(jsonb) to authenticated;

create or replace function public.recup_home_path_ok(p_home uuid, p_path text)
returns boolean language sql immutable set search_path = public, pg_temp
as $$
  select p_path ~ ('^' || p_home::text || '/(license|mou|other|inspection|corrective_action)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|png|jpg|jpeg|webp)$');
$$;

create or replace function public.recup_home_document_add(p_home uuid, p_kind text, p_path text, p_label text default null)
returns uuid language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
  perform public.recup_assert_seat();
  if not exists (select 1 from public.recup_home where id = p_home) then
    raise exception 'Home not found.' using errcode = '22023';
  end if;
  if p_kind not in ('license', 'mou', 'other') or not public.recup_home_path_ok(p_home, p_path)
     or split_part(p_path, '/', 2) <> p_kind then
    raise exception 'That file was not stored in this home''s folder.' using errcode = '22023';
  end if;
  insert into public.recup_home_document (home_id, kind, label, path, uploaded_by)
  values (p_home, p_kind, nullif(btrim(p_label), ''), p_path, public.effective_actor_uuid())
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.recup_home_document_add(uuid, text, text, text) from public, anon;
grant execute on function public.recup_home_document_add(uuid, text, text, text) to authenticated;

create or replace function public.recup_home_inspection_add(p_home uuid, p jsonb)
returns uuid language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare v_id uuid; v_path text := nullif(p->>'document_path', '');
begin
  perform public.recup_assert_seat();
  if not exists (select 1 from public.recup_home where id = p_home) then
    raise exception 'Home not found.' using errcode = '22023';
  end if;
  if nullif(p->>'inspected_on', '') is null or coalesce(p->>'result', '') not in ('passed', 'findings') then
    raise exception 'Enter the inspection date and the result.' using errcode = '22023';
  end if;
  if v_path is not null and (not public.recup_home_path_ok(p_home, v_path) or split_part(v_path, '/', 2) <> 'inspection') then
    raise exception 'That file was not stored in this home''s folder.' using errcode = '22023';
  end if;
  insert into public.recup_home_inspection (home_id, inspected_on, inspector, result, notes, document_path, created_by)
  values (p_home, (p->>'inspected_on')::date, nullif(btrim(p->>'inspector'), ''), p->>'result',
          nullif(btrim(p->>'notes'), ''), v_path, public.effective_actor_uuid())
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.recup_home_inspection_add(uuid, jsonb) from public, anon;
grant execute on function public.recup_home_inspection_add(uuid, jsonb) to authenticated;

-- Issue (p has no id) or close (p.id + closed_on + closed_note) a corrective action notice.
create or replace function public.recup_corrective_action_save(p_home uuid, p jsonb)
returns uuid language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare v_id uuid := nullif(p->>'id', '')::uuid; v_path text := nullif(p->>'document_path', '');
begin
  perform public.recup_assert_seat();
  if not exists (select 1 from public.recup_home where id = p_home) then
    raise exception 'Home not found.' using errcode = '22023';
  end if;
  if v_path is not null and (not public.recup_home_path_ok(p_home, v_path) or split_part(v_path, '/', 2) <> 'corrective_action') then
    raise exception 'That file was not stored in this home''s folder.' using errcode = '22023';
  end if;
  if v_id is null then
    if coalesce(btrim(p->>'finding'), '') = '' or nullif(p->>'issued_on', '') is null or nullif(p->>'due_on', '') is null then
      raise exception 'Enter the finding, the date issued and the date it must be corrected by.' using errcode = '22023';
    end if;
    if (p->>'due_on')::date < (p->>'issued_on')::date then
      raise exception 'The correct-by date cannot be before the date issued.' using errcode = '22023';
    end if;
    insert into public.recup_home_corrective_action (home_id, inspection_id, issued_on, finding, due_on, document_path, created_by)
    values (p_home, nullif(p->>'inspection_id', '')::uuid, (p->>'issued_on')::date, btrim(p->>'finding'),
            (p->>'due_on')::date, v_path, public.effective_actor_uuid())
    returning id into v_id;
  else
    if nullif(p->>'closed_on', '') is null or coalesce(btrim(p->>'closed_note'), '') = '' then
      raise exception 'Enter the date it was corrected and what the re-check found.' using errcode = '22023';
    end if;
    update public.recup_home_corrective_action
       set status = 'closed', closed_on = (p->>'closed_on')::date, closed_note = btrim(p->>'closed_note'),
           document_path = coalesce(v_path, document_path)
     where id = v_id and home_id = p_home and status = 'open';
    if not found then raise exception 'Open notice not found for this home.' using errcode = '22023'; end if;
  end if;
  return v_id;
end;
$$;
revoke all on function public.recup_corrective_action_save(uuid, jsonb) from public, anon;
grant execute on function public.recup_corrective_action_save(uuid, jsonb) to authenticated;


-- ── 10. private bucket ──────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recup-home-documents', 'recup-home-documents', false, 20971520,
        array['application/pdf', 'image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "recup_home_documents_select" on storage.objects;
create policy "recup_home_documents_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'recup-home-documents' and public.can_use_recup_track());

drop policy if exists "recup_home_documents_insert" on storage.objects;
create policy "recup_home_documents_insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'recup-home-documents'
    and public.can_use_recup_track()
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(license|mou|other|inspection|corrective_action)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|png|jpg|jpeg|webp)$'
  );

notify pgrst, 'reload schema';
