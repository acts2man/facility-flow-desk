-- Placement Payouts, Phase A: data + screens. NO payment records.
--
-- WHAT THIS ADDS (owner decisions, Troy, 2026-11-17)
--   * A payout record per PLACEMENT (one per lead) once the lead is 'placed' and
--     the resident's move-in date is known and >= 2026-11-01 (October was paid).
--   * Mike Her + Jose Aranda: for EVERY qualifying placement a pair of lines,
--     50/50. No outside company paid = $500 total ($250 each); outside company
--     paid = $300 total ($150 each). Source blank / unrecognized / contradicting
--     using_agent = 'needs_review' with NO amount (never guessed).
--   * The rule inputs are SNAPSHOTTED on the record. Later lead edits change
--     nothing; a 'needs_review' record is re-read from the lead card only by
--     placement_payout_recheck() (logged).
--   * Held until move-in + 8 days (Pacific), then Ready. DERIVED live (the page
--     compares move_in_date + 8 with today); no status is stored for it.
--   * Leaving before the ready date (discharged / deceased, leave date =
--     discharge_date, or today when it is missing) flags the record
--     'cancel_review'. Nothing is final until a payout-gate user confirms or
--     restores it (who / when / note stored; audit_log has every change).
--   * Outside-company queue: one row per placement with an outside company;
--     needs_terms > requested > invoice_received > ready_to_pay > paid. Paid is
--     set by hand ("paid outside the CRM, no payment record"). Saved terms per
--     company prefill new rows.
--   * Placement fee queue (the home pays Sacramento Senior Placement LLC,
--     LLC-0014): facility_type 'main' = 50% of the resident's combined monthly
--     rate, STAMPED ONCE when the counted profiles are all setup-complete and
--     unambiguous (with the profile breakdown); an owed fee can be re-priced by
--     hand (placement_fee_reprice). bed_lease / room_and_board = needs_terms, no
--     amount, no direction assumed.
--   * A discharged / deceased resident with NO discharge date is ALWAYS flagged
--     (left_date_missing), whatever today is.
--   * A specific fixed amount on the lead prefills the outside-company row; saved
--     company terms prefill only for "as per agreement" / no amount.
--
-- WHAT THIS DOES NOT DO
--   * Writes NO payment table: no contractor_payment, check_register, vendor,
--     bank table, or intercompany_transfer. Mike and Jose have no staff / vendor
--     rows and none are created. Phase B records real payments.
--   * No historical rows are inserted. Triggers act on FUTURE events, and the
--     page-open sync only creates records for residents created on/after
--     placement_payout_go_live(). Older placements need the approved, explicit
--     placement_payout_backfill(lead_ids, false); its default is a dry run.
--   * No cron job and no scheduled function.
--
-- ACCESS: every table is RLS-on with no policy and no grant to
-- public / anon / authenticated / service_role. Every client entry point is a
-- SECURITY DEFINER function that refuses anyone failing can_run_payout()
-- (app_manager / executive_director / office_manager; 42501). Internal
-- functions have no EXECUTE grant at all.
-- Dates are Pacific (CLAUDE.md rule 10).

-- ---------------------------------------------------------------------------
-- 1. Constants (functions, so a test and the page share ONE definition)
-- ---------------------------------------------------------------------------
create or replace function public.placement_payout_cutoff() returns date
language sql immutable set search_path = public as $$ select date '2026-11-01' $$;

create or replace function public.placement_payout_hold_days() returns integer
language sql immutable set search_path = public as $$ select 8 $$;

-- Residents created before this moment are NOT picked up by triggers or the
-- page-open sync (that would be a backfill the owner has not approved).
-- Pacific midnight at the start of 2026-11-17, before this build existed.
create or replace function public.placement_payout_go_live() returns timestamptz
language sql immutable set search_path = public as $$ select timestamptz '2026-11-17 00:00:00-08' $$;

create or replace function public.placement_payout_today() returns date
language sql stable set search_path = public as $$
  select (now() at time zone 'America/Los_Angeles')::date
$$;

-- The amount rule. Mirrors NO_FEE_SOURCES / OUTSIDE_COMPANY_SOURCES in
-- src/lib/leadCardFields.js (src/lib/__tests__/placementPayouts.test.js fails on drift).
--   no-fee source          MasterCare, Self (Self-generated), walk_in (Call / Walk-in)
--   outside-company source Pearl's Placements, All About Seniors,
--                          My Heart for Seniors (Judith), APFM, Caring.com,
--                          Care First, other
-- Anything else (blank, referral / agency / website / ..., or a no-fee source
-- with using_agent true) is needs_review.
create or replace function public.placement_payout_rule(p_source text, p_using_agent boolean)
returns text language sql immutable set search_path = public as $$
  select case
    when p_source is null or btrim(p_source) = '' then 'needs_review'
    when p_source = any (array['MasterCare', 'Self', 'walk_in'])
      then case when coalesce(p_using_agent, false) then 'needs_review' else 'no_outside_fee' end
    when p_source = any (array['Pearl''s Placements', 'All About Seniors', 'My Heart for Seniors (Judith)',
                               'APFM', 'Caring.com', 'Care First', 'other'])
      then 'outside_fee'
    else 'needs_review'
  end
$$;

create or replace function public.placement_payout_rule_total(p_rule text)
returns numeric language sql immutable set search_path = public as $$
  select case p_rule when 'no_outside_fee' then 500::numeric when 'outside_fee' then 300::numeric else null end
$$;

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------
create table if not exists public.placement_payout (
  id                          uuid primary key default gen_random_uuid(),
  lead_id                     uuid not null,
  resident_id                 uuid not null,
  move_in_date                date,
  status                      text not null default 'active',
  -- Snapshot of the rule inputs (taken at creation, or at a logged recheck).
  source_snapshot             text,
  source_other_snapshot       text,
  using_agent_snapshot        boolean,
  agent_payment_type_snapshot text,
  agent_payment_amount_snapshot numeric(12,2),
  assigned_agent_snapshot     text,
  outside_company_name        text,
  amount_rule                 text not null,
  total_amount                numeric(10,2),
  split_pct_each              smallint not null default 50,
  -- Flag (left early / move-in changed).
  flag_reason                 text,
  flag_key                    text,
  flag_leave_date             date,
  leave_date_missing          boolean not null default false,
  flagged_at                  timestamptz,
  restored_flag_key           text,
  -- Confirm / restore log (audit_log has the full history).
  decided_by                  uuid,
  decided_at                  timestamptz,
  decision_note               text,
  -- Recheck-from-lead-card log.
  rechecked_at                timestamptz,
  rechecked_by                uuid,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),
  constraint placement_payout_lead_uniq unique (lead_id),
  constraint placement_payout_status_check check (status in ('active', 'needs_review', 'cancel_review', 'cancelled')),
  constraint placement_payout_rule_check check (amount_rule in ('no_outside_fee', 'outside_fee', 'needs_review')),
  constraint placement_payout_flag_reason_check check (
    flag_reason is null or flag_reason in ('left_before_day_8', 'left_date_missing', 'move_in_before_cutoff', 'move_in_removed')),
  -- needs_review <=> no amount; an amount is only ever 500 or 300.
  constraint placement_payout_amount_matches_rule_check check (
    (amount_rule = 'needs_review' and total_amount is null)
    or (amount_rule = 'no_outside_fee' and total_amount = 500)
    or (amount_rule = 'outside_fee' and total_amount = 300)),
  constraint placement_payout_company_matches_rule_check check (
    (amount_rule = 'outside_fee') = (outside_company_name is not null))
);

create table if not exists public.placement_payout_line (
  id           uuid primary key default gen_random_uuid(),
  payout_id    uuid not null references public.placement_payout(id) on delete cascade,
  resident_id  uuid not null,
  payee        text not null,
  amount       numeric(10,2) not null,
  created_at   timestamptz not null default now(),
  constraint placement_payout_line_payee_check check (payee in ('Mike Her', 'Jose Aranda')),
  constraint placement_payout_line_amount_check check (amount > 0),
  constraint placement_payout_line_once_uniq unique (payout_id, payee)
);

create table if not exists public.placement_company_terms (
  id             uuid primary key default gen_random_uuid(),
  company_key    text not null,
  company_name   text not null,
  amount_basis   text,
  default_amount numeric(10,2),
  terms_note     text,
  due_note       text,
  contact        text,
  updated_by     uuid,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint placement_company_terms_key_uniq unique (company_key),
  constraint placement_company_terms_basis_check check (amount_basis is null or amount_basis in ('fixed', 'per_agreement')),
  constraint placement_company_terms_amount_check check (default_amount is null or default_amount >= 0)
);

create table if not exists public.placement_company_item (
  id                 uuid primary key default gen_random_uuid(),
  payout_id          uuid not null references public.placement_payout(id) on delete cascade,
  resident_id        uuid not null,
  company_name       text not null,
  state              text not null default 'needs_terms',
  amount             numeric(10,2),
  lead_fee_type      text,
  lead_fee_amount    numeric(12,2),
  state_changed_at   timestamptz not null default now(),
  requested_at       timestamptz,
  invoice_received_at timestamptz,
  paid_on            date,
  paid_by            uuid,
  note               text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint placement_company_item_payout_uniq unique (payout_id),
  constraint placement_company_item_state_check check (
    state in ('needs_terms', 'requested', 'invoice_received', 'ready_to_pay', 'paid')),
  constraint placement_company_item_amount_check check (amount is null or amount >= 0),
  constraint placement_company_item_amount_needed_check check (
    state not in ('ready_to_pay', 'paid') or amount is not null)
);

create table if not exists public.placement_fee_item (
  id               uuid primary key default gen_random_uuid(),
  payout_id        uuid not null references public.placement_payout(id) on delete cascade,
  resident_id      uuid not null,
  facility_id      uuid,
  facility_name    text,
  home_number      text,
  facility_type    text,
  -- Direction is recorded ONLY for in-house homes ('main').
  payer_llc_id     text,
  payee_llc_id     text,
  state            text not null,
  rate_total       numeric(12,2),
  fee_amount       numeric(12,2),
  breakdown        jsonb,
  stamped_at       timestamptz,
  stamped_by       uuid,
  -- Why a fee is waiting / needs review (NULL for owed, paid, needs_terms).
  state_reason     text,
  repriced_at      timestamptz,
  repriced_by      uuid,
  state_changed_at timestamptz not null default now(),
  paid_on          date,
  paid_by          uuid,
  note             text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint placement_fee_item_payout_uniq unique (payout_id),
  constraint placement_fee_item_state_check check (
    state in ('waiting_for_rate', 'owed', 'paid', 'needs_terms', 'needs_review')),
  constraint placement_fee_item_reason_check check (
    state_reason is null or state_reason in ('no_active_profile', 'profile_setup_incomplete', 'non_monthly', 'zero_total', 'duplicate_payer_type')),
  -- An amount exists only once stamped, and only for in-house homes.
  constraint placement_fee_item_amount_check check (
    (state in ('owed', 'paid') and fee_amount is not null and stamped_at is not null and facility_type = 'main')
    or (state not in ('owed', 'paid') and fee_amount is null))
);

-- ---------------------------------------------------------------------------
-- 3. Lock the tables: RLS on, no policy, no grants to any client role.
--    (Supabase default privileges grant new public tables to anon /
--    authenticated / service_role; take them all back.)
-- ---------------------------------------------------------------------------
alter table public.placement_payout       enable row level security;
alter table public.placement_payout_line  enable row level security;
alter table public.placement_company_terms enable row level security;
alter table public.placement_company_item enable row level security;
alter table public.placement_fee_item     enable row level security;

revoke all on table public.placement_payout        from public, anon, authenticated, service_role;
revoke all on table public.placement_payout_line   from public, anon, authenticated, service_role;
revoke all on table public.placement_company_terms from public, anon, authenticated, service_role;
revoke all on table public.placement_company_item  from public, anon, authenticated, service_role;
revoke all on table public.placement_fee_item      from public, anon, authenticated, service_role;

-- Audit every change (record_audit_event is fail-safe and maps the actor).
create or replace trigger trg_audit_placement_payout after insert or update or delete on public.placement_payout
  for each row execute function public.record_audit_event();
create or replace trigger trg_audit_placement_payout_line after insert or update or delete on public.placement_payout_line
  for each row execute function public.record_audit_event();
create or replace trigger trg_audit_placement_company_terms after insert or update or delete on public.placement_company_terms
  for each row execute function public.record_audit_event();
create or replace trigger trg_audit_placement_company_item after insert or update or delete on public.placement_company_item
  for each row execute function public.record_audit_event();
create or replace trigger trg_audit_placement_fee_item after insert or update or delete on public.placement_fee_item
  for each row execute function public.record_audit_event();

-- ---------------------------------------------------------------------------
-- 4. Internal functions (no EXECUTE grant to anyone but the owner)
-- ---------------------------------------------------------------------------

-- The pair of lines for a payout whose amount is known.
create or replace function public.placement_payout_make_lines(p_payout_id uuid)
returns void language plpgsql security definer set search_path = public as $fn$
declare p public.placement_payout%rowtype;
begin
  select * into p from public.placement_payout where id = p_payout_id;
  if not found or p.total_amount is null then return; end if;
  insert into public.placement_payout_line (payout_id, resident_id, payee, amount)
  values (p.id, p.resident_id, 'Mike Her',   round(p.total_amount / 2, 2)),
         (p.id, p.resident_id, 'Jose Aranda', round(p.total_amount / 2, 2))
  on conflict (payout_id, payee) do nothing;
end $fn$;

-- The outside-company row for a payout (needs_terms; amount prefilled from the
-- company's saved terms, else from a specific amount on the lead).
create or replace function public.placement_company_item_make(p_payout_id uuid)
returns void language plpgsql security definer set search_path = public as $fn$
declare
  p public.placement_payout%rowtype;
  t public.placement_company_terms%rowtype;
  v_amount numeric(10,2);
  v_terms_found boolean;
begin
  select * into p from public.placement_payout where id = p_payout_id;
  if not found or p.outside_company_name is null then return; end if;
  select * into t from public.placement_company_terms where company_key = lower(btrim(p.outside_company_name));
  v_terms_found := found;
  -- Prefill precedence: a specific fixed amount ON THE LEAD wins. Saved company
  -- terms prefill only when the lead says "as per agreement" or has no amount.
  -- When both exist and differ nothing is overwritten; the page shows both.
  if p.agent_payment_type_snapshot = 'other' and p.agent_payment_amount_snapshot is not null then
    v_amount := p.agent_payment_amount_snapshot;
  elsif v_terms_found and t.amount_basis = 'fixed' and t.default_amount is not null then
    v_amount := t.default_amount;
  end if;
  insert into public.placement_company_item (payout_id, resident_id, company_name, state, amount, lead_fee_type, lead_fee_amount)
  values (p.id, p.resident_id, p.outside_company_name, 'needs_terms', v_amount,
          p.agent_payment_type_snapshot, p.agent_payment_amount_snapshot)
  on conflict (payout_id) do nothing;
end $fn$;

-- The counted billing profiles for a resident's placement fee. ONE definition,
-- used by the first stamp (placement_fee_ensure) and by placement_fee_reprice:
--   status 'active', billing_active true, not soft-deleted, end_date null or on/after move-in.
--   incomplete = a counted profile whose billing_setup_complete is not true
--   dup        = two counted profiles share the same (non-null) payer_type
--   bad        = a counted profile is not a monthly rate (or has no rate)
create or replace function public.placement_fee_profile_scan(p_resident_id uuid, p_move_in date)
returns jsonb language sql stable security definer set search_path = public as $fn$
  with c as (
    select bp.* from public.billing_profile bp
     where bp.resident_id = p_resident_id
       and bp.status = 'active'
       and bp.billing_active is true
       and not coalesce(bp.is_soft_deleted, false)
       and (bp.end_date is null or bp.end_date >= p_move_in)
  )
  select jsonb_build_object(
    'count',      (select count(*) from c),
    'total',      (select coalesce(sum(rate_amount), 0) from c),
    'bad',        (select coalesce(bool_or(rate_type is distinct from 'monthly' or rate_amount is null), false) from c),
    'incomplete', (select coalesce(bool_or(billing_setup_complete is not true), false) from c),
    'dup',        exists (select 1 from c where payer_type is not null group by payer_type having count(*) > 1),
    'breakdown',  (select coalesce(jsonb_agg(jsonb_build_object(
                      'profile_id', id, 'payer_name', payer_name, 'payer_type', payer_type,
                      'rate_type', rate_type, 'rate_amount', rate_amount,
                      'start_date', start_date, 'end_date', end_date, 'is_primary', is_primary,
                      'setup_complete', billing_setup_complete)
                      order by is_primary desc nulls last, start_date, id), '[]'::jsonb) from c)
  )
$fn$;

-- The placement-fee row: created once the resident's home is known
-- (Assignment -> Bed -> Room -> Facility), stamped ONCE when the counted profiles
-- are all set up and unambiguous. Later rate changes never change a stamped fee
-- (only an explicit placement_fee_reprice() does).
--   no counted profile                    -> waiting_for_rate / no_active_profile
--   a counted profile not setup-complete  -> waiting_for_rate / profile_setup_incomplete
--   non-monthly or no rate                -> needs_review / non_monthly
--   combined rate <= 0                    -> needs_review / zero_total
--   two share a payer_type                -> needs_review / duplicate_payer_type
create or replace function public.placement_fee_ensure(p_payout_id uuid)
returns void language plpgsql security definer set search_path = public as $fn$
declare
  p  public.placement_payout%rowtype;
  fi public.placement_fee_item%rowtype;
  f  record;
  v_state text;
  v_scan jsonb; v_count int; v_total numeric; v_new_state text; v_reason text; v_breakdown jsonb;
  v_actor uuid := public.effective_actor_uuid();
begin
  select * into p from public.placement_payout where id = p_payout_id;
  if not found or p.status = 'cancelled' then return; end if;

  select * into fi from public.placement_fee_item where payout_id = p.id for update;
  if not found then
    select f2.id, f2.name, f2.home_number, f2.facility_type, f2.llc_id into f
      from public.assignment a
      join public.bed b on b.id = a.bed_id
      join public.room rm on rm.id = b.room_id
      join public.facility f2 on f2.id = rm.facility_id
     where a.resident_id = p.resident_id
     order by (a.status = 'active') desc, a.start_date desc nulls last
     limit 1;
    if not found then return; end if;   -- no home yet: the page shows "waiting for a home"
    v_state := case when f.facility_type = 'main' then 'waiting_for_rate' else 'needs_terms' end;
    insert into public.placement_fee_item (payout_id, resident_id, facility_id, facility_name, home_number,
                                           facility_type, payer_llc_id, payee_llc_id, state, state_reason)
    values (p.id, p.resident_id, f.id, f.name, f.home_number, f.facility_type,
            case when f.facility_type = 'main' then f.llc_id end,
            case when f.facility_type = 'main' then 'LLC-0014' end,
            v_state, case when f.facility_type = 'main' then 'no_active_profile' end)
    returning * into fi;
  end if;

  if fi.facility_type is distinct from 'main' or fi.stamped_at is not null or p.move_in_date is null then
    return;
  end if;

  v_scan  := public.placement_fee_profile_scan(p.resident_id, p.move_in_date);
  v_count := (v_scan ->> 'count')::int;
  v_total := (v_scan ->> 'total')::numeric;
  v_breakdown := case when v_count = 0 then null else v_scan -> 'breakdown' end;

  if v_count = 0 then
    v_new_state := 'waiting_for_rate'; v_reason := 'no_active_profile';
  elsif (v_scan ->> 'incomplete')::boolean then
    v_new_state := 'waiting_for_rate'; v_reason := 'profile_setup_incomplete';
  elsif (v_scan ->> 'bad')::boolean then
    v_new_state := 'needs_review'; v_reason := 'non_monthly';
  elsif v_total <= 0 then
    v_new_state := 'needs_review'; v_reason := 'zero_total';
  elsif (v_scan ->> 'dup')::boolean then
    v_new_state := 'needs_review'; v_reason := 'duplicate_payer_type';
  end if;

  if v_new_state is not null then
    -- Only write when something changed (every page open re-checks).
    if (fi.state, fi.state_reason, fi.breakdown) is distinct from (v_new_state, v_reason, v_breakdown) then
      update public.placement_fee_item
         set state = v_new_state, state_reason = v_reason, breakdown = v_breakdown,
             state_changed_at = case when state is distinct from v_new_state then now() else state_changed_at end,
             updated_at = now()
       where id = fi.id;
    end if;
  else
    update public.placement_fee_item
       set state = 'owed', state_reason = null, rate_total = round(v_total, 2), fee_amount = round(v_total * 0.5, 2),
           breakdown = v_scan -> 'breakdown', stamped_at = now(), stamped_by = v_actor,
           state_changed_at = now(), updated_at = now()
     where id = fi.id;
  end if;
end $fn$;

create or replace function public.placement_payout_evaluate(p_payout_id uuid, p_today date default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  v_today date := coalesce(p_today, public.placement_payout_today());
  p public.placement_payout%rowtype;
  r public.resident%rowtype;
  v_ready date; v_reason text; v_key text; v_leave date; v_missing boolean := false;
begin
  select * into p from public.placement_payout where id = p_payout_id for update;
  if not found then return jsonb_build_object('action', 'none', 'why', 'no payout'); end if;
  if p.status = 'cancelled' then return jsonb_build_object('action', 'none', 'why', 'cancelled'); end if;
  select * into r from public.resident where id = p.resident_id;
  if not found then return jsonb_build_object('action', 'none', 'why', 'no resident'); end if;

  if r.move_in_date is distinct from p.move_in_date then
    update public.placement_payout set move_in_date = r.move_in_date, updated_at = now() where id = p.id;
    p.move_in_date := r.move_in_date;
  end if;

  if p.status in ('active', 'needs_review') then
    if r.move_in_date is null then
      v_reason := 'move_in_removed'; v_key := 'move_in_removed';
    elsif r.move_in_date < public.placement_payout_cutoff() then
      v_reason := 'move_in_before_cutoff'; v_key := 'move_in_before_cutoff:' || r.move_in_date;
    elsif r.status in ('discharged', 'deceased') then
      if r.discharge_date is null then
        -- Left, but nobody typed the date: ALWAYS flagged, whatever today is. A
        -- resident who left early with no date must never sit in Ready.
        v_reason := 'left_date_missing';
        v_key := 'left_date_missing:' || r.move_in_date;
        v_missing := true;
      else
        v_ready := r.move_in_date + public.placement_payout_hold_days();
        v_leave := r.discharge_date;
        if v_leave < v_ready then
          v_reason := 'left_before_day_8';
          v_key := 'left:' || r.discharge_date || ':' || r.move_in_date;
        end if;
      end if;
    end if;

    if v_reason is not null and v_key is distinct from p.restored_flag_key then
      update public.placement_payout
         set status = 'cancel_review', flag_reason = v_reason, flag_key = v_key,
             flag_leave_date = v_leave, leave_date_missing = v_missing, flagged_at = now(), updated_at = now()
       where id = p.id;
      p.status := 'cancel_review';
    end if;
  end if;

  perform public.placement_fee_ensure(p.id);
  return jsonb_build_object('action', 'evaluated', 'status', p.status);
end $fn$;

-- The one entry point for "this resident may need a payout record".
--   p_force   = ignore the go-live watermark (used ONLY by the approved backfill)
--   p_dry_run = report what would be created, write nothing
create or replace function public.placement_payout_ensure(
  p_resident_id uuid, p_force boolean default false, p_dry_run boolean default false, p_today date default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  v_today date := coalesce(p_today, public.placement_payout_today());
  r public.resident%rowtype;
  l public.lead%rowtype;
  p public.placement_payout%rowtype;
  v_rule text; v_total numeric; v_company text; v_id uuid; v_status text;
begin
  select * into r from public.resident where id = p_resident_id;
  if not found or coalesce(r.is_soft_deleted, false) then
    return jsonb_build_object('action', 'none', 'why', 'no resident');
  end if;

  select x.* into l from public.lead x
   where x.id = r.source_lead_id or x.converted_resident_id = r.id
   order by (x.id = r.source_lead_id) desc, x.created_at
   limit 1;
  if not found then return jsonb_build_object('action', 'none', 'why', 'no lead'); end if;

  select * into p from public.placement_payout where lead_id = l.id;
  if found then
    if p_dry_run then return jsonb_build_object('action', 'exists', 'payout_id', p.id); end if;
    return public.placement_payout_evaluate(p.id, v_today);
  end if;

  if l.status is distinct from 'placed' then return jsonb_build_object('action', 'none', 'why', 'lead not placed'); end if;
  if r.move_in_date is null then return jsonb_build_object('action', 'none', 'why', 'no move-in date'); end if;
  if r.move_in_date < public.placement_payout_cutoff() then
    return jsonb_build_object('action', 'none', 'why', 'move-in before ' || public.placement_payout_cutoff());
  end if;
  if not p_force and r.created_at < public.placement_payout_go_live() then
    return jsonb_build_object('action', 'none', 'why', 'resident created before go-live; needs the approved backfill');
  end if;

  v_rule  := public.placement_payout_rule(l.source, l.using_agent);
  v_total := public.placement_payout_rule_total(v_rule);
  v_company := case when v_rule = 'outside_fee' then
      case when l.source = 'other' then coalesce(nullif(btrim(l.source_other), ''), 'Other') else l.source end end;
  v_status := case when v_rule = 'needs_review' then 'needs_review' else 'active' end;

  if p_dry_run then
    return jsonb_build_object('action', 'would_create', 'lead_id', l.id, 'resident_id', r.id,
      'resident_name', btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
      'move_in_date', r.move_in_date, 'ready_date', r.move_in_date + public.placement_payout_hold_days(),
      'status', v_status, 'amount_rule', v_rule, 'total_amount', v_total,
      'each', case when v_total is null then null else round(v_total / 2, 2) end,
      'source', l.source, 'source_other', l.source_other, 'using_agent', l.using_agent,
      'outside_company', v_company);
  end if;

  insert into public.placement_payout (
    lead_id, resident_id, move_in_date, status, source_snapshot, source_other_snapshot, using_agent_snapshot,
    agent_payment_type_snapshot, agent_payment_amount_snapshot, assigned_agent_snapshot,
    outside_company_name, amount_rule, total_amount)
  values (l.id, r.id, r.move_in_date, v_status, l.source, l.source_other, l.using_agent,
          l.agent_payment_type, l.agent_payment_amount, l.assigned_agent,
          v_company, v_rule, v_total)
  returning id into v_id;

  perform public.placement_payout_make_lines(v_id);
  perform public.placement_company_item_make(v_id);
  perform public.placement_payout_evaluate(v_id, v_today);   -- left early already? fee row too
  return jsonb_build_object('action', 'created', 'payout_id', v_id, 'status', v_status, 'amount_rule', v_rule);
end $fn$;

-- Triggers: only WARN on any failure, so a resident / lead save always succeeds.
create or replace function public.placement_payout_trg_resident()
returns trigger language plpgsql security definer set search_path = public as $fn$
begin
  begin
    perform public.placement_payout_ensure(new.id);
  exception when others then
    raise warning 'placement_payout: resident % not processed: %', new.id, sqlerrm;
  end;
  return null;
end $fn$;

create or replace function public.placement_payout_trg_lead()
returns trigger language plpgsql security definer set search_path = public as $fn$
declare v_rid uuid;
begin
  begin
    for v_rid in select id from public.resident where id = new.converted_resident_id or source_lead_id = new.id loop
      perform public.placement_payout_ensure(v_rid);
    end loop;
  exception when others then
    raise warning 'placement_payout: lead % not processed: %', new.id, sqlerrm;
  end;
  return null;
end $fn$;

create or replace trigger trg_placement_payout_resident
  after insert or update of move_in_date, status, discharge_date, source_lead_id, is_soft_deleted
  on public.resident for each row execute function public.placement_payout_trg_resident();

create or replace trigger trg_placement_payout_lead
  after update of status, converted_resident_id
  on public.lead for each row execute function public.placement_payout_trg_lead();

-- The page-open sync: create what the triggers missed (residents created on or
-- after go-live only) and re-evaluate every open record.
create or replace function public.placement_payout_sync(p_today date default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  v_today date := coalesce(p_today, public.placement_payout_today());
  rid uuid; pid uuid; v_created int := 0; v_checked int := 0; v_res jsonb;
begin
  for rid in
    select r.id from public.lead l
      join public.resident r on r.id = l.converted_resident_id or r.source_lead_id = l.id
     where l.status = 'placed' and not coalesce(r.is_soft_deleted, false)
       and r.move_in_date >= public.placement_payout_cutoff()
       and r.created_at >= public.placement_payout_go_live()
       and not exists (select 1 from public.placement_payout pp where pp.lead_id = l.id)
  loop
    begin
      v_res := public.placement_payout_ensure(rid, false, false, v_today);
      if v_res ->> 'action' = 'created' then v_created := v_created + 1; end if;
    exception when others then
      raise warning 'placement_payout sync: resident % skipped: %', rid, sqlerrm;
    end;
  end loop;

  for pid in select id from public.placement_payout where status <> 'cancelled' order by created_at loop
    begin
      perform public.placement_payout_evaluate(pid, v_today);
      v_checked := v_checked + 1;
    exception when others then
      raise warning 'placement_payout sync: payout % skipped: %', pid, sqlerrm;
    end;
  end loop;
  return jsonb_build_object('created', v_created, 'checked', v_checked);
end $fn$;

-- ---------------------------------------------------------------------------
-- 5. Overview (the one read path) - runs the sync first, then reads
-- ---------------------------------------------------------------------------
create or replace function public.placement_payout_overview_at(p_today date)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  v_today date := coalesce(p_today, public.placement_payout_today());
  v_hold int := public.placement_payout_hold_days();
  v_sync jsonb;
  v_payouts jsonb; v_company jsonb; v_fee jsonb; v_terms jsonb; v_nolink jsonb;
  v_nolink_all int; v_nolink_recent int;
begin
  v_sync := public.placement_payout_sync(v_today);

  select coalesce(jsonb_agg(q.x order by q.sort_ready, q.resident_name), '[]'::jsonb) into v_payouts from (
    select p.move_in_date as sort_ready,
           btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')) as resident_name,
           jsonb_build_object(
             'id', p.id, 'lead_id', p.lead_id, 'resident_id', p.resident_id,
             'resident_name', btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
             'status', p.status, 'move_in_date', p.move_in_date,
             'ready_date', p.move_in_date + v_hold,
             'phase', case when p.move_in_date is null then null
                           when v_today < p.move_in_date + v_hold then 'held' else 'ready' end,
             'days_until_ready', case when p.move_in_date is null then null else (p.move_in_date + v_hold) - v_today end,
             'amount_rule', p.amount_rule, 'total_amount', p.total_amount,
             'source', p.source_snapshot, 'source_other', p.source_other_snapshot,
             'using_agent', p.using_agent_snapshot, 'outside_company', p.outside_company_name,
             'assigned_agent', p.assigned_agent_snapshot,
             'flag_reason', p.flag_reason, 'flag_leave_date', p.flag_leave_date,
             'leave_date_missing', p.leave_date_missing, 'flagged_at', p.flagged_at,
             'resident_status', r.status, 'resident_discharge_date', r.discharge_date,
             'decided_at', p.decided_at, 'decision_note', p.decision_note,
             'rechecked_at', p.rechecked_at,
             'lines', coalesce((select jsonb_agg(jsonb_build_object('payee', l.payee, 'amount', l.amount) order by l.payee)
                                  from public.placement_payout_line l where l.payout_id = p.id), '[]'::jsonb)
           ) as x
      from public.placement_payout p
      left join public.resident r on r.id = p.resident_id
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', i.id, 'payout_id', i.payout_id, 'resident_id', i.resident_id,
           'resident_name', btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
           'company_name', i.company_name, 'state', i.state, 'amount', i.amount,
           'lead_fee_type', i.lead_fee_type, 'lead_fee_amount', i.lead_fee_amount,
           'state_changed_at', i.state_changed_at,
           'days_in_state', greatest(0, v_today - (i.state_changed_at at time zone 'America/Los_Angeles')::date),
           'paid_on', i.paid_on, 'note', i.note,
           'terms_basis', t.amount_basis,
           'terms_amount', case when t.amount_basis = 'fixed' then t.default_amount end,
           'terms_conflict', (i.lead_fee_type = 'other' and i.lead_fee_amount is not null
                              and t.amount_basis = 'fixed' and t.default_amount is not null
                              and t.default_amount <> i.lead_fee_amount),
           'payout_status', p.status, 'flag_reason', p.flag_reason, 'move_in_date', p.move_in_date)
         order by i.state_changed_at), '[]'::jsonb) into v_company
    from public.placement_company_item i
    join public.placement_payout p on p.id = i.payout_id
    left join public.resident r on r.id = i.resident_id
    left join public.placement_company_terms t on t.company_key = lower(btrim(i.company_name))
   where p.status <> 'cancelled';

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', fi.id, 'payout_id', fi.payout_id, 'resident_id', fi.resident_id,
           'resident_name', btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
           'facility_name', fi.facility_name, 'home_number', fi.home_number, 'facility_type', fi.facility_type,
           'payer_llc_id', fi.payer_llc_id, 'payee_llc_id', fi.payee_llc_id,
           'payer_llc_name', (select name from public.llc where llc_id = fi.payer_llc_id),
           'payee_llc_name', (select name from public.llc where llc_id = fi.payee_llc_id),
           'state', fi.state, 'state_reason', fi.state_reason, 'rate_total', fi.rate_total, 'fee_amount', fi.fee_amount,
           'breakdown', fi.breakdown, 'stamped_at', fi.stamped_at, 'repriced_at', fi.repriced_at,
           'state_changed_at', fi.state_changed_at,
           'days_in_state', greatest(0, v_today - (fi.state_changed_at at time zone 'America/Los_Angeles')::date),
           'paid_on', fi.paid_on, 'note', fi.note,
           'payout_status', p.status, 'move_in_date', p.move_in_date)
         order by fi.state_changed_at), '[]'::jsonb) into v_fee
    from public.placement_fee_item fi
    join public.placement_payout p on p.id = fi.payout_id
    left join public.resident r on r.id = fi.resident_id
   where p.status <> 'cancelled';

  -- Records that have no home yet (so no fee row): shown, never hidden.
  select coalesce(jsonb_agg(jsonb_build_object(
           'payout_id', p.id, 'resident_id', p.resident_id,
           'resident_name', btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
           'move_in_date', p.move_in_date) order by p.move_in_date), '[]'::jsonb) into v_nolink
    from public.placement_payout p
    left join public.resident r on r.id = p.resident_id
   where p.status <> 'cancelled' and not exists (select 1 from public.placement_fee_item fi where fi.payout_id = p.id);

  select coalesce(jsonb_agg(jsonb_build_object(
           'company_name', t.company_name, 'amount_basis', t.amount_basis, 'default_amount', t.default_amount,
           'terms_note', t.terms_note, 'due_note', t.due_note, 'contact', t.contact, 'updated_at', t.updated_at)
         order by t.company_name), '[]'::jsonb) into v_terms
    from public.placement_company_terms t;

  -- "Placed leads with no resident or no move-in date" (read-only; nothing invisible).
  with gaps as (
    select l.id, btrim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) as lead_name,
           coalesce(l.stage_entered_at, l.updated_at) as placed_at,
           case when not exists (select 1 from public.resident r
                                  where (r.id = l.converted_resident_id or r.source_lead_id = l.id)
                                    and not coalesce(r.is_soft_deleted, false))
                then 'no resident' else 'no move-in date' end as why
      from public.lead l
     where l.status = 'placed'
       and not exists (select 1 from public.resident r
                        where (r.id = l.converted_resident_id or r.source_lead_id = l.id)
                          and not coalesce(r.is_soft_deleted, false) and r.move_in_date is not null)
  )
  select count(*)::int,
         count(*) filter (where (placed_at at time zone 'America/Los_Angeles')::date >= public.placement_payout_cutoff())::int
    into v_nolink_all, v_nolink_recent
    from gaps;

  return jsonb_build_object(
    'today', v_today, 'hold_days', v_hold, 'cutoff', public.placement_payout_cutoff(),
    'sync', v_sync,
    'payouts', v_payouts, 'company_items', v_company, 'fee_items', v_fee,
    'fee_waiting_for_home', v_nolink, 'company_terms', v_terms,
    'placed_without_resident_or_move_in', jsonb_build_object('all', v_nolink_all, 'since_cutoff', v_nolink_recent,
      'leads', coalesce((
        select jsonb_agg(g order by g.placed_at desc) from (
          select l.id as lead_id, btrim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) as lead_name,
                 coalesce(l.stage_entered_at, l.updated_at) as placed_at,
                 case when not exists (select 1 from public.resident r
                                        where (r.id = l.converted_resident_id or r.source_lead_id = l.id)
                                          and not coalesce(r.is_soft_deleted, false))
                      then 'no resident' else 'no move-in date' end as why
            from public.lead l
           where l.status = 'placed'
             and not exists (select 1 from public.resident r
                              where (r.id = l.converted_resident_id or r.source_lead_id = l.id)
                                and not coalesce(r.is_soft_deleted, false) and r.move_in_date is not null)
           order by coalesce(l.stage_entered_at, l.updated_at) desc
           limit 25) g), '[]'::jsonb))
  );
end $fn$;

-- ---------------------------------------------------------------------------
-- 6. Client entry points (all gated by can_run_payout())
-- ---------------------------------------------------------------------------
create or replace function public.placement_payout_overview()
returns jsonb language plpgsql security definer set search_path = public as $fn$
begin
  if not public.can_run_payout() then
    raise exception 'placement_payout_overview: payout access required' using errcode = '42501';
  end if;
  return public.placement_payout_overview_at(null);
end $fn$;

create or replace function public.placement_payout_confirm_cancelled(p_id uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare p public.placement_payout%rowtype;
begin
  if not public.can_run_payout() then
    raise exception 'placement_payout_confirm_cancelled: payout access required' using errcode = '42501';
  end if;
  select * into p from public.placement_payout where id = p_id for update;
  if not found then raise exception 'placement_payout_confirm_cancelled: record not found' using errcode = '22023'; end if;
  if p.status <> 'cancel_review' then
    raise exception 'placement_payout_confirm_cancelled: only a flagged record can be confirmed (this one is %)', p.status using errcode = '22023';
  end if;
  update public.placement_payout
     set status = 'cancelled', decided_by = public.effective_actor_uuid(), decided_at = now(),
         decision_note = nullif(btrim(coalesce(p_note, '')), ''), updated_at = now()
   where id = p.id;
  return jsonb_build_object('id', p.id, 'status', 'cancelled');
end $fn$;

create or replace function public.placement_payout_restore(p_id uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare p public.placement_payout%rowtype; v_status text;
begin
  if not public.can_run_payout() then
    raise exception 'placement_payout_restore: payout access required' using errcode = '42501';
  end if;
  select * into p from public.placement_payout where id = p_id for update;
  if not found then raise exception 'placement_payout_restore: record not found' using errcode = '22023'; end if;
  if p.status <> 'cancel_review' then
    raise exception 'placement_payout_restore: only a flagged record can be restored (this one is %)', p.status using errcode = '22023';
  end if;
  v_status := case when p.total_amount is null then 'needs_review' else 'active' end;
  -- restored_flag_key remembers WHAT was overridden, so the same facts do not flag it again.
  update public.placement_payout
     set status = v_status, restored_flag_key = p.flag_key,
         flag_reason = null, flag_key = null, flag_leave_date = null, leave_date_missing = false, flagged_at = null,
         decided_by = public.effective_actor_uuid(), decided_at = now(),
         decision_note = nullif(btrim(coalesce(p_note, '')), ''), updated_at = now()
   where id = p.id;
  return jsonb_build_object('id', p.id, 'status', v_status);
end $fn$;

-- "Recheck from lead card": the ONLY way a needs_review record takes new facts.
create or replace function public.placement_payout_recheck(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  p public.placement_payout%rowtype;
  l public.lead%rowtype;
  v_rule text; v_total numeric; v_company text;
begin
  if not public.can_run_payout() then
    raise exception 'placement_payout_recheck: payout access required' using errcode = '42501';
  end if;
  select * into p from public.placement_payout where id = p_id for update;
  if not found then raise exception 'placement_payout_recheck: record not found' using errcode = '22023'; end if;
  if p.status <> 'needs_review' then
    raise exception 'placement_payout_recheck: only a Needs review record can be rechecked (this one is %)', p.status using errcode = '22023';
  end if;
  select * into l from public.lead where id = p.lead_id;
  if not found then raise exception 'placement_payout_recheck: the lead no longer exists' using errcode = '22023'; end if;

  v_rule  := public.placement_payout_rule(l.source, l.using_agent);
  v_total := public.placement_payout_rule_total(v_rule);
  v_company := case when v_rule = 'outside_fee' then
      case when l.source = 'other' then coalesce(nullif(btrim(l.source_other), ''), 'Other') else l.source end end;

  update public.placement_payout
     set source_snapshot = l.source, source_other_snapshot = l.source_other, using_agent_snapshot = l.using_agent,
         agent_payment_type_snapshot = l.agent_payment_type, agent_payment_amount_snapshot = l.agent_payment_amount,
         assigned_agent_snapshot = l.assigned_agent, outside_company_name = v_company,
         amount_rule = v_rule, total_amount = v_total,
         status = case when v_rule = 'needs_review' then 'needs_review' else 'active' end,
         rechecked_at = now(), rechecked_by = public.effective_actor_uuid(), updated_at = now()
   where id = p.id;

  if v_rule <> 'needs_review' then
    perform public.placement_payout_make_lines(p.id);
    perform public.placement_company_item_make(p.id);
  end if;
  return jsonb_build_object('id', p.id, 'amount_rule', v_rule, 'total_amount', v_total,
                            'status', case when v_rule = 'needs_review' then 'needs_review' else 'active' end);
end $fn$;

create or replace function public.placement_company_item_set_state(
  p_id uuid, p_state text, p_amount numeric default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare i public.placement_company_item%rowtype; v_amount numeric(10,2);
begin
  if not public.can_run_payout() then
    raise exception 'placement_company_item_set_state: payout access required' using errcode = '42501';
  end if;
  if p_state is null or p_state not in ('needs_terms', 'requested', 'invoice_received', 'ready_to_pay', 'paid') then
    raise exception 'placement_company_item_set_state: unknown state %', p_state using errcode = '22023';
  end if;
  if p_amount is not null and p_amount < 0 then
    raise exception 'placement_company_item_set_state: amount cannot be negative' using errcode = '22023';
  end if;
  select * into i from public.placement_company_item where id = p_id for update;
  if not found then raise exception 'placement_company_item_set_state: row not found' using errcode = '22023'; end if;
  v_amount := coalesce(round(p_amount, 2), i.amount);
  if p_state in ('ready_to_pay', 'paid') and v_amount is null then
    raise exception 'placement_company_item_set_state: enter the amount before moving to %', p_state using errcode = '22023';
  end if;
  update public.placement_company_item
     set state = p_state, amount = v_amount,
         state_changed_at = case when p_state is distinct from i.state then now() else i.state_changed_at end,
         requested_at = case when p_state = 'requested' and i.requested_at is null then now() else i.requested_at end,
         invoice_received_at = case when p_state = 'invoice_received' and i.invoice_received_at is null then now() else i.invoice_received_at end,
         paid_on = case when p_state = 'paid' then coalesce(i.paid_on, public.placement_payout_today()) else null end,
         paid_by = case when p_state = 'paid' then public.effective_actor_uuid() else null end,
         note = coalesce(nullif(btrim(coalesce(p_note, '')), ''), i.note),
         updated_at = now()
   where id = i.id;
  return jsonb_build_object('id', i.id, 'state', p_state, 'amount', v_amount);
end $fn$;

create or replace function public.placement_company_terms_save(
  p_company text, p_amount_basis text default null, p_default_amount numeric default null,
  p_terms_note text default null, p_due_note text default null, p_contact text default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare v_key text := lower(btrim(coalesce(p_company, '')));
begin
  if not public.can_run_payout() then
    raise exception 'placement_company_terms_save: payout access required' using errcode = '42501';
  end if;
  if v_key = '' then raise exception 'placement_company_terms_save: company name required' using errcode = '22023'; end if;
  if p_amount_basis is not null and p_amount_basis not in ('fixed', 'per_agreement') then
    raise exception 'placement_company_terms_save: unknown amount basis %', p_amount_basis using errcode = '22023';
  end if;
  if p_default_amount is not null and p_default_amount < 0 then
    raise exception 'placement_company_terms_save: amount cannot be negative' using errcode = '22023';
  end if;
  insert into public.placement_company_terms (company_key, company_name, amount_basis, default_amount, terms_note, due_note, contact, updated_by)
  values (v_key, btrim(p_company), p_amount_basis, round(p_default_amount, 2),
          nullif(btrim(coalesce(p_terms_note, '')), ''), nullif(btrim(coalesce(p_due_note, '')), ''),
          nullif(btrim(coalesce(p_contact, '')), ''), public.effective_actor_uuid())
  on conflict (company_key) do update
     set company_name = excluded.company_name, amount_basis = excluded.amount_basis,
         default_amount = excluded.default_amount, terms_note = excluded.terms_note,
         due_note = excluded.due_note, contact = excluded.contact,
         updated_by = excluded.updated_by, updated_at = now();
  return jsonb_build_object('company', btrim(p_company));
end $fn$;

create or replace function public.placement_fee_mark_paid(p_id uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare fi public.placement_fee_item%rowtype;
begin
  if not public.can_run_payout() then
    raise exception 'placement_fee_mark_paid: payout access required' using errcode = '42501';
  end if;
  select * into fi from public.placement_fee_item where id = p_id for update;
  if not found then raise exception 'placement_fee_mark_paid: row not found' using errcode = '22023'; end if;
  if fi.state <> 'owed' then
    raise exception 'placement_fee_mark_paid: only an Owed fee can be marked paid (this one is %)', fi.state using errcode = '22023';
  end if;
  update public.placement_fee_item
     set state = 'paid', paid_on = public.placement_payout_today(), paid_by = public.effective_actor_uuid(),
         state_changed_at = now(), note = coalesce(nullif(btrim(coalesce(p_note, '')), ''), note), updated_at = now()
   where id = fi.id;
  return jsonb_build_object('id', fi.id, 'state', 'paid');
end $fn$;

create or replace function public.placement_fee_unmark_paid(p_id uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare fi public.placement_fee_item%rowtype;
begin
  if not public.can_run_payout() then
    raise exception 'placement_fee_unmark_paid: payout access required' using errcode = '42501';
  end if;
  select * into fi from public.placement_fee_item where id = p_id for update;
  if not found then raise exception 'placement_fee_unmark_paid: row not found' using errcode = '22023'; end if;
  if fi.state <> 'paid' then
    raise exception 'placement_fee_unmark_paid: only a Paid fee can be reopened (this one is %)', fi.state using errcode = '22023';
  end if;
  update public.placement_fee_item
     set state = 'owed', paid_on = null, paid_by = null, state_changed_at = now(),
         note = coalesce(nullif(btrim(coalesce(p_note, '')), ''), note), updated_at = now()
   where id = fi.id;
  return jsonb_build_object('id', fi.id, 'state', 'owed');
end $fn$;

-- Re-price an OWED fee from the active profiles (same counting rules as the first
-- stamp). Never a Paid fee. Refuses, with a plain reason, when the profiles are not
-- all set up, share a payer type, are not monthly, or there are none. A note (why
-- it is being re-priced) is REQUIRED: null / empty / whitespace-only is refused
-- (22023), after the payout gate. The audit trigger records the old and new
-- fee_amount / rate_total / breakdown and the note.
create or replace function public.placement_fee_reprice(p_id uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  fi public.placement_fee_item%rowtype;
  p  public.placement_payout%rowtype;
  v_scan jsonb; v_total numeric; v_new numeric;
begin
  if not public.can_run_payout() then
    raise exception 'placement_fee_reprice: payout access required' using errcode = '42501';
  end if;
  if p_note is null or p_note !~ '[^[:space:]]' then
    raise exception 'placement_fee_reprice: a note is required (say why the fee is being re-priced)' using errcode = '22023';
  end if;
  select * into fi from public.placement_fee_item where id = p_id for update;
  if not found then raise exception 'placement_fee_reprice: row not found' using errcode = '22023'; end if;
  if fi.state <> 'owed' then
    raise exception 'placement_fee_reprice: only an Owed fee can be re-priced (this one is %)', fi.state using errcode = '22023';
  end if;
  select * into p from public.placement_payout where id = fi.payout_id;
  if not found or p.move_in_date is null or p.status = 'cancelled' then
    raise exception 'placement_fee_reprice: this placement has no live move-in date' using errcode = '22023';
  end if;

  v_scan  := public.placement_fee_profile_scan(p.resident_id, p.move_in_date);
  v_total := (v_scan ->> 'total')::numeric;
  if (v_scan ->> 'count')::int = 0 then
    raise exception 'placement_fee_reprice: no active billing profile to price from' using errcode = '22023';
  elsif (v_scan ->> 'incomplete')::boolean then
    raise exception 'placement_fee_reprice: a counted billing profile is not set up yet (billing setup not complete)' using errcode = '22023';
  elsif (v_scan ->> 'bad')::boolean then
    raise exception 'placement_fee_reprice: a counted billing profile is not a monthly rate' using errcode = '22023';
  elsif v_total <= 0 then
    raise exception 'placement_fee_reprice: the combined monthly rate is $0' using errcode = '22023';
  elsif (v_scan ->> 'dup')::boolean then
    raise exception 'placement_fee_reprice: two counted billing profiles share the same payer type' using errcode = '22023';
  end if;

  v_new := round(v_total * 0.5, 2);
  update public.placement_fee_item
     set rate_total = round(v_total, 2), fee_amount = v_new, breakdown = v_scan -> 'breakdown',
         repriced_at = now(), repriced_by = public.effective_actor_uuid(),
         note = coalesce(nullif(btrim(coalesce(p_note, '')), ''), note), updated_at = now()
   where id = fi.id;
  return jsonb_build_object('id', fi.id, 'old_fee', fi.fee_amount, 'new_fee', v_new,
                            'old_rate_total', fi.rate_total, 'new_rate_total', round(v_total, 2));
end $fn$;

-- Backfill: DEFAULT IS A DRY RUN. A real run needs explicit lead ids (the
-- owner's approved list), never "everything".
create or replace function public.placement_payout_backfill(p_lead_ids uuid[] default null, p_dry_run boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare rid uuid; v_out jsonb := '[]'::jsonb; v_res jsonb;
begin
  if not public.can_run_payout() then
    raise exception 'placement_payout_backfill: payout access required' using errcode = '42501';
  end if;
  if not p_dry_run and (p_lead_ids is null or cardinality(p_lead_ids) = 0) then
    raise exception 'placement_payout_backfill: a real run needs the approved lead ids' using errcode = '22023';
  end if;
  for rid in
    select r.id from public.lead l
      join public.resident r on r.id = l.converted_resident_id or r.source_lead_id = l.id
     where l.status = 'placed' and not coalesce(r.is_soft_deleted, false)
       and r.move_in_date >= public.placement_payout_cutoff()
       and not exists (select 1 from public.placement_payout pp where pp.lead_id = l.id)
       and (p_lead_ids is null or l.id = any (p_lead_ids))
     order by r.move_in_date, r.last_name
  loop
    v_res := public.placement_payout_ensure(rid, true, p_dry_run, null);
    v_out := v_out || jsonb_build_array(v_res);
  end loop;
  return jsonb_build_object('dry_run', p_dry_run, 'rows', v_out);
end $fn$;

-- ---------------------------------------------------------------------------
-- 7. Grants: client entry points to authenticated only; nothing to anon / public.
-- ---------------------------------------------------------------------------
revoke all on function public.placement_payout_make_lines(uuid)                       from public, anon, authenticated;
revoke all on function public.placement_company_item_make(uuid)                       from public, anon, authenticated;
revoke all on function public.placement_fee_profile_scan(uuid, date)                  from public, anon, authenticated;
revoke all on function public.placement_fee_ensure(uuid)                              from public, anon, authenticated;
revoke all on function public.placement_payout_evaluate(uuid, date)                   from public, anon, authenticated;
revoke all on function public.placement_payout_ensure(uuid, boolean, boolean, date)   from public, anon, authenticated;
revoke all on function public.placement_payout_trg_resident()                         from public, anon, authenticated;
revoke all on function public.placement_payout_trg_lead()                             from public, anon, authenticated;
revoke all on function public.placement_payout_sync(date)                             from public, anon, authenticated;
revoke all on function public.placement_payout_overview_at(date)                      from public, anon, authenticated;

revoke all on function public.placement_payout_overview()                             from public, anon;
revoke all on function public.placement_payout_confirm_cancelled(uuid, text)          from public, anon;
revoke all on function public.placement_payout_restore(uuid, text)                    from public, anon;
revoke all on function public.placement_payout_recheck(uuid)                          from public, anon;
revoke all on function public.placement_company_item_set_state(uuid, text, numeric, text) from public, anon;
revoke all on function public.placement_company_terms_save(text, text, numeric, text, text, text) from public, anon;
revoke all on function public.placement_fee_mark_paid(uuid, text)                     from public, anon;
revoke all on function public.placement_fee_unmark_paid(uuid, text)                   from public, anon;
revoke all on function public.placement_fee_reprice(uuid, text)                       from public, anon;
revoke all on function public.placement_payout_backfill(uuid[], boolean)              from public, anon;

grant execute on function public.placement_payout_overview()                          to authenticated;
grant execute on function public.placement_payout_confirm_cancelled(uuid, text)       to authenticated;
grant execute on function public.placement_payout_restore(uuid, text)                 to authenticated;
grant execute on function public.placement_payout_recheck(uuid)                       to authenticated;
grant execute on function public.placement_company_item_set_state(uuid, text, numeric, text) to authenticated;
grant execute on function public.placement_company_terms_save(text, text, numeric, text, text, text) to authenticated;
grant execute on function public.placement_fee_mark_paid(uuid, text)                  to authenticated;
grant execute on function public.placement_fee_unmark_paid(uuid, text)                to authenticated;
grant execute on function public.placement_fee_reprice(uuid, text)                    to authenticated;
grant execute on function public.placement_payout_backfill(uuid[], boolean)           to authenticated;

notify pgrst, 'reload schema';
