-- ─────────────────────────────────────────────────────────────────────────────
-- MasterCare Long-Term lead track — PR 1 of the build. FOUNDATION ONLY.
--
-- WHAT THIS IS. A lead whose PRIMARY PAYER is MasterCare Long-Term goes through
-- four extra stages before it can be placed: verify the member's Anthem
-- eligibility, submit the referral packet, submit the Wrap packet (capturing the
-- MasterCare Care Navigator), and finally approval. This migration adds the data
-- and the rules for that track. It adds NO UI, sends NO email, registers NO cron
-- job and creates NO task.
--
-- WHAT IT DELIBERATELY DOES NOT TOUCH (owner decision 2026-11-18):
--   • public.lead.status and lead_status_check — unchanged. The four stages are
--     NOT lead statuses. A MasterCare Long-Term lead keeps moving through the
--     ordinary pipeline columns (lead / pre_assessment / full_assessment /
--     facility_tour / decision / placed) exactly as it does today, and the board,
--     the "Move to…" menu, the SLA chip and the mobile views are unaffected.
--   • every existing trigger on lead — trg_placement_payout_lead,
--     lead_intake_audit, lead_tentative_hold_audit, lead_tentative_hold_validate,
--     trg_lead_duplicate_person_guard, trg_lead_intake_required, trg_lead_updated.
--     None is created, dropped, altered or reordered here. The track is a
--     separate parallel table keyed to lead_id, so nothing on lead fires.
--   • MasterCare RECUPERATIVE and every other payer. The gate is the canonical
--     'mastercare_long_term' only.
--   • billing, payroll, check_register, contractor_payment, submit-wrap-packet
--     and every edge function.
--
-- SECURITY MODEL (the pattern of weekly_insurance_check and the legal_* tables).
-- All three tables have RLS ON, NO policy and NO grant to anon or authenticated.
-- Reaching a row is only possible through the SECURITY DEFINER functions below,
-- each of which checks public.can_use_mc_lt_track() first. A direct select,
-- insert, update or delete from the browser is refused by RLS (42501).
--
-- ATTRIBUTION. "Who" is stamped with public.effective_actor_uuid() (so Troy
-- Johnson's writes are attributed to the Executive Director seat, per
-- 20261109171449_effective_actor_identity_mapping.sql). "May they" always reads
-- the real auth.uid(). Never the other way round.
--
-- DATES. Every calendar date comes from public.mc_lt_today(), which is Pacific.
-- There is no bare current_date / now()::date anywhere in this file
-- (CLAUDE.md absolute rule 10).
--
-- STAGE LIST LIVES IN EXACTLY TWO PLACES: public.mc_lt_stages() below and
-- STAGES in src/lib/mcLongTermStages.js. src/lib/__tests__/mcLongTermTrack.test.js
-- fails if the two disagree. To change the list, replace that one SQL function in
-- a NEW migration and edit the constant in the same PR.
--
-- PROOF: supabase/tests/mc_lt_track/01_pr1_rollback_test.sql (run on live inside
-- a transaction that always ends in RAISE EXCEPTION, so nothing persists).
-- ─────────────────────────────────────────────────────────────────────────────


-- ── 1. Pacific "today" ───────────────────────────────────────────────────────
-- Supabase runs in UTC, so a bare current_date rolls forward to tomorrow between
-- ~16:00 PT and midnight. Every calendar date in this feature goes through here.
create or replace function public.mc_lt_today()
returns date
language sql
stable
set search_path = public, pg_temp
as $$
  select (now() at time zone 'America/Los_Angeles')::date;
$$;

revoke all on function public.mc_lt_today() from public, anon;
grant execute on function public.mc_lt_today() to authenticated;


-- ── 2. the stage list (one of its two homes) ─────────────────────────────────
-- Order IS the forward order: a track advances by exactly one position.
create or replace function public.mc_lt_stages()
returns text[]
language sql
immutable
set search_path = public, pg_temp
as $$
  select array['verify_eligibility', 'referral_packet', 'wrap_packet', 'approved'];
$$;

revoke all on function public.mc_lt_stages() from public, anon;
grant execute on function public.mc_lt_stages() to authenticated;

create or replace function public.mc_lt_stage_label(p_stage text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_stage
    when 'verify_eligibility' then 'Verify Eligibility'
    when 'referral_packet'    then 'Submit Referral Packet'
    when 'wrap_packet'        then 'Submit Wrap Packet'
    when 'approved'           then 'Approved'
    else coalesce(p_stage, '—')
  end;
$$;

revoke all on function public.mc_lt_stage_label(text) from public, anon;
grant execute on function public.mc_lt_stage_label(text) to authenticated;


-- ── 3. the gate: is this lead MasterCare Long-Term? ─────────────────────────
-- Dispatches on payer_alias.canonical, NEVER on the alias name or a substring.
-- src/lib/payerCanonical.js documents why: substring matching let ILS / ASC /
-- CalAIM / Charity fall through every render branch in the activation wizard.
-- MasterCare Recuperative ('mastercare_recuperative') is NOT this track.
-- A lead with no payer, or with payer_not_known, is not on the track.
create or replace function public.is_mc_lt_lead(p_lead_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.lead l
    join public.payer_alias pa on pa.id = l.payer_alias_id
    where l.id = p_lead_id
      and lower(btrim(coalesce(pa.canonical, ''))) = 'mastercare_long_term'
  );
$$;

revoke all on function public.is_mc_lt_lead(uuid) from public, anon;
grant execute on function public.is_mc_lt_lead(uuid) to authenticated;


-- ── 4. who may use the track ────────────────────────────────────────────────
-- PRIMARY functional role only. additional_roles do NOT widen it, a tab_access
-- token does not widen it, and platform role 'admin' does not widen it — the
-- same shape as can_record_weekly_insurance_check(). Reads the REAL auth.uid():
-- an authorization check is never routed through effective_actor_uuid().
create or replace function public.can_use_mc_lt_track()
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
        'placement_agent', 'resident_services_coordinator', 'executive_director',
        'app_manager', 'office_manager'
      ])
  );
$$;

revoke all on function public.can_use_mc_lt_track() from public, anon;
grant execute on function public.can_use_mc_lt_track() to authenticated;


-- ── 5. the track ────────────────────────────────────────────────────────────
create table if not exists public.mc_lt_track (
  id                     uuid primary key default gen_random_uuid(),
  lead_id                uuid not null unique references public.lead(id) on delete cascade,
  stage                  text not null default 'verify_eligibility',
  stage_entered_at       timestamptz not null default now(),

  -- MasterCare Care Navigator, captured at the wrap_packet stage. Name only is
  -- enough; phone and email are optional. navigator_known_at is stamped the
  -- FIRST time a name is recorded and never moved again — PR 4's follow-up
  -- cadence switches from "chase for the Navigator" to "weekly until approved"
  -- off this one timestamp.
  navigator_name         text,
  navigator_phone        text,
  navigator_email        text,
  navigator_known_at     timestamptz,

  -- One who/when pair per fact. *_by is a user_profile id, already mapped
  -- through effective_actor_uuid() by the function that wrote it.
  eligibility_checked_at timestamptz,
  eligibility_checked_by uuid references public.user_profile(id) on delete set null,
  referral_sent_at       timestamptz,
  referral_sent_by       uuid references public.user_profile(id) on delete set null,
  referral_accepted_at   timestamptz,
  referral_accepted_by   uuid references public.user_profile(id) on delete set null,
  wrap_submitted_at      timestamptz,
  wrap_submitted_by      uuid references public.user_profile(id) on delete set null,
  wrap_approved_at       timestamptz,
  wrap_approved_by       uuid references public.user_profile(id) on delete set null,

  created_at             timestamptz not null default now(),
  created_by             uuid references public.user_profile(id) on delete set null,
  updated_at             timestamptz not null default now(),

  -- The stage must be one of the four. A CHECK may call an IMMUTABLE function;
  -- this is the same construction licensing_item uses for licensing_stages(kind).
  constraint mc_lt_track_stage_check
    check (stage = any (public.mc_lt_stages())),

  -- A timestamp without its actor (or an actor without its timestamp) is a
  -- half-written fact. Refuse both halves separately.
  constraint mc_lt_track_eligibility_pair_check
    check ((eligibility_checked_at is null) = (eligibility_checked_by is null)),
  constraint mc_lt_track_referral_sent_pair_check
    check ((referral_sent_at is null) = (referral_sent_by is null)),
  constraint mc_lt_track_referral_accepted_pair_check
    check ((referral_accepted_at is null) = (referral_accepted_by is null)),
  constraint mc_lt_track_wrap_submitted_pair_check
    check ((wrap_submitted_at is null) = (wrap_submitted_by is null)),
  constraint mc_lt_track_wrap_approved_pair_check
    check ((wrap_approved_at is null) = (wrap_approved_by is null)),

  -- The Navigator is "known" only when there is a name to show.
  constraint mc_lt_track_navigator_known_check
    check (navigator_known_at is null or coalesce(btrim(navigator_name), '') <> ''),
  -- Light shape guard; mc_lt_record_navigator() refuses a bad address first.
  constraint mc_lt_track_navigator_email_check
    check (navigator_email is null or navigator_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),

  -- The payer cannot approve a packet that was never submitted.
  constraint mc_lt_track_approved_needs_submitted_check
    check (wrap_approved_at is null or wrap_submitted_at is not null)
);

comment on table public.mc_lt_track is
  'MasterCare Long-Term lead track (one row per lead). Parallel to lead.status, which it never changes. Written only by the mc_lt_* SECURITY DEFINER functions.';

alter table public.mc_lt_track enable row level security;
revoke all on table public.mc_lt_track from public, anon, authenticated;

create trigger trg_mc_lt_track_updated
  before update on public.mc_lt_track
  for each row execute function public.set_updated_at();


-- ── 6. the attempt log ──────────────────────────────────────────────────────
-- Modelled on insurance_workflow_activity (status ladder + activity log is the
-- shape that makes "every follow-up attempt tracked" answerable), but with RLS
-- ON — insurance_workflow_activity has RLS off, which is not copied here.
create table if not exists public.mc_lt_track_event (
  id            uuid primary key default gen_random_uuid(),
  track_id      uuid not null references public.mc_lt_track(id) on delete cascade,
  event_type    text not null,
  notes         text,
  actor_user_id uuid references public.user_profile(id) on delete set null,
  metadata      jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),

  constraint mc_lt_track_event_type_check
    check (event_type = any (array[
      'stage_change', 'navigator_captured', 'followup_attempt',
      'referral_accepted', 'wrap_submitted', 'wrap_approved', 'note'
    ]))
);

comment on table public.mc_lt_track_event is
  'Append-only-by-convention log for a MasterCare Long-Term track: stage moves, Navigator capture, every follow-up attempt, and the payer decisions.';

create index if not exists mc_lt_track_event_track_created_idx
  on public.mc_lt_track_event (track_id, created_at desc);

alter table public.mc_lt_track_event enable row level security;
revoke all on table public.mc_lt_track_event from public, anon, authenticated;


-- ── 7. escalation configuration (changes ONLY by a migration) ───────────────
-- PR 4 will create the follow-up tasks. The ROUTING RULE it will follow, recorded
-- here so the configuration and the rule live together (owner decision
-- 2026-11-18):
--   • the work copy goes to EVERY login whose primary role is placement_agent
--     (today Mike Her and Jose Aranda) — derived from the role at run time, never
--     a stored name list, so a new hire inherits it;
--   • a SEPARATE copy goes to the resident_services_coordinator, whose job is to
--     CHASE (not to do the work);
--   • overdue by 2 business days escalates to the tier-2 person below;
--   • overdue by 5 business days escalates to the tier-5 people below.
-- Troy Johnson is deliberately NOT in any tier.
--
-- RLS on, no policy, no grant to any client role: exactly like
-- weekly_insurance_spot_checkers. There is no app write path and there must
-- never be one, and it must NEVER move to app_config (any signed-in user can
-- write app_config, so that would make the escalation list user-editable).
-- NOTHING in this migration reads this table to create a task.
create table if not exists public.mc_lt_escalation_rule (
  tier_days integer not null,
  user_id   uuid    not null references public.user_profile(id) on delete cascade,
  added_at  timestamptz not null default now(),
  primary key (tier_days, user_id),
  constraint mc_lt_escalation_rule_tier_check check (tier_days in (2, 5))
);

comment on table public.mc_lt_escalation_rule is
  'Who an overdue MasterCare Long-Term follow-up escalates to, per business-day tier (2 and 5). Changes only by a migration, never from the app.';

alter table public.mc_lt_escalation_rule enable row level security;
revoke all on table public.mc_lt_escalation_rule from public, anon, authenticated;

-- Seeded by user_profile.id, looked up on live 2026-11-18. All three are active
-- logins whose PRIMARY functional role is executive_director:
--   7c46209b-2489-4f63-a2eb-8dacb8e0f1a0  Nina Johnson    ninaj1984@gmail.com
--   1648296e-5654-48ce-b713-6ebe983aa84a  Javier Castro   loveandserenity1@gmail.com
--   d3010beb-6d93-410c-a540-d596848d8e50  Mark Labella    csrreps@gmail.com
insert into public.mc_lt_escalation_rule (tier_days, user_id)
values (2, '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
       (5, '1648296e-5654-48ce-b713-6ebe983aa84a'),
       (5, 'd3010beb-6d93-410c-a540-d596848d8e50')
on conflict (tier_days, user_id) do nothing;

-- Read-only accessor so PR 4 (and the UI) never selects the locked table
-- directly. Returns ids, not emails.
create or replace function public.mc_lt_escalation_targets(p_tier_days integer default null)
returns table (tier_days integer, user_id uuid)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.can_use_mc_lt_track() then
    raise exception 'You do not have access to the MasterCare Long-Term track.' using errcode = '42501';
  end if;
  return query
    select e.tier_days, e.user_id
      from public.mc_lt_escalation_rule e
      join public.user_profile up on up.id = e.user_id
     where (p_tier_days is null or e.tier_days = p_tier_days)
       and up.is_active
     order by e.tier_days, e.user_id;
end;
$$;

revoke all on function public.mc_lt_escalation_targets(integer) from public, anon;
grant execute on function public.mc_lt_escalation_targets(integer) to authenticated;


-- ── 8. internal helpers (no grants: callable only from the definer functions) ─
-- Every entry point starts the same way: the caller must hold the role AND the
-- lead must be MasterCare Long-Term. One place, so no RPC can forget half of it.
create or replace function public.mc_lt_assert_access(p_lead_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.can_use_mc_lt_track() then
    raise exception 'Only placement, Resident Services, the office manager or an executive may use the MasterCare Long-Term track.'
      using errcode = '42501';
  end if;
  if p_lead_id is null or not exists (select 1 from public.lead where id = p_lead_id) then
    raise exception 'Lead not found.' using errcode = '22023';
  end if;
  if not public.is_mc_lt_lead(p_lead_id) then
    raise exception 'This lead is not on MasterCare Long-Term. This track is for MasterCare Long-Term leads only.'
      using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.mc_lt_assert_access(uuid) from public, anon, authenticated;

-- One row of a track as jsonb, with its events newest first.
create or replace function public.mc_lt_track_json(p_track_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'track', to_jsonb(t) || jsonb_build_object('stage_label', public.mc_lt_stage_label(t.stage)),
    'events', coalesce((
      select jsonb_agg(to_jsonb(e) order by e.created_at desc, e.id)
        from public.mc_lt_track_event e
       where e.track_id = t.id
    ), '[]'::jsonb)
  )
  from public.mc_lt_track t
  where t.id = p_track_id;
$$;

revoke all on function public.mc_lt_track_json(uuid) from public, anon, authenticated;


-- ── 9. the entry points ─────────────────────────────────────────────────────
-- All SECURITY DEFINER, all gated by mc_lt_assert_access(). Every mutator takes
-- p_dry_run (default false): with true it runs every check and reports what it
-- WOULD do, and writes nothing.

-- 9a. start the track. Idempotent: a second call returns the existing row.
create or replace function public.mc_lt_track_start(p_lead_id uuid, p_dry_run boolean default false)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := public.effective_actor_uuid();
  v_first text := (public.mc_lt_stages())[1];
  v_id    uuid;
begin
  perform public.mc_lt_assert_access(p_lead_id);

  select id into v_id from public.mc_lt_track where lead_id = p_lead_id;
  if v_id is not null then
    return jsonb_build_object('ok', true, 'created', false, 'dry_run', coalesce(p_dry_run, false))
           || public.mc_lt_track_json(v_id);
  end if;

  if coalesce(p_dry_run, false) then
    return jsonb_build_object('ok', true, 'dry_run', true, 'would_create', true, 'stage', v_first);
  end if;

  -- Serialise two people opening the same lead at once; the unique index on
  -- lead_id is the backstop.
  perform pg_advisory_xact_lock(hashtext('mc_lt_track_start:' || p_lead_id::text));
  select id into v_id from public.mc_lt_track where lead_id = p_lead_id;
  if v_id is null then
    insert into public.mc_lt_track (lead_id, stage, stage_entered_at, created_by)
    values (p_lead_id, v_first, now(), v_actor)
    returning id into v_id;

    insert into public.mc_lt_track_event (track_id, event_type, notes, actor_user_id, metadata)
    values (v_id, 'stage_change', 'Track started', v_actor,
            jsonb_build_object('from_stage', null, 'to_stage', v_first));
  end if;

  return jsonb_build_object('ok', true, 'created', true, 'dry_run', false)
         || public.mc_lt_track_json(v_id);
end;
$$;

revoke all on function public.mc_lt_track_start(uuid, boolean) from public, anon;
grant execute on function public.mc_lt_track_start(uuid, boolean) to authenticated;


-- 9b. read the track and its events.
create or replace function public.mc_lt_track_get(p_lead_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
  perform public.mc_lt_assert_access(p_lead_id);
  select id into v_id from public.mc_lt_track where lead_id = p_lead_id;
  if v_id is null then
    return jsonb_build_object('ok', true, 'exists', false, 'track', null, 'events', '[]'::jsonb);
  end if;
  return jsonb_build_object('ok', true, 'exists', true) || public.mc_lt_track_json(v_id);
end;
$$;

revoke all on function public.mc_lt_track_get(uuid) from public, anon;
grant execute on function public.mc_lt_track_get(uuid) to authenticated;


-- 9c. advance one stage. FORWARD ONLY, and by exactly one position.
--
-- Each advance stamps the deliverable of the stage being LEFT:
--   leaving verify_eligibility -> eligibility_checked_at/_by
--   leaving referral_packet    -> referral_sent_at/_by
-- Reaching 'approved' is the LAST step and requires the payer's approval to be
-- on file already (mc_lt_record_decision('wrap_approved')), so the stage named
-- Approved never means "waiting to hear back".
create or replace function public.mc_lt_track_advance(p_lead_id uuid, p_to_stage text, p_dry_run boolean default false)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor  uuid := public.effective_actor_uuid();
  v_stages text[] := public.mc_lt_stages();
  v_t      public.mc_lt_track;
  v_from   int;
  v_to     int;
begin
  perform public.mc_lt_assert_access(p_lead_id);

  select * into v_t from public.mc_lt_track where lead_id = p_lead_id for update;
  if not found then
    raise exception 'This lead has no MasterCare Long-Term track yet. Start it first.' using errcode = '22023';
  end if;

  v_to := array_position(v_stages, p_to_stage);
  if v_to is null then
    raise exception 'Unknown stage "%".', coalesce(p_to_stage, '(null)') using errcode = '22023';
  end if;
  v_from := array_position(v_stages, v_t.stage);

  if v_to <= v_from then
    raise exception 'The track only moves forward. It is at "%" and cannot go to "%".',
      public.mc_lt_stage_label(v_t.stage), public.mc_lt_stage_label(p_to_stage) using errcode = '22023';
  end if;
  if v_to <> v_from + 1 then
    raise exception 'One stage at a time. From "%" the next stage is "%".',
      public.mc_lt_stage_label(v_t.stage), public.mc_lt_stage_label(v_stages[v_from + 1]) using errcode = '22023';
  end if;

  if p_to_stage = 'approved' and v_t.wrap_approved_at is null then
    raise exception 'Record the Wrap packet approval before moving the track to Approved.' using errcode = '22023';
  end if;

  if coalesce(p_dry_run, false) then
    return jsonb_build_object('ok', true, 'dry_run', true, 'from_stage', v_t.stage, 'to_stage', p_to_stage);
  end if;

  update public.mc_lt_track
     set stage            = p_to_stage,
         stage_entered_at = now(),
         eligibility_checked_at = case when v_t.stage = 'verify_eligibility' and eligibility_checked_at is null
                                       then now() else eligibility_checked_at end,
         eligibility_checked_by = case when v_t.stage = 'verify_eligibility' and eligibility_checked_by is null
                                       then v_actor else eligibility_checked_by end,
         referral_sent_at       = case when v_t.stage = 'referral_packet' and referral_sent_at is null
                                       then now() else referral_sent_at end,
         referral_sent_by       = case when v_t.stage = 'referral_packet' and referral_sent_by is null
                                       then v_actor else referral_sent_by end
   where id = v_t.id;

  insert into public.mc_lt_track_event (track_id, event_type, notes, actor_user_id, metadata)
  values (v_t.id, 'stage_change',
          public.mc_lt_stage_label(v_t.stage) || ' → ' || public.mc_lt_stage_label(p_to_stage),
          v_actor, jsonb_build_object('from_stage', v_t.stage, 'to_stage', p_to_stage));

  return jsonb_build_object('ok', true, 'dry_run', false, 'from_stage', v_t.stage, 'to_stage', p_to_stage)
         || public.mc_lt_track_json(v_t.id);
end;
$$;

revoke all on function public.mc_lt_track_advance(uuid, text, boolean) from public, anon;
grant execute on function public.mc_lt_track_advance(uuid, text, boolean) to authenticated;


-- 9d. record the MasterCare Care Navigator. Captured at the wrap_packet stage
-- (owner decision): the Navigator's name is what the Wrap submission is chased
-- for, so it is not asked for earlier. A name is required; phone and email are
-- optional. navigator_known_at is stamped once and never moved.
create or replace function public.mc_lt_record_navigator(
  p_lead_id uuid,
  p_name    text,
  p_phone   text default null,
  p_email   text default null,
  p_dry_run boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := public.effective_actor_uuid();
  v_t     public.mc_lt_track;
  v_name  text := nullif(btrim(p_name), '');
  v_phone text := nullif(btrim(p_phone), '');
  v_email text := nullif(btrim(p_email), '');
  v_first boolean;
begin
  perform public.mc_lt_assert_access(p_lead_id);

  select * into v_t from public.mc_lt_track where lead_id = p_lead_id for update;
  if not found then
    raise exception 'This lead has no MasterCare Long-Term track yet. Start it first.' using errcode = '22023';
  end if;

  if v_name is null then
    raise exception 'The Navigator''s name is required.' using errcode = '22023';
  end if;
  if v_email is not null and v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'That does not look like an email address.' using errcode = '22023';
  end if;
  if v_t.stage not in ('wrap_packet', 'approved') then
    raise exception 'The Navigator is recorded at the Submit Wrap Packet stage. This track is at "%".',
      public.mc_lt_stage_label(v_t.stage) using errcode = '22023';
  end if;

  v_first := v_t.navigator_known_at is null;

  if coalesce(p_dry_run, false) then
    return jsonb_build_object('ok', true, 'dry_run', true, 'first_time', v_first, 'navigator_name', v_name);
  end if;

  update public.mc_lt_track
     set navigator_name     = v_name,
         navigator_phone    = v_phone,
         navigator_email    = v_email,
         navigator_known_at = coalesce(navigator_known_at, now())
   where id = v_t.id;

  insert into public.mc_lt_track_event (track_id, event_type, notes, actor_user_id, metadata)
  values (v_t.id, 'navigator_captured', v_name, v_actor,
          jsonb_build_object('first_time', v_first, 'has_phone', v_phone is not null, 'has_email', v_email is not null));

  return jsonb_build_object('ok', true, 'dry_run', false, 'first_time', v_first)
         || public.mc_lt_track_json(v_t.id);
end;
$$;

revoke all on function public.mc_lt_record_navigator(uuid, text, text, text, boolean) from public, anon;
grant execute on function public.mc_lt_record_navigator(uuid, text, text, text, boolean) to authenticated;


-- 9e. log one follow-up attempt. This is the row PR 4's cadence and the
-- "every attempt tracked" report are counted from, so it always carries a note.
create or replace function public.mc_lt_log_attempt(p_lead_id uuid, p_notes text, p_dry_run boolean default false)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := public.effective_actor_uuid();
  v_t     public.mc_lt_track;
  v_notes text := nullif(btrim(p_notes), '');
  v_id    uuid;
begin
  perform public.mc_lt_assert_access(p_lead_id);

  select * into v_t from public.mc_lt_track where lead_id = p_lead_id;
  if not found then
    raise exception 'This lead has no MasterCare Long-Term track yet. Start it first.' using errcode = '22023';
  end if;
  if v_notes is null then
    raise exception 'Say what the attempt was (who you contacted and what happened).' using errcode = '22023';
  end if;

  if coalesce(p_dry_run, false) then
    return jsonb_build_object('ok', true, 'dry_run', true, 'would_log', v_notes);
  end if;

  insert into public.mc_lt_track_event (track_id, event_type, notes, actor_user_id, metadata)
  values (v_t.id, 'followup_attempt', v_notes, v_actor,
          jsonb_build_object('stage', v_t.stage, 'attempt_on', public.mc_lt_today()))
  returning id into v_id;

  return jsonb_build_object('ok', true, 'dry_run', false, 'event_id', v_id)
         || public.mc_lt_track_json(v_t.id);
end;
$$;

revoke all on function public.mc_lt_log_attempt(uuid, text, boolean) from public, anon;
grant execute on function public.mc_lt_log_attempt(uuid, text, boolean) to authenticated;


-- 9f. record a decision. EITHER Resident Services OR placement may record any of
-- these (owner decision) — can_use_mc_lt_track() is the only role check, and who
-- and when are always stored.
--
--   referral_accepted  MasterCare accepted the referral packet. Needs the packet
--                      to have been sent (referral_sent_at).
--   wrap_submitted     the Wrap packet went out. Only at the wrap_packet stage.
--   wrap_approved      MasterCare approved the Wrap packet. ONLY after
--                      wrap_submitted_at is set.
--
-- NOTE ON 'wrap_submitted': the build request named only referral_accepted and
-- wrap_approved. Without a writer for wrap_submitted_at, the rule "wrap_approved
-- only after wrap_submitted_at is set" makes wrap_approved unreachable, so the
-- third kind was added to close that gap. Flagged in the PR for Troy to confirm.
-- Each kind is recorded once; a second call is refused rather than overwriting
-- who/when.
create or replace function public.mc_lt_record_decision(p_lead_id uuid, p_kind text, p_dry_run boolean default false)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := public.effective_actor_uuid();
  v_t     public.mc_lt_track;
begin
  perform public.mc_lt_assert_access(p_lead_id);

  if p_kind is null or p_kind not in ('referral_accepted', 'wrap_submitted', 'wrap_approved') then
    raise exception 'Kind must be referral_accepted, wrap_submitted or wrap_approved.' using errcode = '22023';
  end if;

  select * into v_t from public.mc_lt_track where lead_id = p_lead_id for update;
  if not found then
    raise exception 'This lead has no MasterCare Long-Term track yet. Start it first.' using errcode = '22023';
  end if;

  if p_kind = 'referral_accepted' then
    if v_t.referral_accepted_at is not null then
      raise exception 'The referral was already recorded as accepted.' using errcode = '23505';
    end if;
    if v_t.referral_sent_at is null then
      raise exception 'Record the referral packet as sent before recording that it was accepted.' using errcode = '22023';
    end if;
  elsif p_kind = 'wrap_submitted' then
    if v_t.wrap_submitted_at is not null then
      raise exception 'The Wrap packet was already recorded as submitted.' using errcode = '23505';
    end if;
    if v_t.stage <> 'wrap_packet' then
      raise exception 'The Wrap packet is submitted at the Submit Wrap Packet stage. This track is at "%".',
        public.mc_lt_stage_label(v_t.stage) using errcode = '22023';
    end if;
  else
    if v_t.wrap_approved_at is not null then
      raise exception 'The Wrap packet was already recorded as approved.' using errcode = '23505';
    end if;
    if v_t.wrap_submitted_at is null then
      raise exception 'Record the Wrap packet as submitted before recording the approval.' using errcode = '22023';
    end if;
  end if;

  if coalesce(p_dry_run, false) then
    return jsonb_build_object('ok', true, 'dry_run', true, 'kind', p_kind);
  end if;

  update public.mc_lt_track
     set referral_accepted_at = case when p_kind = 'referral_accepted' then now()    else referral_accepted_at end,
         referral_accepted_by = case when p_kind = 'referral_accepted' then v_actor  else referral_accepted_by end,
         wrap_submitted_at    = case when p_kind = 'wrap_submitted'    then now()    else wrap_submitted_at end,
         wrap_submitted_by    = case when p_kind = 'wrap_submitted'    then v_actor  else wrap_submitted_by end,
         wrap_approved_at     = case when p_kind = 'wrap_approved'     then now()    else wrap_approved_at end,
         wrap_approved_by     = case when p_kind = 'wrap_approved'     then v_actor  else wrap_approved_by end
   where id = v_t.id;

  insert into public.mc_lt_track_event (track_id, event_type, notes, actor_user_id, metadata)
  values (v_t.id, p_kind, null, v_actor,
          jsonb_build_object('stage', v_t.stage, 'recorded_on', public.mc_lt_today()));

  return jsonb_build_object('ok', true, 'dry_run', false, 'kind', p_kind) || public.mc_lt_track_json(v_t.id);
end;
$$;

revoke all on function public.mc_lt_record_decision(uuid, text, boolean) from public, anon;
grant execute on function public.mc_lt_record_decision(uuid, text, boolean) to authenticated;


notify pgrst, 'reload schema';
