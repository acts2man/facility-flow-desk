-- Proof for 20261118042615_placement_payouts_phase_a.sql. ALWAYS ROLLED BACK.
--
-- HOW TO RUN ON LIVE: paste the migration file's full text, then THIS file, into
-- ONE execute_sql call (one implicit transaction). The DO block ends in
-- RAISE EXCEPTION, so the migration, every test lead / resident / room / bed /
-- assignment / billing profile and every payout row are rolled back; the report
-- (every row, every total, PASS / FAIL per check) comes back as the error text.
-- Afterwards confirm nothing persisted:
--   select count(*) from pg_proc where proname like 'placement\_%';        -- 0
--   select to_regclass('public.placement_payout');                         -- null
--
-- LOCALLY: scripts/verify-placement-payouts-sql.sh (throwaway cluster + fixture).
--
-- Dates in the cases are relative to placement_payout_today() (Pacific), so the
-- run is valid on any day on/after 2026-11-14.
-- Test people are named "ZZPayTest ...". No payment table is written: the last
-- section reads pg_stat_xact_user_tables (per-transaction write counters).

create or replace function pg_temp.chk(p_name text, p_ok boolean, p_detail text default '')
returns text language sql as $$
  select case when p_ok then 'PASS ' else 'FAIL ' end || p_name
         || case when coalesce(p_detail, '') = '' then '' else '  [' || p_detail || ']' end || E'\n'
$$;

-- A lead the way the form leaves it: inserted with a valid Source / Payer (the
-- live intake trigger requires them), then set to the case's values.
create or replace function pg_temp.mk_lead(p_name text, p_source text, p_source_other text, p_using_agent boolean,
                                           p_fee_type text, p_fee_amount numeric, p_status text, p_agent text default null)
returns uuid language plpgsql as $$
declare v uuid := gen_random_uuid();
begin
  -- status is explicit: live lead.status defaults to 'new', which lead_status_check does not allow.
  insert into public.lead (id, first_name, last_name, status, source, payer_not_known, using_agent)
  values (v, 'ZZPayTest', p_name, 'lead', 'Self', true, false);
  update public.lead
     set source = p_source, source_other = p_source_other, using_agent = p_using_agent,
         agent_payment_type = p_fee_type, agent_payment_amount = p_fee_amount,
         assigned_agent = p_agent, status = 'lead'
   where id = v;
  if p_status = 'placed' then update public.lead set status = 'placed' where id = v; end if;
  return v;
end $$;

-- A room + bed in a facility of the given type (rolled back with everything else).
create or replace function pg_temp.mk_bed(p_type text)
returns uuid language plpgsql as $$
declare f uuid; r uuid := gen_random_uuid(); b uuid := gen_random_uuid();
begin
  select id into f from public.facility where facility_type = p_type and coalesce(status, 'active') = 'active' order by id limit 1;
  if f is null then raise exception 'no active facility of type %', p_type; end if;
  insert into public.room (id, facility_id, room_number) values (r, f, 'ZZ-' || substr(r::text, 1, 6));
  insert into public.bed (id, room_id, bed_label) values (b, r, 'ZZ-' || substr(b::text, 1, 6));
  return b;
end $$;

-- ConvertToResidentDialog, step for step (src/components/leads/ConvertToResidentDialog.jsx):
--   1 Resident.create (source_lead_id, move_in_date)   2 Lead.update(converted_resident_id)
--   3 Assignment.create   4 Bed.update   5 Lead.update(status 'placed')
create or replace function pg_temp.convert(p_lead uuid, p_move_in date, p_home_type text, p_bed uuid default null,
                                           p_created_at timestamptz default null)
returns uuid language plpgsql as $$
declare v_res uuid := gen_random_uuid(); v_bed uuid; v_name text; v_n int;
begin
  select last_name into v_name from public.lead where id = p_lead;
  select count(*) into v_n from public.resident where first_name = 'ZZPayTest';
  insert into public.resident (id, first_name, last_name, date_of_birth, resident_match_key, status, move_in_date, source_lead_id, created_at)
  values (v_res, 'ZZPayTest', v_name, date '1930-01-01' + v_n, 'zzpaytest|' || v_name, 'active', p_move_in, p_lead,
          coalesce(p_created_at, now()));
  update public.lead set converted_resident_id = v_res where id = p_lead;
  v_bed := coalesce(p_bed, pg_temp.mk_bed(p_home_type));
  insert into public.assignment (resident_id, bed_id, start_date, status) values (v_res, v_bed, p_move_in, 'active');
  update public.bed set status = 'occupied' where id = v_bed;
  update public.lead set status = 'placed' where id = p_lead;
  return v_res;
end $$;

create or replace function pg_temp.profile(p_res uuid, p_name text, p_status text, p_active boolean, p_type text,
                                           p_amount numeric, p_start date, p_end date default null, p_deleted boolean default false,
                                           p_setup boolean default true, p_payer_type text default null)
returns uuid language plpgsql as $$
declare v uuid := gen_random_uuid();
begin
  insert into public.billing_profile (id, resident_id, payer_name, payer_type, status, billing_active, is_soft_deleted,
                                      rate_type, rate_amount, start_date, end_date, is_primary, billing_setup_complete)
  values (v, p_res, p_name, coalesce(p_payer_type, 'pt_' || p_name), p_status, p_active, p_deleted, p_type, p_amount, p_start, p_end,
          p_status = 'active' and p_active, p_setup);
  return v;
end $$;

-- Run one client entry point as a signed-in user; returns the SQLSTATE, or 'ok'.
create or replace function pg_temp.as_user(p_uid uuid, p_role text, p_sql text)
returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  execute 'set local role ' || p_role;
  begin
    execute p_sql;
    v := 'ok';
  exception when others then
    v := sqlstate;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  return v;
end $$;

-- Run a client entry point as a signed-in user and RETURN its jsonb result (errors propagate).
create or replace function pg_temp.as_user_err(p_uid uuid, p_role text, p_sql text)
returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  execute 'set local role ' || p_role;
  begin
    execute p_sql;
    v := 'ok';
  exception when others then
    v := sqlstate || '|' || sqlerrm;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  return v;
end $$;

create or replace function pg_temp.call_json(p_uid uuid, p_sql text)
returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  execute 'set local role authenticated';
  execute p_sql into v;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  return v;
end $$;

create or replace function pg_temp.can_run(p_uid uuid)
returns boolean language plpgsql as $$
declare v boolean;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  v := public.can_run_payout();
  perform set_config('request.jwt.claim.sub', '', true);
  return v;
end $$;

do $dry$
declare
  out text := '';
  d0 date := public.placement_payout_today();
  v_exec uuid; v_office uuid; v_acct uuid; v_home uuid; v_cg uuid;
  b_before int; nolink_before int;
  l_nofee uuid; r_nofee uuid; l_mc uuid; r_mc uuid; l_pearl uuid; r_pearl uuid; l_other uuid; r_other uuid;
  l_blank uuid; r_blank uuid; l_blankagent uuid; r_blankagent uuid; l_mcagent uuid; r_mcagent uuid;
  l_legacy uuid; r_legacy uuid; l_rb uuid; r_rb uuid;
  l_early uuid; r_early uuid; l_nodate uuid; r_nodate uuid; l_ready uuid; r_ready uuid; l_late uuid; r_late uuid;
  l_old uuid; r_old uuid; l_pre uuid; r_pre uuid; l_notplaced uuid; r_notplaced uuid; l_nores uuid;
  l_three uuid; r_three uuid; l_daily uuid; r_daily uuid; l_wait uuid; r_wait uuid; l_ended uuid; r_ended uuid;
  l_conf uuid; r_conf uuid; l_pearl2 uuid; r_pearl2 uuid; l_fail uuid; r_fail uuid; l_b uuid; r_b uuid;
  p record; i record; fi record; ln record; v jsonb; x jsonb; n int; s numeric; txt text; sq text;
  l_miss uuid; r_miss uuid; l_dayb uuid; r_dayb uuid; l_setup uuid; r_setup uuid; l_mix uuid; r_mix uuid; l_dup uuid; r_dup uuid; l_nulls uuid; r_nulls uuid;
  l_l1200 uuid; r_l1200 uuid; l_leq uuid; r_leq uuid; prof2 uuid; prof3 uuid; v_repriced timestamptz; v_note text;
  p_id uuid; prof uuid; arr jsonb; blocked_n int := 0; blocked_ok int := 0; fail_lines text;
begin
  perform set_config('app.suppress_duplicate_check', 'on', true);
  begin   -- any unexpected error is reported as FATAL instead of losing the whole report

  -- ---- people for the permission checks ------------------------------------------
  select up.id into v_exec   from user_profile up join functional_assignment fa on fa.user_email = up.email where normalize_role(fa.assigned_role) = 'executive_director' and pg_temp.can_run(up.id) limit 1;
  select up.id into v_office from user_profile up join functional_assignment fa on fa.user_email = up.email where normalize_role(fa.assigned_role) = 'office_manager' and pg_temp.can_run(up.id) limit 1;
  select up.id into v_acct   from user_profile up join functional_assignment fa on fa.user_email = up.email where normalize_role(fa.assigned_role) = 'accounting_manager' and not pg_temp.can_run(up.id) limit 1;
  select up.id into v_home   from user_profile up join functional_assignment fa on fa.user_email = up.email where normalize_role(fa.assigned_role) = 'home_director' and not pg_temp.can_run(up.id) limit 1;
  select up.id into v_cg     from user_profile up join functional_assignment fa on fa.user_email = up.email where normalize_role(fa.assigned_role) = 'caregiver' and not pg_temp.can_run(up.id) limit 1;

  out := out || E'=== 0. Baseline ===\n';
  out := out || pg_temp.chk('sample users found (payout: ' || coalesce((select normalize_role(assigned_role) from functional_assignment fa join user_profile up on up.email = fa.user_email where up.id = v_exec), '-')
                            || ', ' || coalesce((select normalize_role(assigned_role) from functional_assignment fa join user_profile up on up.email = fa.user_email where up.id = v_office), '-')
                            || '; not payout: ' || (case when v_acct is null then '-' else 'accounting_manager' end) || ', ' || (case when v_home is null then '-' else 'home_director' end) || ', ' || (case when v_cg is null then '-' else 'caregiver' end) || ')',
                            v_exec is not null and v_acct is not null and v_home is not null and v_cg is not null);
  select count(*) into b_before from public.placement_payout;
  out := out || pg_temp.chk('new tables start empty (nothing backfilled by the migration)', b_before = 0, 'placement_payout rows=' || b_before);
  out := out || pg_temp.chk('constants', public.placement_payout_cutoff() = date '2026-11-01' and public.placement_payout_hold_days() = 8,
                            'cutoff=' || public.placement_payout_cutoff() || ' hold_days=' || public.placement_payout_hold_days() || ' today(PT)=' || d0);
  select (q.w ->> 'all')::int into nolink_before from (select (public.placement_payout_overview_at(d0) -> 'placed_without_resident_or_move_in') as w) q;

  -- ---- the REAL backfill dry run: every existing placement that qualifies, BEFORE any test data ---------
  out := out || E'\n=== 0b. Backfill dry run on the data that exists right now (no test rows yet; writes nothing) ===\n';
  v := pg_temp.call_json(v_exec, 'select public.placement_payout_backfill(null, true)');
  out := out || 'eligible existing placements: ' || jsonb_array_length(v -> 'rows') || E'\n';
  for i in select * from jsonb_to_recordset(v -> 'rows') as t(resident_id uuid, resident_name text, move_in_date date, ready_date date, status text, amount_rule text, total_amount numeric, each numeric, source text, using_agent boolean, outside_company text) loop
    out := out || 'EXISTING-PLACEMENT  ' || coalesce(i.resident_name, '?') || ' | move-in ' || i.move_in_date || ' | ready ' || i.ready_date
           || ' | would create: status ' || i.status || ', rule ' || i.amount_rule || ', total ' || coalesce(i.total_amount::text, 'NO AMOUNT') || ', each ' || coalesce(i.each::text, '-')
           || ' | source ' || coalesce(i.source, '(blank)') || ', using_agent ' || coalesce(i.using_agent::text, '-') || ', outside company ' || coalesce(i.outside_company, '-') || E'\n';
    select count(*), coalesce(sum(bp.rate_amount), 0), coalesce(string_agg(bp.payer_name || ' $' || bp.rate_amount || ' ' || bp.rate_type, ' + '), 'none')
      into n, s, txt
      from public.billing_profile bp
     where bp.resident_id = i.resident_id and bp.status = 'active' and bp.billing_active is true and not coalesce(bp.is_soft_deleted, false)
       and (bp.end_date is null or bp.end_date >= i.move_in_date);
    out := out || '                     placement-fee preview: ' || n || ' counted profile(s) [' || txt || '] combined $' || s || ' -> 50% = $' || round(s * 0.5, 2)
           || ' | profiles NOT counted: ' || (select count(*) from public.billing_profile bp where bp.resident_id = i.resident_id) - n || E'\n';
  end loop;
  out := out || pg_temp.chk('the dry run wrote nothing', not exists (select 1 from public.placement_payout));

  -- ---- rule table (pure) -----------------------------------------------------------
  out := out || E'\n=== 1. Rule table: source -> rule ===\n';
  for i in select * from (values
      ('MasterCare', false, 'no_outside_fee'), ('Self', false, 'no_outside_fee'), ('walk_in', false, 'no_outside_fee'),
      ('Pearl''s Placements', false, 'outside_fee'), ('All About Seniors', true, 'outside_fee'),
      ('My Heart for Seniors (Judith)', false, 'outside_fee'), ('APFM', false, 'outside_fee'), ('Caring.com', false, 'outside_fee'),
      ('Care First', false, 'outside_fee'), ('other', false, 'outside_fee'),
      (null, false, 'needs_review'), ('', false, 'needs_review'), (null, true, 'needs_review'),
      ('MasterCare', true, 'needs_review'), ('Self', true, 'needs_review'), ('walk_in', true, 'needs_review'),
      ('referral', false, 'needs_review'), ('agency', false, 'needs_review'), ('website', false, 'needs_review'),
      ('Caseworker', false, 'needs_review'), ('Family', false, 'needs_review'), ('Whatever', true, 'needs_review')
    ) as t(src, agent, want) loop
    blocked_n := blocked_n + 1;
    if public.placement_payout_rule(i.src, i.agent) = i.want then blocked_ok := blocked_ok + 1;
    else out := out || pg_temp.chk('rule(' || coalesce(i.src, 'NULL') || ', agent=' || i.agent || ')', false,
                                   'got ' || public.placement_payout_rule(i.src, i.agent) || ', wanted ' || i.want); end if;
  end loop;
  out := out || pg_temp.chk('rule table: all ' || blocked_n || ' source / agent combinations decide as specified (no-fee $500, outside $300, everything else Needs review with no amount)', blocked_ok = blocked_n, blocked_ok || ' of ' || blocked_n);
  blocked_n := 0; blocked_ok := 0;

  -- ---- creating cases the way the app does ------------------------------------------
  -- A = lead already placed (decision form) THEN converted;  B = placed at the end of the conversion.
  l_nofee := pg_temp.mk_lead('NoFeeSelf', 'Self', null, false, null, null, 'placed', 'Mike Her');           -- variant A
  r_nofee := pg_temp.convert(l_nofee, d0 - 3, 'main');
  l_mc := pg_temp.mk_lead('NoFeeMasterCareBedLease', 'MasterCare', null, false, null, null, 'lead');       -- variant B
  r_mc := pg_temp.convert(l_mc, d0 - 2, 'bed_lease');
  l_rb := pg_temp.mk_lead('NoFeeWalkInRoomBoard', 'walk_in', null, false, null, null, 'placed');
  r_rb := pg_temp.convert(l_rb, d0 - 2, 'room_and_board');
  l_pearl := pg_temp.mk_lead('OutsidePearls', 'Pearl''s Placements', null, true, 'per_contract', null, 'placed');
  r_pearl := pg_temp.convert(l_pearl, d0 - 12, 'main');
  l_other := pg_temp.mk_lead('OutsideOtherNamed', 'other', 'Acme Referrals', true, 'other', 1200, 'lead');
  r_other := pg_temp.convert(l_other, d0 - 1, 'main');
  l_blank := pg_temp.mk_lead('BlankSource', null, null, false, null, null, 'placed');
  r_blank := pg_temp.convert(l_blank, d0 - 5, 'main');
  l_blankagent := pg_temp.mk_lead('BlankSourceAgentTrue', null, null, true, 'per_contract', null, 'placed');
  r_blankagent := pg_temp.convert(l_blankagent, d0 - 5, 'main');
  l_mcagent := pg_temp.mk_lead('NoFeeSourceAgentTrue', 'MasterCare', null, true, 'per_contract', null, 'placed');
  r_mcagent := pg_temp.convert(l_mcagent, d0 - 5, 'main');
  l_legacy := pg_temp.mk_lead('LegacySourceReferral', 'referral', null, false, null, null, 'placed');
  r_legacy := pg_temp.convert(l_legacy, d0 - 5, 'main');

  out := out || E'\n=== 2. Records created by the triggers (both orders of the conversion) ===\n';
  for i in select * from (values
      ('no-fee Self-generated (A)', l_nofee, 'no_outside_fee', 500::numeric, 'active', false),
      ('no-fee MasterCare, bed_lease home (B)', l_mc, 'no_outside_fee', 500, 'active', false),
      ('no-fee Call/Walk-in, room_and_board (A)', l_rb, 'no_outside_fee', 500, 'active', false),
      ('outside Pearl''s Placements (A)', l_pearl, 'outside_fee', 300, 'active', true),
      ('outside Other: Acme Referrals (B)', l_other, 'outside_fee', 300, 'active', true),
      ('blank source', l_blank, 'needs_review', null, 'needs_review', false),
      ('blank source + using_agent', l_blankagent, 'needs_review', null, 'needs_review', false),
      ('MasterCare + using_agent', l_mcagent, 'needs_review', null, 'needs_review', false),
      ('legacy source "referral"', l_legacy, 'needs_review', null, 'needs_review', false)
    ) as t(name, lid, rule, total, st, has_company) loop
    select * into p from public.placement_payout where lead_id = i.lid;
    if not found then
      out := out || pg_temp.chk(i.name || ': record exists', false);
    else
      select count(*) into n from public.placement_payout_line where payout_id = p.id;
      select coalesce(sum(amount), 0) into s from public.placement_payout_line where payout_id = p.id;
      select count(*) into blocked_n from public.placement_company_item where payout_id = p.id;
      out := out || pg_temp.chk(i.name || ' -> ' || p.amount_rule || ' / ' || coalesce(p.total_amount::text, 'no amount') || ' / ' || p.status
                                || ' / ' || n || ' lines (sum ' || s || ') / ' || blocked_n || ' outside-company row(s)',
                                p.amount_rule = i.rule and p.total_amount is not distinct from i.total and p.status = i.st
                                and (case when i.total is null then n = 0 else n = 2 and s = i.total end) and (blocked_n = 1) = i.has_company);
      blocked_n := 0;
    end if;
  end loop;

  select * into p from public.placement_payout where lead_id = l_nofee;
  out := out || pg_temp.chk('split is 50/50 and exact ($250 + $250)', (select count(*) from public.placement_payout_line where payout_id = p.id and amount = 250) = 2
                            and (select string_agg(payee, ',' order by payee) from public.placement_payout_line where payout_id = p.id) = 'Jose Aranda,Mike Her');
  select * into p from public.placement_payout where lead_id = l_pearl;
  out := out || pg_temp.chk('outside company split ($150 + $150)', (select count(*) from public.placement_payout_line where payout_id = p.id and amount = 150) = 2);
  out := out || pg_temp.chk('outside company name + lead fee type snapshotted', p.outside_company_name = 'Pearl''s Placements' and p.agent_payment_type_snapshot = 'per_contract',
                            p.outside_company_name || ' / ' || coalesce(p.agent_payment_type_snapshot, '-'));
  select * into i from public.placement_company_item where payout_id = p.id;
  out := out || pg_temp.chk('"as per agreement" starts in Needs terms with no amount', i.state = 'needs_terms' and i.amount is null and i.lead_fee_type = 'per_contract');
  select ci.* into i from public.placement_company_item ci join public.placement_payout pp on pp.id = ci.payout_id where pp.lead_id = l_other;
  out := out || pg_temp.chk('"Other" company is named from source_other; lead''s specific amount prefills', i.company_name = 'Acme Referrals' and i.amount = 1200,
                            i.company_name || ' / ' || coalesce(i.amount::text, '-'));

  -- ---- move-in rules -------------------------------------------------------------------
  out := out || E'\n=== 3. Move-in date rules ===\n';
  l_old := pg_temp.mk_lead('MoveInBeforeNov1', 'Self', null, false, null, null, 'placed');
  r_old := pg_temp.convert(l_old, date '2026-10-30', 'main');
  out := out || pg_temp.chk('move-in 2026-10-30 (before Nov 1): NO record', not exists (select 1 from public.placement_payout where lead_id = l_old));
  l_nodate := pg_temp.mk_lead('NoMoveInYet', 'Self', null, false, null, null, 'placed');
  r_nodate := pg_temp.convert(l_nodate, d0 - 4, 'main');
  select * into p from public.placement_payout where lead_id = l_nodate;
  out := out || pg_temp.chk('move-in known: record created', found);
  update public.resident set move_in_date = null where id = r_nodate;
  select * into p from public.placement_payout where lead_id = l_nodate;
  out := out || pg_temp.chk('move-in later REMOVED: record flagged, not deleted', p.status = 'cancel_review' and p.flag_reason = 'move_in_removed', p.status || ' / ' || coalesce(p.flag_reason, '-'));
  l_notplaced := pg_temp.mk_lead('LeadNotPlaced', 'Self', null, false, null, null, 'lead');
  r_notplaced := gen_random_uuid();
  insert into public.resident (id, first_name, last_name, date_of_birth, resident_match_key, status, move_in_date, source_lead_id)
  values (r_notplaced, 'ZZPayTest', 'LeadNotPlaced', date '1931-02-02', 'zzpaytest|np', 'active', d0 - 3, l_notplaced);
  out := out || pg_temp.chk('lead not placed: NO record', not exists (select 1 from public.placement_payout where lead_id = l_notplaced));
  update public.lead set status = 'placed', converted_resident_id = r_notplaced where id = l_notplaced;
  out := out || pg_temp.chk('lead becomes placed later (resident already there): record appears', exists (select 1 from public.placement_payout where lead_id = l_notplaced));
  -- A resident with NO move-in date at conversion, date set afterwards.
  l_late := pg_temp.mk_lead('MoveInSetLater', 'Self', null, false, null, null, 'placed');
  r_late := gen_random_uuid();
  insert into public.resident (id, first_name, last_name, date_of_birth, resident_match_key, status, move_in_date, source_lead_id)
  values (r_late, 'ZZPayTest', 'MoveInSetLater', date '1931-03-03', 'zzpaytest|late', 'active', null, l_late);
  out := out || pg_temp.chk('blank move-in at conversion: NO record yet', not exists (select 1 from public.placement_payout where lead_id = l_late));
  update public.resident set move_in_date = d0 - 2 where id = r_late;
  out := out || pg_temp.chk('move-in date set later: record appears', exists (select 1 from public.placement_payout where lead_id = l_late));
  l_nores := pg_temp.mk_lead('PlacedNoResident', 'Self', null, false, null, null, 'placed');

  -- ---- Held / Ready (derived live, move-in + 8 days) --------------------------------------
  out := out || E'\n=== 4. Held / Ready (derived live) ===\n';
  x := public.placement_payout_overview_at(d0);
  select * into i from jsonb_to_recordset(x -> 'payouts') as t(lead_id uuid, phase text, ready_date date, move_in_date date, days_until_ready int) where lead_id = l_nofee;
  out := out || pg_temp.chk('move-in today-3 -> Held, ready = move-in + 8', i.phase = 'held' and i.ready_date = i.move_in_date + 8 and i.days_until_ready = 5,
                            i.phase || ' ready ' || i.ready_date || ' in ' || i.days_until_ready || ' days');
  select * into i from jsonb_to_recordset(x -> 'payouts') as t(lead_id uuid, phase text, ready_date date, days_until_ready int) where lead_id = l_pearl;
  out := out || pg_temp.chk('move-in today-12 -> Ready', i.phase = 'ready', i.phase || ' ready ' || i.ready_date);
  x := public.placement_payout_overview_at(d0 + 5);
  select * into i from jsonb_to_recordset(x -> 'payouts') as t(lead_id uuid, phase text) where lead_id = l_nofee;
  out := out || pg_temp.chk('on the ready date itself -> Ready (today+5)', i.phase = 'ready');
  x := public.placement_payout_overview_at(d0 + 4);
  select * into i from jsonb_to_recordset(x -> 'payouts') as t(lead_id uuid, phase text) where lead_id = l_nofee;
  out := out || pg_temp.chk('day before the ready date -> Held (today+4)', i.phase = 'held');
  x := public.placement_payout_overview_at(d0);

  -- ---- leaving early ---------------------------------------------------------------------
  out := out || E'\n=== 5. Leaves before the ready date ===\n';
  l_early := pg_temp.mk_lead('LeavesDay4', 'Self', null, false, null, null, 'placed');
  r_early := pg_temp.convert(l_early, d0 - 6, 'main');
  update public.resident set status = 'discharged', discharge_date = d0 - 2 where id = r_early;        -- day 4
  select * into p from public.placement_payout where lead_id = l_early;
  out := out || pg_temp.chk('discharged day 4 -> Cancelled, needs confirmation', p.status = 'cancel_review' and p.flag_reason = 'left_before_day_8' and not p.leave_date_missing,
                            p.status || ' / ' || coalesce(p.flag_reason, '-') || ' / leave ' || coalesce(p.flag_leave_date::text, '-'));
  l_ready := pg_temp.mk_lead('LeavesOnReadyDate', 'Self', null, false, null, null, 'placed');
  r_ready := pg_temp.convert(l_ready, d0 - 10, 'main');
  update public.resident set status = 'discharged', discharge_date = d0 - 2 where id = r_ready;        -- ready date = d0-2
  select * into p from public.placement_payout where lead_id = l_ready;
  out := out || pg_temp.chk('discharged ON the ready date -> NOT flagged', p.status = 'active', p.status);
  l_conf := pg_temp.mk_lead('LeavesNoDate', 'Self', null, false, null, null, 'placed');
  r_conf := pg_temp.convert(l_conf, d0 - 1, 'main');
  update public.resident set status = 'deceased' where id = r_conf;                                   -- no discharge_date
  select * into p from public.placement_payout where lead_id = l_conf;
  out := out || pg_temp.chk('deceased with NO discharge date, today BEFORE the ready date -> flagged left_date_missing',
                            p.status = 'cancel_review' and p.flag_reason = 'left_date_missing' and p.leave_date_missing and p.flag_leave_date is null,
                            p.status || ' / ' || coalesce(p.flag_reason, '-') || ' / missing=' || p.leave_date_missing || ' / leave ' || coalesce(p.flag_leave_date::text, '-'));
  l_miss := pg_temp.mk_lead('MissingDateAfterReady', 'Self', null, false, null, null, 'placed');
  r_miss := pg_temp.convert(l_miss, d0 - 12, 'main');                                                  -- ready date = d0-4
  select * into p from public.placement_payout where lead_id = l_miss;
  out := out || pg_temp.chk('(setup) a record that is Ready today (move-in today-12)', p.status = 'active' and d0 >= p.move_in_date + 8, p.status);
  update public.resident set status = 'discharged' where id = r_miss;                                  -- left, no discharge_date
  select * into p from public.placement_payout where lead_id = l_miss;
  out := out || pg_temp.chk('discharged with NO discharge date, today AFTER the ready date -> STILL flagged left_date_missing (never sits in Ready)',
                            p.status = 'cancel_review' and p.flag_reason = 'left_date_missing' and p.leave_date_missing and p.flag_leave_date is null,
                            p.status || ' / ' || coalesce(p.flag_reason, '-') || ' / ready ' || (p.move_in_date + 8));
  l_dayb := pg_temp.mk_lead('LeavesDayBeforeReady', 'Self', null, false, null, null, 'placed');
  r_dayb := pg_temp.convert(l_dayb, d0 - 10, 'main');                                                  -- ready date = d0-2
  update public.resident set status = 'discharged', discharge_date = d0 - 3 where id = r_dayb;        -- the day BEFORE
  select * into p from public.placement_payout where lead_id = l_dayb;
  out := out || pg_temp.chk('real discharge the day BEFORE the ready date -> flagged', p.status = 'cancel_review' and p.flag_reason = 'left_before_day_8' and not p.leave_date_missing,
                            p.status || ' / ' || coalesce(p.flag_reason, '-') || ' / leave ' || coalesce(p.flag_leave_date::text, '-'));
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_payout_restore(%L, %L)', (select id from public.placement_payout where lead_id = l_miss), 'date will be entered'));
  select * into p from public.placement_payout where lead_id = l_miss;
  out := out || pg_temp.chk('Restore on a missing-date record -> Active', txt = 'ok' and p.status = 'active' and p.flag_reason is null, p.status);
  perform public.placement_payout_evaluate(p.id, d0 + 30);
  update public.resident set status = 'discharged' where id = r_miss;                                  -- touch a watched column
  perform public.placement_payout_overview_at(d0);
  select * into p from public.placement_payout where lead_id = l_miss;
  out := out || pg_temp.chk('Restore then re-evaluate (direct call, resident touch, page-open sync) -> stays restored', p.status = 'active', p.status);
  update public.resident set discharge_date = d0 - 3 where id = r_miss;                                -- real date, after the ready date (d0-4)
  select * into p from public.placement_payout where lead_id = l_miss;
  out := out || pg_temp.chk('the real date is then typed in, on/after the ready date -> not flagged', p.status = 'active', p.status);
  update public.resident set discharge_date = d0 - 6 where id = r_miss;                                -- before the ready date
  select * into p from public.placement_payout where lead_id = l_miss;
  out := out || pg_temp.chk('...typed in BEFORE the ready date -> flagged again, as left_before_day_8', p.status = 'cancel_review' and p.flag_reason = 'left_before_day_8', p.status || ' / ' || coalesce(p.flag_reason, '-'));
  l_b := pg_temp.mk_lead('LeavesAfterDay9', 'Self', null, false, null, null, 'placed');
  r_b := pg_temp.convert(l_b, d0 - 12, 'main');
  update public.resident set status = 'discharged', discharge_date = d0 - 1 where id = r_b;           -- day 11
  select * into p from public.placement_payout where lead_id = l_b;
  out := out || pg_temp.chk('discharged after the ready date -> NOT flagged', p.status = 'active', p.status);

  -- Restore / Confirm: who / when / note, and the same facts do not flag it again.
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_payout_restore(%L, %L)', (select id from public.placement_payout where lead_id = l_early), 'kept: family paid for the month'));
  out := out || pg_temp.chk('Restore call succeeded for a payout user', txt = 'ok', 'sqlstate/result ' || txt);
  select * into p from public.placement_payout where lead_id = l_early;
  out := out || pg_temp.chk('Restore -> back to Active, decision logged', p.status = 'active' and p.decided_at is not null and p.decision_note like 'kept%' and p.flag_reason is null,
                            p.status || ' / note ' || coalesce(p.decision_note, '-'));
  update public.resident set discharge_type = 'deceased' where id = r_early;                           -- unrelated edit
  update public.resident set status = 'discharged' where id = r_early;                                 -- same facts again
  select * into p from public.placement_payout where lead_id = l_early;
  out := out || pg_temp.chk('restored record is not re-flagged by the same facts', p.status = 'active', p.status);
  update public.resident set discharge_date = d0 - 3 where id = r_early;                               -- facts changed
  select * into p from public.placement_payout where lead_id = l_early;
  out := out || pg_temp.chk('...but IS flagged again if the leave date changes', p.status = 'cancel_review', p.status);
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_payout_confirm_cancelled(%L, %L)', (select id from public.placement_payout where lead_id = l_early), 'confirmed'));
  out := out || pg_temp.chk('Confirm call succeeded for a payout user', txt = 'ok', 'sqlstate/result ' || txt);
  select * into p from public.placement_payout where lead_id = l_early;
  out := out || pg_temp.chk('Confirm cancelled -> Cancelled, decision logged', p.status = 'cancelled' and p.decided_at is not null and p.decision_note = 'confirmed');
  update public.resident set discharge_date = d0 - 4 where id = r_early;
  select * into p from public.placement_payout where lead_id = l_early;
  out := out || pg_temp.chk('a confirmed-cancelled record never changes again', p.status = 'cancelled');
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_payout_restore(%L)', p.id));
  out := out || pg_temp.chk('Restore on a record that is not flagged is refused', txt = '22023', 'sqlstate ' || txt);
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_payout_confirm_cancelled(%L)', (select id from public.placement_payout where lead_id = l_nofee)));
  out := out || pg_temp.chk('Confirm on an Active record is refused', txt = '22023', 'sqlstate ' || txt);

  -- ---- snapshot -------------------------------------------------------------------------
  out := out || E'\n=== 6. Snapshot: later lead edits change nothing ===\n';
  update public.lead set source = 'APFM', using_agent = true, assigned_agent = 'Someone Else' where id = l_nofee;
  update public.lead set status = 'placed' where id = l_nofee;                                          -- fires the lead trigger again
  perform public.placement_payout_overview_at(d0);                                                       -- and the page-open sync
  select * into p from public.placement_payout where lead_id = l_nofee;
  out := out || pg_temp.chk('lead edited to APFM + agent: record still Self / $500 / no outside company',
                            p.source_snapshot = 'Self' and p.amount_rule = 'no_outside_fee' and p.total_amount = 500 and p.outside_company_name is null,
                            p.source_snapshot || ' / ' || p.amount_rule || ' / ' || p.total_amount);
  out := out || pg_temp.chk('...and no outside-company row appeared', not exists (select 1 from public.placement_company_item where payout_id = p.id));

  -- ---- recheck ----------------------------------------------------------------------------
  out := out || E'\n=== 7. Needs review is fixed on the lead card, then "Recheck" ===\n';
  select * into p from public.placement_payout where lead_id = l_blank;
  update public.lead set source = 'MasterCare' where id = l_blank;
  select * into p from public.placement_payout where lead_id = l_blank;
  out := out || pg_temp.chk('editing the lead alone does NOT change a Needs review record', p.status = 'needs_review' and p.total_amount is null);
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_payout_recheck(%L)', p.id));
  out := out || pg_temp.chk('Recheck call succeeded for a payout user', txt = 'ok', 'sqlstate/result ' || txt);
  select * into p from public.placement_payout where lead_id = l_blank;
  select count(*) into n from public.placement_payout_line where payout_id = p.id;
  out := out || pg_temp.chk('Recheck -> Active, $500, two lines, logged', p.status = 'active' and p.total_amount = 500 and n = 2 and p.rechecked_at is not null and p.source_snapshot = 'MasterCare',
                            p.status || ' / ' || p.total_amount || ' / lines ' || n);
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_payout_recheck(%L)', p.id));
  out := out || pg_temp.chk('Recheck on a record that is not Needs review is refused', txt = '22023', 'sqlstate ' || txt);
  select * into p from public.placement_payout where lead_id = l_blankagent;
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_payout_recheck(%L)', p.id));
  select * into p from public.placement_payout where lead_id = l_blankagent;
  out := out || pg_temp.chk('Recheck with the lead still unresolved stays Needs review (logged)', p.status = 'needs_review' and p.rechecked_at is not null);

  -- ---- placement fee ---------------------------------------------------------------------
  out := out || E'\n=== 8. Placement fee queue ===\n';
  -- no-fee Self-generated (in-house): one active profile 6,500 + two inactive duplicates (Nelcha Cross shape)
  prof := pg_temp.profile(r_nofee, 'ASC', 'active', true, 'monthly', 6500, d0 - 3);
  perform pg_temp.profile(r_nofee, 'ASC', 'inactive', false, 'monthly', 6500, d0 - 3, d0 - 3);
  perform pg_temp.profile(r_nofee, 'Private Pay (Full)', 'inactive', false, 'monthly', 6500, d0 - 3, d0 - 3);
  perform pg_temp.profile(r_nofee, 'Deleted dup', 'active', true, 'monthly', 6500, d0 - 3, null, true);
  perform pg_temp.profile(r_nofee, 'Status inactive, billing flag on', 'inactive', true, 'monthly', 9999, d0 - 3);
  perform pg_temp.profile(r_nofee, 'Status active, billing flag OFF', 'active', false, 'monthly', 8888, d0 - 3);
  select * into fi from public.placement_fee_item where resident_id = r_nofee;
  out := out || pg_temp.chk('in-house, profiles not yet seen by the sync: Waiting for rate, no amount', fi.state = 'waiting_for_rate' and fi.fee_amount is null, fi.state);
  perform public.placement_payout_overview_at(d0);
  select * into fi from public.placement_fee_item where resident_id = r_nofee;
  out := out || pg_temp.chk('...page open stamps it: Owed = 50% of $6,500 = $3,250 (inactive / deleted duplicates NOT counted)',
                            fi.state = 'owed' and fi.rate_total = 6500 and fi.fee_amount = 3250 and jsonb_array_length(fi.breakdown) = 1,
                            fi.state || ' rate ' || fi.rate_total || ' fee ' || fi.fee_amount || ' breakdown rows ' || jsonb_array_length(fi.breakdown));
  out := out || pg_temp.chk('fee direction recorded for in-house: home LLC pays LLC-0014', fi.payer_llc_id = (select llc_id from public.facility where id = fi.facility_id) and fi.payee_llc_id = 'LLC-0014', coalesce(fi.payer_llc_id, '-') || ' -> ' || coalesce(fi.payee_llc_id, '-'));
  update public.billing_profile set rate_amount = 9000 where id = prof;
  perform pg_temp.profile(r_nofee, 'New second payer', 'active', true, 'monthly', 1000, d0);
  perform public.placement_payout_overview_at(d0 + 30);
  select * into fi from public.placement_fee_item where resident_id = r_nofee;
  out := out || pg_temp.chk('stamped ONCE: later rate change / new profile do not change it', fi.fee_amount = 3250 and fi.rate_total = 6500, fi.fee_amount::text);
  -- Re-price from the active profiles (Owed only), with old / new in the audit.
  select * into fi from public.placement_fee_item where resident_id = r_nofee;
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_fee_reprice(%L, %L)', fi.id, 'profile rate changed'));
  select * into fi from public.placement_fee_item where resident_id = r_nofee;
  out := out || pg_temp.chk('Re-price (Owed) picks up the new profiles: ($9,000 + $1,000) x 50% = $5,000, breakdown 2 rows',
                            txt = 'ok' and fi.fee_amount = 5000 and fi.rate_total = 10000 and jsonb_array_length(fi.breakdown) = 2 and fi.repriced_at is not null and fi.state = 'owed',
                            txt || ' / ' || fi.state || ' fee ' || fi.fee_amount || ' rate ' || fi.rate_total);
  out := out || pg_temp.chk('...and the audit log holds the old and the new amount (3250 -> 5000) and the breakdown change',
                            exists (select 1 from public.audit_log a where a.entity_type = 'placement_fee_item' and a.entity_id = fi.id::text and a.action = 'update'
                                     and (a.field_changes -> 'fee_amount' ->> 'old')::numeric = 3250 and (a.field_changes -> 'fee_amount' ->> 'new')::numeric = 5000
                                     and a.field_changes ? 'breakdown'));
  -- the note is required: null, empty and whitespace-only are all refused, on an otherwise valid Owed fee
  select * into fi from public.placement_fee_item where resident_id = r_nofee;
  v_repriced := fi.repriced_at; v_note := fi.note;
  txt := pg_temp.as_user_err(v_exec, 'authenticated', format('select public.placement_fee_reprice(%L)', fi.id));
  out := out || pg_temp.chk('Re-price with NO note (null) is REFUSED, 22023, clear message', txt like '22023|%a note is required%', txt);
  txt := pg_temp.as_user_err(v_exec, 'authenticated', format('select public.placement_fee_reprice(%L, %L)', fi.id, ''));
  out := out || pg_temp.chk('Re-price with an EMPTY note is REFUSED, 22023, clear message', txt like '22023|%a note is required%', txt);
  txt := pg_temp.as_user_err(v_exec, 'authenticated', format('select public.placement_fee_reprice(%L, %L)', fi.id, E'  \t \n '));
  out := out || pg_temp.chk('Re-price with a WHITESPACE-only note is REFUSED, 22023, clear message', txt like '22023|%a note is required%', txt);
  select * into fi from public.placement_fee_item where resident_id = r_nofee;
  out := out || pg_temp.chk('...the three refused calls changed nothing (fee, rate, re-priced stamp)', fi.fee_amount = 5000 and fi.rate_total = 10000 and fi.repriced_at is not distinct from v_repriced and fi.note is not distinct from v_note and fi.state = 'owed');
  txt := pg_temp.as_user_err(v_exec, 'authenticated', format('select public.placement_fee_reprice(%L, %L)', fi.id, '  second look  '));
  select * into fi from public.placement_fee_item where resident_id = r_nofee;
  out := out || pg_temp.chk('...the same fee WITH a note is accepted (so the note was the only reason), note stored trimmed', txt = 'ok' and fi.note = 'second look' and fi.note is distinct from v_note, txt || ' / note ' || coalesce(fi.note, '-'));
  prof2 := (select id from public.billing_profile where resident_id = r_nofee and payer_name = 'New second payer');
  update public.billing_profile set billing_setup_complete = false where id = prof2;
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_fee_reprice(%L, %L)', fi.id, 'try again'));
  out := out || pg_temp.chk('Re-price REFUSED while a counted profile is not setup-complete', txt = '22023', 'sqlstate ' || txt);
  update public.billing_profile set billing_setup_complete = true, payer_type = (select payer_type from public.billing_profile where id = prof) where id = prof2;
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_fee_reprice(%L, %L)', fi.id, 'try again'));
  out := out || pg_temp.chk('Re-price REFUSED while two counted profiles share a payer type', txt = '22023', 'sqlstate ' || txt);
  update public.billing_profile set payer_type = 'pt_New second payer' where id = prof2;
  select * into fi from public.placement_fee_item where resident_id = r_nofee;
  out := out || pg_temp.chk('...a refused re-price left the fee untouched', fi.fee_amount = 5000 and fi.state = 'owed');
  select * into fi from public.placement_fee_item where resident_id = r_mc;
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_fee_reprice(%L, %L)', fi.id, 'try again'));
  out := out || pg_temp.chk('Re-price REFUSED on a fee that is not Owed (Needs terms)', txt = '22023', 'sqlstate ' || txt);
  select * into fi from public.placement_fee_item where resident_id = r_nofee;
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_fee_mark_paid(%L, %L)', fi.id, 'paid outside the CRM'));
  select * into fi from public.placement_fee_item where resident_id = r_nofee;
  out := out || pg_temp.chk('Mark paid (Owed only) -> Paid, who/when stored', txt = 'ok' and fi.state = 'paid' and fi.paid_on = d0 and fi.paid_by is not null, fi.state || ' on ' || coalesce(fi.paid_on::text, '-'));
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_fee_unmark_paid(%L, %L)', fi.id, 'oops'));
  select * into fi from public.placement_fee_item where resident_id = r_nofee;
  out := out || pg_temp.chk('Reopen a Paid fee -> Owed', fi.state = 'owed');
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_fee_mark_paid(%L)', fi.id));
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_fee_reprice(%L, %L)', fi.id, 'try again'));
  out := out || pg_temp.chk('Re-price REFUSED on a Paid fee', txt = '22023', 'sqlstate ' || txt);
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_fee_unmark_paid(%L)', fi.id));

  -- bed_lease / room_and_board: Needs terms, no amount, no direction
  select * into fi from public.placement_fee_item where resident_id = r_mc;
  out := out || pg_temp.chk('bed_lease home: Needs terms, no amount, no direction', fi.facility_type = 'bed_lease' and fi.state = 'needs_terms' and fi.fee_amount is null and fi.payer_llc_id is null and fi.payee_llc_id is null, fi.state);
  perform pg_temp.profile(r_mc, 'Private Pay', 'active', true, 'monthly', 4000, d0 - 2);
  perform public.placement_payout_overview_at(d0);
  select * into fi from public.placement_fee_item where resident_id = r_mc;
  out := out || pg_temp.chk('bed_lease stays Needs terms with profiles present (never priced)', fi.state = 'needs_terms' and fi.fee_amount is null);
  select * into fi from public.placement_fee_item where resident_id = r_rb;
  out := out || pg_temp.chk('room_and_board home: Needs terms, no amount', fi.facility_type = 'room_and_board' and fi.state = 'needs_terms' and fi.fee_amount is null);
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_fee_mark_paid(%L)', fi.id));
  out := out || pg_temp.chk('Mark paid on a Needs terms fee is refused', txt = '22023', 'sqlstate ' || txt);

  -- non-monthly profile -> Needs review, then fixed
  l_daily := pg_temp.mk_lead('DailyRateProfile', 'Self', null, false, null, null, 'placed');
  r_daily := pg_temp.convert(l_daily, d0 - 2, 'main');
  prof := pg_temp.profile(r_daily, 'MasterCare', 'active', true, 'daily', 210, d0 - 2);
  perform public.placement_payout_overview_at(d0);
  select * into fi from public.placement_fee_item where resident_id = r_daily;
  out := out || pg_temp.chk('a non-monthly counted profile -> Needs review, no amount', fi.state = 'needs_review' and fi.fee_amount is null, fi.state);
  update public.billing_profile set rate_type = 'monthly', rate_amount = 7000 where id = prof;
  perform public.placement_payout_overview_at(d0);
  select * into fi from public.placement_fee_item where resident_id = r_daily;
  out := out || pg_temp.chk('...once it is monthly the page-open sync stamps $3,500', fi.state = 'owed' and fi.fee_amount = 3500, fi.state || ' ' || coalesce(fi.fee_amount::text, '-'));

  -- no profile yet (Nelcha timing) / ended profile
  l_wait := pg_temp.mk_lead('WaitsForProfile', 'Self', null, false, null, null, 'placed');
  r_wait := pg_temp.convert(l_wait, d0 - 2, 'main');
  perform public.placement_payout_overview_at(d0);
  select * into fi from public.placement_fee_item where resident_id = r_wait;
  out := out || pg_temp.chk('no active profile yet: Waiting for rate', fi.state = 'waiting_for_rate' and fi.fee_amount is null);
  perform pg_temp.profile(r_wait, 'Private Pay', 'active', true, 'monthly', 5200, d0);
  perform public.placement_payout_overview_at(d0);
  select * into fi from public.placement_fee_item where resident_id = r_wait;
  out := out || pg_temp.chk('profile appears later: stamped then ($2,600)', fi.state = 'owed' and fi.fee_amount = 2600);
  l_ended := pg_temp.mk_lead('ProfileEndedBeforeMoveIn', 'Self', null, false, null, null, 'placed');
  r_ended := pg_temp.convert(l_ended, d0 - 2, 'main');
  perform pg_temp.profile(r_ended, 'Old payer', 'active', true, 'monthly', 6000, d0 - 20, d0 - 5);
  perform public.placement_payout_overview_at(d0);
  select * into fi from public.placement_fee_item where resident_id = r_ended;
  out := out || pg_temp.chk('profile whose end_date is before move-in is not counted: Waiting for rate', fi.state = 'waiting_for_rate');

  -- billing setup must be complete before a fee is priced
  l_setup := pg_temp.mk_lead('SetupNotComplete', 'Self', null, false, null, null, 'placed');
  r_setup := pg_temp.convert(l_setup, d0 - 2, 'main');
  prof2 := pg_temp.profile(r_setup, 'Private Pay', 'active', true, 'monthly', 5000, d0 - 2, null, false, false);
  perform public.placement_payout_overview_at(d0);
  perform public.placement_payout_overview_at(d0 + 3);
  select * into fi from public.placement_fee_item where resident_id = r_setup;
  out := out || pg_temp.chk('a counted profile with billing_setup_complete NOT true -> Waiting for rate, no amount (page opened twice)',
                            fi.state = 'waiting_for_rate' and fi.state_reason = 'profile_setup_incomplete' and fi.fee_amount is null and fi.stamped_at is null and jsonb_array_length(fi.breakdown) = 1,
                            fi.state || ' / ' || coalesce(fi.state_reason, '-'));
  update public.billing_profile set billing_setup_complete = true where id = prof2;
  perform public.placement_payout_overview_at(d0);
  select * into fi from public.placement_fee_item where resident_id = r_setup;
  out := out || pg_temp.chk('...once setup is complete the page-open sync prices it ($2,500)', fi.state = 'owed' and fi.fee_amount = 2500 and fi.state_reason is null, fi.state || ' ' || coalesce(fi.fee_amount::text, '-'));
  l_mix := pg_temp.mk_lead('OneOfTwoSetUp', 'Self', null, false, null, null, 'placed');
  r_mix := pg_temp.convert(l_mix, d0 - 2, 'main');
  perform pg_temp.profile(r_mix, 'MasterCare Long-Term', 'active', true, 'monthly', 3000, d0 - 2, null, false, true);
  prof3 := pg_temp.profile(r_mix, 'Private Pay (Resident''s Portion)', 'active', true, 'monthly', 2000, d0 - 2, null, false, false);
  perform public.placement_payout_overview_at(d0);
  select * into fi from public.placement_fee_item where resident_id = r_mix;
  out := out || pg_temp.chk('two counted profiles, ONE not setup-complete -> still Waiting for rate', fi.state = 'waiting_for_rate' and fi.state_reason = 'profile_setup_incomplete' and fi.fee_amount is null, fi.state || ' / ' || coalesce(fi.state_reason, '-'));
  update public.billing_profile set billing_setup_complete = true where id = prof3;
  perform public.placement_payout_overview_at(d0);
  select * into fi from public.placement_fee_item where resident_id = r_mix;
  out := out || pg_temp.chk('...both set up: ($3,000 + $2,000) x 50% = $2,500', fi.state = 'owed' and fi.fee_amount = 2500 and jsonb_array_length(fi.breakdown) = 2, fi.state || ' ' || coalesce(fi.fee_amount::text, '-'));

  -- two counted profiles with the same payer type -> Needs review, no amount
  l_dup := pg_temp.mk_lead('SamePayerTypeTwice', 'Self', null, false, null, null, 'placed');
  r_dup := pg_temp.convert(l_dup, d0 - 2, 'main');
  perform pg_temp.profile(r_dup, 'ASC', 'active', true, 'monthly', 6500, d0 - 2, null, false, true, 'asc');
  prof3 := pg_temp.profile(r_dup, 'ASC (duplicate)', 'active', true, 'monthly', 6500, d0 - 2, null, false, true, 'asc');
  perform public.placement_payout_overview_at(d0);
  select * into fi from public.placement_fee_item where resident_id = r_dup;
  out := out || pg_temp.chk('two counted profiles share a payer type -> Needs review, NO amount, breakdown kept (2 rows)',
                            fi.state = 'needs_review' and fi.state_reason = 'duplicate_payer_type' and fi.fee_amount is null and fi.rate_total is null and jsonb_array_length(fi.breakdown) = 2,
                            fi.state || ' / ' || coalesce(fi.state_reason, '-'));
  update public.billing_profile set payer_type = 'private_pay' where id = prof3;
  perform public.placement_payout_overview_at(d0);
  select * into fi from public.placement_fee_item where resident_id = r_dup;
  out := out || pg_temp.chk('...with distinct payer types the sync prices it ($13,000 x 50% = $6,500)', fi.state = 'owed' and fi.fee_amount = 6500, fi.state || ' ' || coalesce(fi.fee_amount::text, '-'));

  -- two counted profiles whose payer type is BLANK are not "the same payer type" -> priced
  l_nulls := pg_temp.mk_lead('BlankPayerTypes', 'Self', null, false, null, null, 'placed');
  r_nulls := pg_temp.convert(l_nulls, d0 - 2, 'main');
  perform pg_temp.profile(r_nulls, 'Blank type one', 'active', true, 'monthly', 4000, d0 - 2);
  perform pg_temp.profile(r_nulls, 'Blank type two', 'active', true, 'monthly', 1000, d0 - 2);
  update public.billing_profile set payer_type = null where resident_id = r_nulls;
  perform public.placement_payout_overview_at(d0);
  select * into fi from public.placement_fee_item where resident_id = r_nulls;
  out := out || pg_temp.chk('two counted profiles with a BLANK payer type are not duplicates: ($4,000 + $1,000) x 50% = $2,500',
                            fi.state = 'owed' and fi.fee_amount = 2500 and fi.state_reason is null, fi.state || ' / ' || coalesce(fi.state_reason, '-'));

  -- ---- outside-company queue ------------------------------------------------------------
  out := out || E'\n=== 9. Outside-company queue ===\n';
  select ci.* into i from public.placement_company_item ci join public.placement_payout pp on pp.id = ci.payout_id where pp.lead_id = l_pearl;
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_company_item_set_state(%L, %L)', i.id, 'ready_to_pay'));
  out := out || pg_temp.chk('Ready to pay without an amount is refused', txt = '22023', 'sqlstate ' || txt);
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_company_item_set_state(%L, %L)', i.id, 'bogus'));
  out := out || pg_temp.chk('unknown state is refused', txt = '22023', 'sqlstate ' || txt);
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_company_item_set_state(%L, %L, null, %L)', i.id, 'requested', 'emailed Pearl'));
  update public.placement_company_item set state_changed_at = now() - interval '3 days' where id = i.id;
  x := public.placement_payout_overview_at(d0);
  select * into ln from jsonb_to_recordset(x -> 'company_items') as t(id uuid, state text, days_in_state int) where id = i.id;
  out := out || pg_temp.chk('Needs terms -> Requested; aging shows days in state', ln.state = 'requested' and ln.days_in_state = 3, ln.state || ' ' || ln.days_in_state || ' days');
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_company_item_set_state(%L, %L, 450)', i.id, 'invoice_received'));
  txt := txt || pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_company_item_set_state(%L, %L)', i.id, 'ready_to_pay'));
  txt := txt || pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_company_item_set_state(%L, %L, null, %L)', i.id, 'paid', 'paid outside the CRM'));
  select * into i from public.placement_company_item where id = i.id;
  out := out || pg_temp.chk('-> Invoice received (amount $450) -> Ready to pay -> Paid (date stamped)', txt = 'okokok' and i.state = 'paid' and i.amount = 450 and i.paid_on = d0 and i.requested_at is not null and i.invoice_received_at is not null,
                            i.state || ' $' || i.amount || ' on ' || coalesce(i.paid_on::text, '-'));
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_company_terms_save(%L, %L, 450, %L, %L, %L)', '  Pearl''s Placements ', 'fixed', 'flat per placement', 'net 15', 'pearl@example.com'));
  txt := txt || pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_company_terms_save(%L, %L, 475, %L, %L, %L)', 'pearl''s placements', 'fixed', 'flat per placement', 'net 15', 'pearl@example.com'));
  select count(*) into n from public.placement_company_terms;
  out := out || pg_temp.chk('saved terms: one row per company (case/space-insensitive), updated in place', txt = 'okok' and n = 1 and (select default_amount from public.placement_company_terms) = 475, n || ' row(s)');
  l_pearl2 := pg_temp.mk_lead('OutsidePearls2', 'Pearl''s Placements', null, true, 'per_contract', null, 'placed');
  r_pearl2 := pg_temp.convert(l_pearl2, d0 - 1, 'main');
  select ci.* into i from public.placement_company_item ci join public.placement_payout pp on pp.id = ci.payout_id where pp.lead_id = l_pearl2;
  out := out || pg_temp.chk('a NEW Pearl''s placement ("as per agreement") prefills the saved amount ($475), still Needs terms', i.state = 'needs_terms' and i.amount = 475, i.state || ' ' || coalesce(i.amount::text, '-'));
  x := public.placement_payout_overview_at(d0);
  select * into ln from jsonb_to_recordset(x -> 'company_items') as t(id uuid, terms_conflict boolean) where id = i.id;
  out := out || pg_temp.chk('...an "as per agreement" row shows no conflict note', not coalesce(ln.terms_conflict, false));
  -- the lead names a SPECIFIC amount ($1,200) while saved terms say $475: lead wins, both stay, the conflict is shown
  l_l1200 := pg_temp.mk_lead('LeadSaysTwelveHundred', 'Pearl''s Placements', null, true, 'other', 1200, 'placed');
  r_l1200 := pg_temp.convert(l_l1200, d0 - 1, 'main');
  select ci.* into i from public.placement_company_item ci join public.placement_payout pp on pp.id = ci.payout_id where pp.lead_id = l_l1200;
  out := out || pg_temp.chk('lead has a specific amount ($1,200), saved terms say $475 -> the row is prefilled with the LEAD amount', i.amount = 1200 and i.lead_fee_amount = 1200, coalesce(i.amount::text, '-'));
  x := public.placement_payout_overview_at(d0);
  select * into ln from jsonb_to_recordset(x -> 'company_items') as t(id uuid, amount numeric, terms_amount numeric, lead_fee_amount numeric, terms_conflict boolean) where id = i.id;
  out := out || pg_temp.chk('...the page data carries "Lead says $1,200, saved terms say $475" (conflict flag + both amounts)', ln.terms_conflict and ln.lead_fee_amount = 1200 and ln.terms_amount = 475,
                            'conflict=' || ln.terms_conflict || ' lead ' || ln.lead_fee_amount || ' terms ' || ln.terms_amount);
  out := out || pg_temp.chk('...and neither side was overwritten (saved terms still $475, row still $1,200)', (select default_amount from public.placement_company_terms where company_key = 'pearl''s placements') = 475 and ln.amount = 1200);
  l_leq := pg_temp.mk_lead('LeadSaysSameAsTerms', 'Pearl''s Placements', null, true, 'other', 475, 'placed');
  r_leq := pg_temp.convert(l_leq, d0 - 1, 'main');
  select ci.* into i from public.placement_company_item ci join public.placement_payout pp on pp.id = ci.payout_id where pp.lead_id = l_leq;
  x := public.placement_payout_overview_at(d0);
  select * into ln from jsonb_to_recordset(x -> 'company_items') as t(id uuid, amount numeric, terms_conflict boolean) where id = i.id;
  out := out || pg_temp.chk('lead amount equal to the saved terms -> no conflict note', i.amount = 475 and not ln.terms_conflict, coalesce(i.amount::text, '-'));

  -- ---- pre-go-live resident / backfill dry run ---------------------------------------------
  out := out || E'\n=== 10. Existing placements are NOT picked up; backfill is a dry run ===\n';
  l_pre := pg_temp.mk_lead('CreatedBeforeGoLive', null, null, false, null, null, 'placed');
  r_pre := pg_temp.convert(l_pre, date '2026-11-03', 'main', null, timestamptz '2026-11-05 12:00:00-08');
  perform public.placement_payout_overview_at(d0);                                                       -- page open
  update public.resident set first_name = first_name where id = r_pre;                                   -- unrelated edit
  update public.resident set move_in_date = date '2026-11-03' where id = r_pre;                          -- watched column, same value
  out := out || pg_temp.chk('resident created before go-live: no record from triggers or the page-open sync', not exists (select 1 from public.placement_payout where lead_id = l_pre));
  v := pg_temp.call_json(v_exec, 'select public.placement_payout_backfill(null, true)');
  select jsonb_array_length(v -> 'rows') into n;
  out := out || pg_temp.chk('backfill dry run lists it, writes nothing', (v ->> 'dry_run')::boolean and n >= 1 and not exists (select 1 from public.placement_payout where lead_id = l_pre), n || ' eligible row(s)');
  for i in select * from jsonb_to_recordset(v -> 'rows') as t(action text, resident_name text, move_in_date date, ready_date date, status text, amount_rule text, total_amount numeric, source text, outside_company text) loop
    out := out || 'DRY-RUN ROW  ' || coalesce(i.resident_name, '?') || ' | move-in ' || i.move_in_date || ' | ready ' || i.ready_date || ' | would create: ' || i.status || ' / ' || i.amount_rule || ' / ' || coalesce(i.total_amount::text, 'no amount') || ' | source ' || coalesce(i.source, '(blank)') || E'\n';
  end loop;
  txt := pg_temp.as_user(v_exec, 'authenticated', 'select public.placement_payout_backfill(null, false)');
  out := out || pg_temp.chk('a real backfill without explicit lead ids is refused', txt = '22023', 'sqlstate ' || txt);
  v := pg_temp.call_json(v_exec, format('select public.placement_payout_backfill(array[%L]::uuid[], false)', l_pre));
  out := out || pg_temp.chk('a real backfill with the approved lead id creates it (Needs review: source blank)',
                            exists (select 1 from public.placement_payout where lead_id = l_pre and status = 'needs_review' and total_amount is null));

  -- ---- permissions ---------------------------------------------------------------------------
  out := out || E'\n=== 11. Who can read or call any of it ===\n';
  for i in select * from (values ('executive_director', v_exec), ('office_manager', v_office)) as t(role_name, uid) loop
    if i.uid is null then out := out || 'SKIP no user with role ' || i.role_name || E'\n'; continue; end if;
    txt := pg_temp.as_user(i.uid, 'authenticated', 'select public.placement_payout_overview()');
    out := out || pg_temp.chk(i.role_name || ' CAN open the page data', txt = 'ok', 'sqlstate/result ' || txt);
  end loop;
  for i in select * from (values ('accounting_manager', v_acct), ('home_director', v_home), ('caregiver', v_cg)) as t(role_name, uid) loop
    if i.uid is null then out := out || 'SKIP no user with role ' || i.role_name || E'\n'; continue; end if;
    out := out || pg_temp.chk('(sample ' || i.role_name || ' user fails can_run_payout())', not pg_temp.can_run(i.uid));
    for sq in select unnest(array[
        'select public.placement_payout_overview()',
        format('select public.placement_payout_confirm_cancelled(%L)', gen_random_uuid()),
        format('select public.placement_payout_restore(%L)', gen_random_uuid()),
        format('select public.placement_payout_recheck(%L)', gen_random_uuid()),
        format('select public.placement_company_item_set_state(%L, %L)', gen_random_uuid(), 'paid'),
        'select public.placement_company_terms_save($q$x$q$)',
        format('select public.placement_fee_mark_paid(%L)', gen_random_uuid()),
        format('select public.placement_fee_unmark_paid(%L)', gen_random_uuid()),
        format('select public.placement_fee_reprice(%L)', gen_random_uuid()),
        'select public.placement_payout_backfill(null, true)',
        'select * from public.placement_payout',
        'select * from public.placement_payout_line',
        'select * from public.placement_company_item',
        'select * from public.placement_company_terms',
        'select * from public.placement_fee_item',
        'insert into public.placement_payout_line (payout_id, resident_id, payee, amount) values (gen_random_uuid(), gen_random_uuid(), $q$Mike Her$q$, 1)',
        'update public.placement_payout set status = $q$active$q$',
        'select public.placement_payout_sync()',
        'select public.placement_payout_ensure(gen_random_uuid())']) loop
      txt := pg_temp.as_user(i.uid, 'authenticated', sq);
      blocked_n := blocked_n + 1;
      if txt = '42501' then blocked_ok := blocked_ok + 1;
      else out := out || pg_temp.chk(i.role_name || ' blocked: ' || left(sq, 70), false, 'sqlstate ' || txt); end if;
    end loop;
    out := out || pg_temp.chk(i.role_name || ': all ' || blocked_n || ' calls / reads refused with 42501 (10 functions, 5 tables read, 1 insert, 1 update, sync, ensure)', blocked_ok = blocked_n, blocked_ok || ' of ' || blocked_n);
    blocked_n := 0; blocked_ok := 0;
  end loop;
  for sq in select unnest(array['select public.placement_payout_overview()', 'select * from public.placement_payout',
                                'select public.placement_payout_backfill(null, true)', 'select * from public.placement_fee_item']) loop
    txt := pg_temp.as_user(null, 'anon', sq);
    blocked_n := blocked_n + 1;
    if txt = '42501' then blocked_ok := blocked_ok + 1;
    else out := out || pg_temp.chk('anon blocked: ' || left(sq, 70), false, 'sqlstate ' || txt); end if;
  end loop;
  out := out || pg_temp.chk('anon: all ' || blocked_n || ' calls / reads refused with 42501', blocked_ok = blocked_n, blocked_ok || ' of ' || blocked_n);
  blocked_n := 0; blocked_ok := 0;
  txt := pg_temp.as_user(null, 'authenticated', 'select public.placement_payout_overview()');
  out := out || pg_temp.chk('signed-in with no seat (no uid) blocked', txt = '42501', 'sqlstate ' || txt);
  select count(*) into n from information_schema.role_table_grants
   where table_schema = 'public' and table_name in ('placement_payout', 'placement_payout_line', 'placement_company_terms', 'placement_company_item', 'placement_fee_item') and upper(grantee) in ('ANON', 'AUTHENTICATED', 'PUBLIC', 'SERVICE_ROLE');
  out := out || pg_temp.chk('no table grant to anon / authenticated / public / service_role on any placement_* table', n = 0, n || ' grants');
  select count(*) into n from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
   where ns.nspname = 'public' and c.relname in ('placement_payout', 'placement_payout_line', 'placement_company_terms', 'placement_company_item', 'placement_fee_item') and c.relkind = 'r' and not c.relrowsecurity;
  out := out || pg_temp.chk('RLS is on for every placement_* table', n = 0, n || ' without RLS');
  select count(*) into n from pg_policy pol join pg_class pc on pc.oid = pol.polrelid where pc.relname in ('placement_payout', 'placement_payout_line', 'placement_company_terms', 'placement_company_item', 'placement_fee_item');
  out := out || pg_temp.chk('no RLS policy exists (the only door is the gated functions)', n = 0, n || ' policies');
  select count(*) into n from information_schema.routine_privileges
   where routine_schema = 'public' and routine_name in ('placement_payout_make_lines','placement_company_item_make','placement_fee_profile_scan','placement_fee_ensure','placement_payout_evaluate','placement_payout_ensure','placement_payout_trg_resident','placement_payout_trg_lead','placement_payout_sync','placement_payout_overview_at') and upper(grantee) in ('ANON', 'AUTHENTICATED', 'PUBLIC');
  out := out || pg_temp.chk('internal functions have no EXECUTE for anon / authenticated / public', n = 0, n || ' grants');
  select count(*) into n from information_schema.routine_privileges
   where routine_schema = 'public' and routine_name in ('placement_payout_overview','placement_payout_confirm_cancelled','placement_payout_restore','placement_payout_recheck','placement_company_item_set_state','placement_company_terms_save','placement_fee_mark_paid','placement_fee_unmark_paid','placement_fee_reprice','placement_payout_backfill') and upper(grantee) in ('ANON', 'PUBLIC');
  out := out || pg_temp.chk('client entry points have no EXECUTE for anon / public', n = 0, n || ' grants');

  -- ---- the count line ---------------------------------------------------------------------------
  out := out || E'\n=== 12. "Placed leads with no resident or no move-in date" ===\n';
  x := public.placement_payout_overview_at(d0) -> 'placed_without_resident_or_move_in';
  out := out || pg_temp.chk('count includes the placed lead with no resident (+1, and the cleared-move-in lead)', (x ->> 'all')::int >= nolink_before + 1,
                            'before ' || nolink_before || ', now ' || (x ->> 'all') || ', since Nov 1: ' || (x ->> 'since_cutoff'));
  out := out || pg_temp.chk('...and the list carries it', exists (select 1 from jsonb_array_elements(x -> 'leads') e where (e ->> 'lead_id')::uuid = l_nores and e ->> 'why' = 'no resident'));

  -- ---- a failing payout function must never break the save --------------------------------------------
  out := out || E'\n=== 13. Trigger failure: the conversion still saves, and only warns ===\n';
  create or replace function public.placement_payout_ensure(p_resident_id uuid, p_force boolean default false, p_dry_run boolean default false, p_today date default null)
    returns jsonb language plpgsql as $f$ begin raise exception 'forced failure for the proof'; end $f$;
  begin
    l_fail := pg_temp.mk_lead('ForcedFailure', 'Self', null, false, null, null, 'placed');
    r_fail := pg_temp.convert(l_fail, d0 - 2, 'main');
    update public.resident set status = 'discharged', discharge_date = d0 - 1 where id = r_fail;
    update public.lead set status = 'placed' where id = l_fail;
    out := out || pg_temp.chk('resident insert + lead update + discharge all succeeded with the payout function raising',
                              exists (select 1 from public.resident where id = r_fail and status = 'discharged')
                              and exists (select 1 from public.lead where id = l_fail and status = 'placed' and converted_resident_id = r_fail)
                              and exists (select 1 from public.assignment where resident_id = r_fail));
    out := out || pg_temp.chk('...and no payout record was written for it', not exists (select 1 from public.placement_payout where lead_id = l_fail));
  exception when others then
    out := out || pg_temp.chk('conversion with the payout function failing', false, 'SQLSTATE ' || sqlstate || ' ' || sqlerrm);
  end;

  -- ---- EVERY row ----------------------------------------------------------------------------------
  out := out || E'\n=== 14. EVERY placement_payout row (with its lines) ===\n';
  for p in select pp.*, coalesce(r.last_name, '?') as lname from public.placement_payout pp left join public.resident r on r.id = pp.resident_id order by pp.created_at, pp.id loop
    out := out || format('%-28s move-in %s ready %s %-6s %-13s rule %-14s total %-8s src %-18s company %-20s flag %s%s',
        p.lname, p.move_in_date, p.move_in_date + 8,
        case when p.move_in_date is null then '-' when d0 < p.move_in_date + 8 then 'Held' else 'Ready' end,
        p.status, p.amount_rule, coalesce(p.total_amount::text, 'none'), coalesce(p.source_snapshot, '(blank)'),
        coalesce(p.outside_company_name, '-'), coalesce(p.flag_reason, '-'), case when p.leave_date_missing then ' (date missing)' else '' end);
    out := out || '  lines: ' || coalesce((select string_agg(l.payee || ' $' || l.amount, ', ' order by l.payee) from public.placement_payout_line l where l.payout_id = p.id), 'none') || E'\n';
  end loop;
  out := out || E'\n=== 15. EVERY outside-company row ===\n';
  for i in select ci.*, r.last_name from public.placement_company_item ci left join public.resident r on r.id = ci.resident_id order by ci.created_at loop
    out := out || format('%-28s %-24s state %-16s amount %-8s paid_on %s', i.last_name, i.company_name, i.state, coalesce(i.amount::text, 'none'), coalesce(i.paid_on::text, '-')) || E'\n';
  end loop;
  out := out || E'\n=== 16. EVERY placement-fee row ===\n';
  for fi in select f.*, r.last_name from public.placement_fee_item f left join public.resident r on r.id = f.resident_id order by f.created_at loop
    out := out || format('%-28s home %-5s %-15s state %-17s rate %-8s fee %-8s direction %s -> %s', fi.last_name, coalesce(fi.home_number, '-'), fi.facility_type, fi.state,
        coalesce(fi.rate_total::text, 'none'), coalesce(fi.fee_amount::text, 'none'), coalesce(fi.payer_llc_id, '-'), coalesce(fi.payee_llc_id, '-')) || E'\n';
  end loop;
  out := out || E'\n=== 17. TOTALS ===\n';
  select count(*), coalesce(sum(total_amount), 0) into n, s from public.placement_payout;
  out := out || format('records: %s   headers total (sum of total_amount): %s', n, s) || E'\n';
  for i in select status, count(*) c, coalesce(sum(total_amount), 0) t from public.placement_payout group by status order by status loop
    out := out || format('  status %-13s %s record(s)  $%s', i.status, i.c, i.t) || E'\n';
  end loop;
  for i in select l.payee, count(*) c, sum(l.amount) t from public.placement_payout_line l group by l.payee order by l.payee loop
    out := out || format('  line payee %-12s %s line(s)  $%s', i.payee, i.c, i.t) || E'\n';
  end loop;
  select coalesce(sum(l.amount), 0) into s from public.placement_payout_line l;
  out := out || format('  all lines: $%s (must equal headers of records that have lines)', s) || E'\n';
  out := out || pg_temp.chk('sum of lines = sum of header totals for records with lines',
                            s = (select coalesce(sum(total_amount), 0) from public.placement_payout pp where exists (select 1 from public.placement_payout_line l where l.payout_id = pp.id)), 'lines $' || s);
  out := out || pg_temp.chk('Needs review records have NO lines and NO amount',
                            not exists (select 1 from public.placement_payout pp where pp.amount_rule = 'needs_review' and (pp.total_amount is not null or exists (select 1 from public.placement_payout_line l where l.payout_id = pp.id))));
  for i in select (case when d0 < move_in_date + 8 then 'Held' else 'Ready' end) ph, count(*) c, coalesce(sum(total_amount), 0) t
             from public.placement_payout where status in ('active', 'needs_review') and move_in_date is not null group by 1 order by 1 loop
    out := out || format('  open (not flagged): %-5s %s record(s)  $%s', i.ph, i.c, i.t) || E'\n';
  end loop;
  for i in select state, count(*) c, coalesce(sum(amount), 0) t from public.placement_company_item group by state order by state loop
    out := out || format('  outside company %-17s %s row(s)  amount $%s', i.state, i.c, i.t) || E'\n';
  end loop;
  for i in select state, count(*) c, coalesce(sum(fee_amount), 0) t from public.placement_fee_item group by state order by state loop
    out := out || format('  placement fee   %-17s %s row(s)  fee $%s', i.state, i.c, i.t) || E'\n';
  end loop;

  -- ---- nothing written to any payment table -------------------------------------------------------------
  out := out || E'\n=== 18. Writes by THIS run, per table (pg_stat_xact) ===\n';
  for i in select relname, n_tup_ins ins, n_tup_upd upd, n_tup_del del from pg_stat_xact_user_tables
            where n_tup_ins + n_tup_upd + n_tup_del > 0 and relname !~ '^(placement_payout|placement_company_|placement_fee_item|lead$|resident$|assignment$|bed$|room$|billing_profile$|audit_log$)' order by relname loop
    out := out || format('  OTHER TABLE WRITTEN  %-32s ins %s upd %s del %s', i.relname, i.ins, i.upd, i.del) || E'\n';
  end loop;
  select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0) into n from pg_stat_xact_user_tables
   where relname in ('contractor_payment', 'check_register', 'vendor', 'intercompany_transfer', 'bank_transaction', 'accounting_payment',
                     'disbursement_entry', 'payout_run', 'bank_account');
  out := out || pg_temp.chk('ZERO rows written to contractor_payment, check_register, vendor, intercompany_transfer, bank_transaction, accounting_payment, disbursement_entry, payout_run, bank_account', n = 0, 'writes ' || n);
  for i in select relname, n_tup_ins ins, n_tup_upd upd from pg_stat_xact_user_tables where relname in ('placement_payout', 'placement_payout_line', 'placement_company_terms', 'placement_company_item', 'placement_fee_item') order by relname loop
    out := out || format('  this feature wrote  %-28s ins %s upd %s', i.relname, i.ins, i.upd) || E'\n';
  end loop;

  exception when others then
    out := out || E'\nFATAL: SQLSTATE ' || sqlstate || ' ' || sqlerrm || E'\n';
  end;

  select count(*) into n from regexp_matches(out, '^FAIL', 'gn');
  select count(*) into s from regexp_matches(out, '^PASS', 'gn');
  select coalesce(string_agg(l, E'\n'), '(none)') into fail_lines from regexp_split_to_table(out, E'\n') l where l ~ '^(FAIL|FATAL)';
  out := E'PLACEMENT PAYOUTS PHASE A PROOF  (today PT ' || d0 || E')\nRESULT: ' || s || ' PASS, ' || n || E' FAIL\nFAILED CHECKS: ' || fail_lines || E'\n\n' || out;
  raise exception E'%', out;
end
$dry$;
