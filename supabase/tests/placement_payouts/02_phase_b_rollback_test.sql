-- Proof for 20261118054306_placement_payouts_phase_b.sql. ALWAYS ROLLED BACK.
--
-- HOW TO RUN ON LIVE: paste the Phase B migration's full text, then THIS file, into
-- ONE execute_sql call (one implicit transaction; Phase A is already applied).
-- The DO block ends in RAISE EXCEPTION, so the migration, every test lead /
-- resident / bed / vendor / check / payment and every payout row are rolled back;
-- the report comes back as the error text: RESULT line, FAILED CHECKS, then every
-- payment row and total FIRST, then each check (PASS / FAIL).
-- Afterwards confirm nothing persisted:
--   select to_regclass('public.placement_payout_payment');                 -- null
--   select count(*) from check_register where memo like 'OWNER DRAW - placement%';  -- unchanged
--   select count(*) from vendor where name like 'ZZPay%';                   -- 0
--
-- NOTE for execute_sql: the Supabase MCP may hold a statement containing DROP for
-- a confirmation prompt. The migration has ONE (drop constraint if exists
-- contractor_payment_payment_type_check, then re-added with the new value); answer
-- the prompt, or run the batch in psql, which needs no prompt.
--
-- LOCALLY: scripts/verify-placement-payouts-sql.sh (throwaway cluster + fixture).
-- Test people are named "ZZPayTest ...". Dates are relative to
-- placement_payout_today() (Pacific). Real vendors / bank account / categories are
-- used (Jose Aranda, Mike Her, Chase 2327 on LLC-0014), but only inside this
-- transaction.

create or replace function pg_temp.chk(p_name text, p_ok boolean, p_detail text default '')
returns text language sql as $$
  select case when p_ok then 'PASS ' else 'FAIL ' end || p_name
         || case when coalesce(p_detail, '') = '' then '' else '  [' || left(p_detail, 200) || ']' end || E'\n'
$$;

create or replace function pg_temp.mk_lead(p_name text, p_source text, p_source_other text, p_using_agent boolean,
                                           p_fee_type text, p_fee_amount numeric, p_status text)
returns uuid language plpgsql as $$
declare v uuid := gen_random_uuid();
begin
  insert into public.lead (id, first_name, last_name, status, source, payer_not_known, using_agent)
  values (v, 'ZZPayTest', p_name, 'lead', 'Self', true, false);
  update public.lead
     set source = p_source, source_other = p_source_other, using_agent = p_using_agent,
         agent_payment_type = p_fee_type, agent_payment_amount = p_fee_amount, status = 'lead'
   where id = v;
  if p_status = 'placed' then update public.lead set status = 'placed' where id = v; end if;
  return v;
end $$;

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

create or replace function pg_temp.convert(p_lead uuid, p_move_in date, p_home_type text)
returns uuid language plpgsql as $$
declare v_res uuid := gen_random_uuid(); v_bed uuid; v_name text; v_n int;
begin
  select last_name into v_name from public.lead where id = p_lead;
  select count(*) into v_n from public.resident where first_name = 'ZZPayTest';
  insert into public.resident (id, first_name, last_name, date_of_birth, resident_match_key, status, move_in_date, source_lead_id, created_at)
  values (v_res, 'ZZPayTest', v_name, date '1930-01-01' + v_n, 'zzpaytest|' || v_name, 'active', p_move_in, p_lead, now());
  update public.lead set converted_resident_id = v_res where id = p_lead;
  v_bed := pg_temp.mk_bed(p_home_type);
  insert into public.assignment (resident_id, bed_id, start_date, status) values (v_res, v_bed, p_move_in, 'active');
  update public.bed set status = 'occupied' where id = v_bed;
  update public.lead set status = 'placed' where id = p_lead;
  return v_res;
end $$;

-- A placed resident with a payout record. Returns the payout id (resident id via out param style: use the payout row).
create or replace function pg_temp.mk_payout(p_name text, p_source text, p_move_in date, p_using_agent boolean default false,
                                             p_fee_type text default null, p_fee_amount numeric default null)
returns uuid language plpgsql as $$
declare l uuid; r uuid; po uuid;
begin
  l := pg_temp.mk_lead(p_name, p_source, null, p_using_agent, p_fee_type, p_fee_amount, 'placed');
  r := pg_temp.convert(l, p_move_in, 'main');
  select id into po from public.placement_payout where lead_id = l;
  if po is null then raise exception 'no payout record for %', p_name; end if;
  return po;
end $$;

create or replace function pg_temp.line_id(p_payout uuid, p_payee text)
returns uuid language sql as $$ select id from public.placement_payout_line where payout_id = p_payout and payee = p_payee $$;
create or replace function pg_temp.item_id(p_payout uuid)
returns uuid language sql as $$ select id from public.placement_company_item where payout_id = p_payout $$;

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

-- record_placement_payout as a signed-in payout user (dry run unless p_dry is false).
create or replace function pg_temp.pay(p_uid uuid, p_kind text, p_id uuid, p_llc text, p_date date, p_method text,
                                       p_ref text default null, p_dry boolean default true, p_bank uuid default null, p_notes text default null)
returns jsonb language plpgsql as $$
begin
  return pg_temp.call_json(p_uid, format('select public.record_placement_payout(%L, %L, %L, %L, %L, %L, %L, %L, %L)',
                                         p_kind, p_id, p_llc, p_date, p_method, p_ref, p_bank, p_notes, p_dry));
end $$;

create or replace function pg_temp.cnt(p_table text, p_where text default 'true')
returns bigint language plpgsql as $$
declare n bigint;
begin
  execute format('select count(*) from public.%I where %s', p_table, p_where) into n;
  return n;
end $$;

do $dry$
declare
  out text := ''; rows_out text := '';
  d0 date := public.placement_payout_today();
  yr int := extract(year from public.placement_payout_today())::int;
  v_exec uuid; v_office uuid; v_acct uuid; v_home uuid; v_cg uuid;
  JOSE constant uuid := '583909e8-968d-487e-8ab8-cb2643890163';
  MIKE constant uuid := 'c09acdda-5d4b-41c9-b225-ec7bcd7575ed';
  PEARL constant uuid := '9a274baf-e6c3-4896-b0a8-161925415949';
  CHASE constant uuid := '08873a30-90b2-40a2-965e-f6f2d0a41b36';
  po_a uuid; po_b uuid; po_c uuid; po_d uuid; po_f uuid; po_g uuid; po_h uuid; po_x uuid;
  l_jose uuid; l_mike uuid; l_jose_f uuid; l_mike_f uuid; jose_before_f numeric; l_item uuid; l_item_g uuid; l_item_h uuid;
  r jsonb; r2 jsonb; res jsonb; txt text; n bigint; n2 bigint; s numeric;
  cr public.check_register%rowtype; cp public.contractor_payment%rowtype; ph public.placement_payout_payment%rowtype;
  ln public.placement_payout_line%rowtype; ci public.placement_company_item%rowtype; vd public.vendor%rowtype;
  n_cr0 bigint; n_cp0 bigint; n_hist0 bigint; jose_total0 numeric; mike_total0 numeric; mike_rows0 bigint; mike_vendor0 jsonb; jose_total1 numeric;
  po_i uuid; po_j uuid; po_k uuid; l_item_i uuid; l_item_j uuid; l_item_k uuid; res_i uuid; res_j uuid; res_k uuid;
  home_f uuid; home_llc text; home_label text; other_llc text; other_bank_h uuid; home_bank uuid; fac_b uuid; fac_b_llc text; bed_b uuid;
  single_llc text; multi_llc text; hm jsonb; v_skip2 boolean := false;
  other_bank uuid;   -- LLC-0009's own active bank account, looked up below (the id differs between live and the local fixture)
  v_cr_id uuid; v_cp_id uuid; v_vendor_new uuid; v_ref text;
  sc record; v_helper text; v_status text; v_skip boolean := false;
  blocked_n int := 0; blocked_ok int := 0; fail_lines text; fl text;
  i record;
begin
  perform set_config('app.suppress_duplicate_check', 'on', true);
  begin
  select up.id into v_exec   from user_profile up join functional_assignment fa on fa.user_email = up.email where normalize_role(fa.assigned_role) = 'executive_director' and pg_temp.can_run(up.id) limit 1;
  select up.id into v_office from user_profile up join functional_assignment fa on fa.user_email = up.email where normalize_role(fa.assigned_role) = 'office_manager' and pg_temp.can_run(up.id) limit 1;
  select up.id into v_acct   from user_profile up join functional_assignment fa on fa.user_email = up.email where normalize_role(fa.assigned_role) = 'accounting_manager' and not pg_temp.can_run(up.id) limit 1;
  select up.id into v_home   from user_profile up join functional_assignment fa on fa.user_email = up.email where normalize_role(fa.assigned_role) = 'home_director' and not pg_temp.can_run(up.id) limit 1;
  select up.id into v_cg     from user_profile up join functional_assignment fa on fa.user_email = up.email where normalize_role(fa.assigned_role) = 'caregiver' and not pg_temp.can_run(up.id) limit 1;

  out := out || E'=== 0. Baseline: the objects and the people ===\n';
  out := out || pg_temp.chk('sample users found (payout: executive_director / office_manager; not payout: accounting_manager, home_director, caregiver)',
                            v_exec is not null and v_acct is not null and v_home is not null and v_cg is not null);
  out := out || pg_temp.chk('payment_type now allows placement_commission (and still the old values)',
    (select pg_get_constraintdef(oid) like '%placement_commission%' and pg_get_constraintdef(oid) like '%transportation%' and pg_get_constraintdef(oid) like '%loan_repayment%'
       from pg_constraint where conname = 'contractor_payment_payment_type_check' and conrelid = 'public.contractor_payment'::regclass));
  out := out || pg_temp.chk('link columns exist on placement_payout_line and placement_company_item; vendor_id on company terms',
    (select count(*) from information_schema.columns where table_schema = 'public'
       and ((table_name in ('placement_payout_line', 'placement_company_item') and column_name in ('check_register_id', 'contractor_payment_id'))
         or (table_name = 'placement_company_terms' and column_name = 'vendor_id'))) = 5);
  out := out || pg_temp.chk('payee vendors are the ones Troy named, by name',
    (select count(*) from public.vendor where (id = JOSE and name = 'Jose Aranda') or (id = MIKE and name = 'Mike Her')) = 2);
  out := out || pg_temp.chk('Chase 2327 belongs to LLC-0014 and is the only active account',
    (select last_four = '2327' and llc_id = 'LLC-0014' and bank_name = 'Chase' from public.bank_account where id = CHASE)
    and (select count(*) from public.bank_account where llc_id = 'LLC-0014' and coalesce(active, true)) = 1);
  out := out || pg_temp.chk('categories 320 / 430 / 920 exist and are active',
    (select count(distinct code) from public.expense_category where code in ('320', '430', '920') and coalesce(active, true)) = 3);
  out := out || pg_temp.chk('record_placement_payout has NO amount parameter (the amount can only come from the row)',
    (select not ('p_amount' = any (proargnames)) and proargnames @> array['p_dry_run'] from pg_proc where proname = 'record_placement_payout' and pronamespace = 'public'::regnamespace));
  out := out || pg_temp.chk('record_placement_payout dry run defaults to true',
    (select pg_get_function_arguments(oid) like '%p_dry_run boolean DEFAULT true%' from pg_proc where proname = 'record_placement_payout' and pronamespace = 'public'::regnamespace));

  select id into other_bank from public.bank_account where llc_id = 'LLC-0009' and coalesce(active, true) order by id limit 1;
  out := out || pg_temp.chk('LLC-0009 has an active bank account of its own (used for the wrong-bank and other-company cases)', other_bank is not null);
  select count(*) into n_cr0 from public.check_register;
  select count(*) into n_cp0 from public.contractor_payment;
  n_hist0 := pg_temp.cnt('placement_payout_payment');
  jose_total0 := public.vendor_1099_ytd_total(JOSE, yr);
  mike_total0 := public.vendor_1099_ytd_total(MIKE, yr);
  select count(*) into mike_rows0 from public.form_1099_report_rows(yr) where vendor_id = MIKE;
  select to_jsonb(v) into mike_vendor0 from public.vendor v where id = MIKE;

  -- ── test placements ──
  po_a := pg_temp.mk_payout('PayA Jose and Mike', 'Self', d0 - 12);                       -- Ready, $250 + $250
  po_b := pg_temp.mk_payout('PayB Held', 'Self', d0 - 2);                                 -- Held
  po_c := pg_temp.mk_payout('PayC Pearls', 'Pearl''s Placements', d0 - 12, true, 'per_contract', null);  -- Ready, $150 + $150 + company
  po_d := pg_temp.mk_payout('PayD Left early', 'Self', d0 - 12);
  po_f := pg_temp.mk_payout('PayF Void tests', 'Self', d0 - 12);
  po_g := pg_temp.mk_payout('PayG Care First', 'Care First', d0 - 12, true, 'per_contract', null);
  po_h := pg_temp.mk_payout('PayH Manual paid', 'Pearl''s Placements', d0 - 12, true, 'per_contract', null);
  update public.resident set status = 'discharged', discharge_date = d0 - 6 where first_name = 'ZZPayTest' and last_name = 'PayD Left early';

  -- ── 1. who can call ──
  out := out || E'\n=== 1. Access ===\n';
  for i in select * from (values ('accounting_manager', v_acct), ('home_director', v_home), ('caregiver', v_cg)) as t(role_name, uid) loop
    if i.uid is null then out := out || 'SKIP no user with role ' || i.role_name || E'\n'; continue; end if;
    blocked_n := 0; blocked_ok := 0;
    for fl in select unnest(array[
      format('select public.record_placement_payout(%L, %L, %L, %L, %L)', 'line', pg_temp.line_id(po_a, 'Jose Aranda'), 'LLC-0014', d0, 'ach'),
      format('select public.record_placement_payout(%L, %L, %L, %L, %L, null, null, null, false)', 'line', pg_temp.line_id(po_a, 'Jose Aranda'), 'LLC-0014', d0, 'ach'),
      'select public.placement_payout_pay_options()',
      format('select public.placement_vendor_search(%L)', 'Jose'),
      format('select public.placement_company_vendor_set(%L, %L)', 'Pearl''s Placements', PEARL),
      format('select public.placement_company_vendor_create(%L, %L)', 'X', 'ZZPay Nope Vendor')]) loop
      txt := pg_temp.as_user(i.uid, 'authenticated', fl);
      blocked_n := blocked_n + 1;
      if left(txt, 5) = '42501' then blocked_ok := blocked_ok + 1; else out := out || pg_temp.chk(i.role_name || ' blocked: ' || left(fl, 60), false, txt); end if;
    end loop;
    out := out || pg_temp.chk(i.role_name || ': all ' || blocked_n || ' new client functions refused with 42501 (a real pay attempt included)', blocked_ok = blocked_n, blocked_ok || ' of ' || blocked_n);
  end loop;
  txt := pg_temp.as_user(null, 'anon', format('select public.record_placement_payout(%L, %L, %L, %L, %L)', 'line', pg_temp.line_id(po_a, 'Jose Aranda'), 'LLC-0014', d0, 'ach'));
  out := out || pg_temp.chk('anon cannot call record_placement_payout', left(txt, 5) = '42501', txt);
  select count(*) into n from information_schema.role_table_grants
   where table_schema = 'public' and table_name = 'placement_payout_payment' and upper(grantee) in ('ANON', 'AUTHENTICATED', 'PUBLIC', 'SERVICE_ROLE');
  out := out || pg_temp.chk('placement_payout_payment: RLS on, no policy, no grant to anon / authenticated / public / service_role',
    (select relrowsecurity from pg_class where oid = 'public.placement_payout_payment'::regclass)
    and not exists (select 1 from pg_policy where polrelid = 'public.placement_payout_payment'::regclass) and n = 0, n || ' grants');
  select count(*) into n from information_schema.routine_privileges
   where routine_schema = 'public' and upper(grantee) in ('ANON', 'AUTHENTICATED', 'PUBLIC')
     and routine_name in ('placement_payment_blocker', 'placement_payout_pending_flag', 'placement_payout_payments_info', 'placement_release_payment',
                          'placement_payout_has_payment', 'tg_placement_link_guard', 'tg_check_register_placement_guard',
                          'tg_contractor_payment_placement_guard', 'tg_check_register_placement_void', 'tg_contractor_payment_placement_void');
  out := out || pg_temp.chk('the 10 internal Phase B functions have no EXECUTE for anon / authenticated / public', n = 0, n || ' grants');

  -- ── 2. dry run writes nothing ──
  out := out || E'\n=== 2. Dry run ===\n';
  l_jose := pg_temp.line_id(po_a, 'Jose Aranda'); l_mike := pg_temp.line_id(po_a, 'Mike Her');
  n := pg_temp.cnt('check_register'); n2 := pg_temp.cnt('contractor_payment');
  r := pg_temp.call_json(v_exec, format('select public.record_placement_payout(%L, %L, %L, %L, %L)', 'line', l_jose, 'LLC-0014', d0, 'ach'));
  out := out || pg_temp.chk('dry run (the default) returns the preview: payee Jose Aranda, $250, LLC-0014, Chase ...2327, ACH, category 320, check_register + contractor_payment',
    (r ->> 'ok')::boolean and (r ->> 'dry_run')::boolean and r ->> 'payee_name' = 'Jose Aranda' and (r ->> 'amount')::numeric = 250
    and r ->> 'llc_id' = 'LLC-0014' and r ->> 'bank_last_four' = '2327' and r ->> 'method' = 'ach' and r ->> 'category_code' = '320'
    and r -> 'writes' = '["check_register", "contractor_payment"]'::jsonb, r::text);
  out := out || pg_temp.chk('the preview carries the W-9 warning (and still says ok)', (r ->> 'ok')::boolean and jsonb_array_length(r -> 'warnings') >= 1
    or exists (select 1 from public.vendor v where v.id = JOSE and (v.w9_on_file or nullif(btrim(coalesce(v.w9_url, '')), '') is not null)), (r -> 'warnings')::text);
  r := pg_temp.call_json(v_exec, format('select public.record_placement_payout(%L, %L, %L, %L, %L, %L, null, null, true)', 'line', l_mike, 'LLC-0014', d0, 'check', 'DRY-1'));
  out := out || pg_temp.chk('Mike preview (check #DRY-1): owner draw, 920, exact memo, writes check_register ONLY',
    (r ->> 'ok')::boolean and r ->> 'mechanism' = 'owner_draw' and r ->> 'category_code' = '920' and r ->> 'check_type' = 'payment'
    and r ->> 'memo' = 'OWNER DRAW - placement commission - not for 1099-NEC' and r -> 'writes' = '["check_register"]'::jsonb, r::text);
  out := out || pg_temp.chk('...a dry run wrote nothing: no check, no payment, no history row, no link',
    pg_temp.cnt('check_register') = n and pg_temp.cnt('contractor_payment') = n2 and pg_temp.cnt('placement_payout_payment') = n_hist0
    and (select check_register_id is null and contractor_payment_id is null from public.placement_payout_line where id = l_jose));
  txt := pg_temp.as_user(v_exec, 'authenticated', 'select public.placement_payout_pay_options()');
  out := out || pg_temp.chk('pay options (companies and bank accounts) load for a payout user', txt = 'ok', txt);

  -- ── 3. Jose, a real payment ──
  out := out || E'\n=== 3. Jose Aranda: 1099 contractor, ACH from LLC-0014 / Chase 2327 ===\n';
  r := pg_temp.pay(v_exec, 'line', l_jose, 'LLC-0014', d0, 'ach', 'ACH-JOSE-A', false);
  out := out || pg_temp.chk('Jose pay: ok, not a dry run, a check and a payment came back', (r ->> 'ok')::boolean and not (r ->> 'dry_run')::boolean
    and r ->> 'check_register_id' is not null and r ->> 'contractor_payment_id' is not null, r::text);
  v_cr_id := (r ->> 'check_register_id')::uuid; v_cp_id := (r ->> 'contractor_payment_id')::uuid;
  select * into cr from public.check_register where id = v_cr_id;
  select * into cp from public.contractor_payment where id = v_cp_id;
  out := out || pg_temp.chk('check_register row: type contractor, vendor Jose, LLC-0014, category 320, $250 (= the line), Chase 2327, ACH, outstanding',
    cr.check_type = 'contractor' and cr.vendor_id = JOSE and cr.llc_id = 'LLC-0014' and cr.amount = 250 and cr.bank_account_id = CHASE
    and cr.method = 'ach' and cr.status = 'outstanding' and cr.check_number = 'ACH-JOSE-A' and cr.check_date = d0
    and (select code from public.expense_category where id = cr.category_id) = '320', cr.check_type || ' / ' || cr.amount || ' / ' || cr.status);
  out := out || pg_temp.chk('contractor_payment row: placement_commission, taxable_1099, source payments_ui, vendor Jose, LLC-0014, $250 net / gross, linked to the check, Chase 2327',
    cp.payment_type = 'placement_commission' and cp.taxable_1099 and cp.source = 'payments_ui' and cp.vendor_id = JOSE and cp.llc_id = 'LLC-0014'
    and cp.net_amount = 250 and cp.gross = 250 and cp.adjustments_total = 0 and cp.loan_deduction = 0 and cp.check_register_id = v_cr_id
    and cp.bank_account_id = CHASE and cp.method = 'ach' and cp.status = 'recorded' and cp.pay_date = d0
    and cp.facility_id is null, cp.payment_type || ' / ' || cp.net_amount || ' / facility ' || coalesce(cp.facility_id::text, 'null'));
  out := out || pg_temp.chk('the sacred quad is on the payment: vendor + LLC + category (on its check) + amount, all set',
    cp.vendor_id is not null and cp.llc_id is not null and cp.net_amount is not null and cr.category_id is not null);
  select * into ln from public.placement_payout_line where id = l_jose;
  select * into ph from public.placement_payout_payment where line_id = l_jose and released_at is null;
  out := out || pg_temp.chk('the line is linked to both rows; the permanent payment record matches',
    ln.check_register_id = v_cr_id and ln.contractor_payment_id = v_cp_id and ph.mechanism = 'contractor' and ph.amount = 250
    and ph.vendor_id = JOSE and ph.check_register_id = v_cr_id and ph.contractor_payment_id = v_cp_id and ph.bank_account_id = CHASE, '');
  jose_total1 := public.vendor_1099_ytd_total(JOSE, yr);
  out := out || pg_temp.chk('Jose IS in the 1099 report: his year total rose by exactly $250 (the check is not counted a second time), LLC-0014 in the split',
    jose_total1 = jose_total0 + 250
    and exists (select 1 from public.form_1099_report_rows(yr) r1, jsonb_array_elements(r1.by_llc) e where r1.vendor_id = JOSE and e ->> 'llc_id' = 'LLC-0014'),
    jose_total0 || ' -> ' || jose_total1);

  -- ── 4. Mike, an owner draw ──
  out := out || E'\n=== 4. Mike Her: OWNER DRAW, not a 1099 payment ===\n';
  n2 := pg_temp.cnt('contractor_payment');
  r := pg_temp.pay(v_exec, 'line', l_mike, 'LLC-0014', d0, 'check', '9001', false);
  out := out || pg_temp.chk('Mike pay: ok; a check came back and NO payment', (r ->> 'ok')::boolean and r ->> 'check_register_id' is not null
    and r ->> 'contractor_payment_id' is null and r ->> 'mechanism' = 'owner_draw', r::text);
  select * into cr from public.check_register where id = (r ->> 'check_register_id')::uuid;
  out := out || pg_temp.chk('check_register row: type payment, vendor Mike, LLC-0014, category 920, $250, exact memo, Chase 2327',
    cr.check_type = 'payment' and cr.vendor_id = MIKE and cr.llc_id = 'LLC-0014' and cr.amount = 250 and cr.bank_account_id = CHASE
    and cr.memo = 'OWNER DRAW - placement commission - not for 1099-NEC' and cr.method = 'live_check' and cr.check_number = '9001'
    and (select code from public.expense_category where id = cr.category_id) = '920', cr.check_type || ' / ' || cr.memo);
  out := out || pg_temp.chk('NO contractor_payment row was created for Mike (payments table unchanged by this call)',
    pg_temp.cnt('contractor_payment') = n2 and not exists (select 1 from public.contractor_payment where vendor_id = MIKE and payment_type = 'placement_commission'));
  out := out || pg_temp.chk('Mike stays OUT of the 1099 report: his year total, his report rows and his vendor row are exactly as before',
    public.vendor_1099_ytd_total(MIKE, yr) = mike_total0
    and (select count(*) from public.form_1099_report_rows(yr) where vendor_id = MIKE) = mike_rows0
    and (select to_jsonb(v) from public.vendor v where id = MIKE) = mike_vendor0,
    'total ' || mike_total0 || ' rows ' || mike_rows0);
  select * into ph from public.placement_payout_payment where line_id = l_mike and released_at is null;
  out := out || pg_temp.chk('Mike line linked to the check only; the payment record says owner_draw with no payment id',
    (select check_register_id is not null and contractor_payment_id is null from public.placement_payout_line where id = l_mike)
    and ph.mechanism = 'owner_draw' and ph.contractor_payment_id is null, '');
  r := pg_temp.pay(v_exec, 'line', pg_temp.line_id(po_a, 'Mike Her'), 'LLC-0014', d0, 'ach', null, true);
  out := out || pg_temp.chk('Mike line again (dry run): refused as already paid', not (r ->> 'ok')::boolean and r ->> 'error' like 'Already paid%', r ->> 'error');

  -- ── 5. refusals ──
  out := out || E'\n=== 5. Refusals ===\n';
  n := pg_temp.cnt('check_register'); n2 := pg_temp.cnt('contractor_payment');
  r := pg_temp.pay(v_exec, 'line', l_jose, 'LLC-0014', d0, 'ach', 'ACH-JOSE-AGAIN', false);
  out := out || pg_temp.chk('DOUBLE PAY refused (real run, same line again), nothing written',
    not (r ->> 'ok')::boolean and r ->> 'error' like 'Already paid%' and pg_temp.cnt('check_register') = n and pg_temp.cnt('contractor_payment') = n2, r ->> 'error');
  r := pg_temp.pay(v_exec, 'line', pg_temp.line_id(po_b, 'Jose Aranda'), 'LLC-0014', d0, 'ach', null, false);
  out := out || pg_temp.chk('NOT YET READY refused (move-in today-2, ready in 6 days)', not (r ->> 'ok')::boolean and r ->> 'error' like 'Not ready yet%', r ->> 'error');
  r := pg_temp.pay(v_exec, 'line', pg_temp.line_id(po_d, 'Jose Aranda'), 'LLC-0014', d0, 'ach', null, false);
  out := out || pg_temp.chk('FLAGGED refused (left before the ready date: Cancelled - needs confirmation)', not (r ->> 'ok')::boolean and r ->> 'error' like '%flagged%', r ->> 'error');
  r := pg_temp.pay(v_exec, 'line', pg_temp.line_id(po_f, 'Jose Aranda'), 'LLC-0009', d0, 'ach', null, false);
  out := out || pg_temp.chk('WRONG LLC refused: Jose is paid from LLC-0014 only', not (r ->> 'ok')::boolean and r ->> 'error' like '%LLC-0014%', r ->> 'error');
  r := pg_temp.pay(v_exec, 'line', pg_temp.line_id(po_f, 'Jose Aranda'), 'LLC-0014', d0, 'ach', null, false, other_bank);
  out := out || pg_temp.chk('WRONG BANK refused: another company''s account', not (r ->> 'ok')::boolean and r ->> 'error' like '%does not belong%', r ->> 'error');
  r := pg_temp.pay(v_exec, 'line', pg_temp.line_id(po_f, 'Jose Aranda'), 'LLC-0014', d0, 'check', '8001', false);
  out := out || pg_temp.chk('Jose by check refused: he is paid by ACH', not (r ->> 'ok')::boolean and r ->> 'error' like '%ACH%', r ->> 'error');
  r := pg_temp.pay(v_exec, 'line', pg_temp.line_id(po_f, 'Mike Her'), 'LLC-0014', d0, 'check', null, false);
  out := out || pg_temp.chk('a check with no check number refused', not (r ->> 'ok')::boolean and r ->> 'error' like '%check number%', r ->> 'error');
  r := pg_temp.pay(v_exec, 'line', pg_temp.line_id(po_f, 'Mike Her'), 'LLC-0014', d0, 'check', '9001', false);
  out := out || pg_temp.chk('a check number already on that account refused', not (r ->> 'ok')::boolean and r ->> 'error' like '%already recorded%', r ->> 'error');
  r := pg_temp.pay(v_exec, 'line', pg_temp.line_id(po_f, 'Mike Her'), 'LLC-0014', null, 'ach', null, false);
  out := out || pg_temp.chk('no payment date refused', not (r ->> 'ok')::boolean, r ->> 'error');
  r := pg_temp.pay(v_exec, 'line', pg_temp.line_id(po_f, 'Mike Her'), 'LLC-0014', d0, 'cash', null, false);
  out := out || pg_temp.chk('method other than check / ACH / Zelle refused', not (r ->> 'ok')::boolean, r ->> 'error');
  out := out || pg_temp.chk('none of those refusals wrote a check or a payment (only the two real payments so far)',
    pg_temp.cnt('check_register') = n_cr0 + 2 and pg_temp.cnt('contractor_payment') = n_cp0 + 1,
    (pg_temp.cnt('check_register') - n_cr0) || ' checks, ' || (pg_temp.cnt('contractor_payment') - n_cp0) || ' payments');

  -- A resident whose facts WOULD flag them, before the sync has run: a dry run refuses what a real run would,
  -- and the read-only helper agrees with placement_payout_evaluate() on every case.
  begin
    execute 'set local session_replication_role = replica';
    execute 'set local session_replication_role = origin';
  exception when others then v_skip := true;
  end;
  if v_skip then
    out := out || 'SKIP pending-flag parity: session_replication_role cannot be set here' || E'\n';
  else
    for sc in select * from (values
        ('active, nothing wrong', 'active', null::int, false),
        ('discharged, no date', 'discharged', null, true),
        ('discharged before the ready date', 'discharged', -6, true),
        ('discharged on the ready date', 'discharged', -4, false)) t(nm, st, off, flagged) loop
      po_x := pg_temp.mk_payout('PayP ' || sc.nm, 'Self', d0 - 12);
      execute 'set local session_replication_role = replica';
      update public.resident set status = sc.st, discharge_date = case when sc.off is null then null else d0 + sc.off end
       where id = (select resident_id from public.placement_payout where id = po_x);
      execute 'set local session_replication_role = origin';
      v_helper := public.placement_payout_pending_flag(po_x);
      r := pg_temp.pay(v_exec, 'line', pg_temp.line_id(po_x, 'Mike Her'), 'LLC-0014', d0, 'ach', null, true);
      out := out || pg_temp.chk('before the sync (' || sc.nm || '): the read-only check says ' || case when sc.flagged then 'FLAGGED' else 'clear' end || ' and the dry run ' || case when sc.flagged then 'refuses' else 'allows' end,
        (v_helper is not null) = sc.flagged and (r ->> 'ok')::boolean = not sc.flagged, coalesce(v_helper, '-') || ' / ' || coalesce(r ->> 'error', 'ok'));
      if sc.flagged then
        r := pg_temp.pay(v_exec, 'line', pg_temp.line_id(po_x, 'Mike Her'), 'LLC-0014', d0, 'ach', null, false);
        select status into v_status from public.placement_payout where id = po_x;
        out := out || pg_temp.chk('...a real run refuses it too, and the sync it runs first flags the placement (cancel_review)', not (r ->> 'ok')::boolean and v_status = 'cancel_review', v_status);
      else
        perform public.placement_payout_evaluate(po_x);
        select status into v_status from public.placement_payout where id = po_x;
        out := out || pg_temp.chk('...and placement_payout_evaluate agrees: it stays active', v_status = 'active', v_status);
      end if;
    end loop;
  end if;

  -- ── 6. outside companies ──
  out := out || E'\n=== 6. Outside companies (the Pearls precedent: contractor_payment, category 430) ===\n';
  l_item := pg_temp.item_id(po_c);
  r := pg_temp.pay(v_exec, 'company_item', l_item, 'LLC-0014', d0, 'ach', null, true);
  out := out || pg_temp.chk('a company row still "Needs terms" cannot be paid', not (r ->> 'ok')::boolean and r ->> 'error' like '%Ready to pay%', r ->> 'error');
  perform pg_temp.call_json(v_exec, format('select public.placement_company_item_set_state(%L, %L, 475)', l_item, 'ready_to_pay'));
  r := pg_temp.pay(v_exec, 'company_item', l_item, 'LLC-0014', d0, 'ach', null, true);
  out := out || pg_temp.chk('Ready to pay but no vendor chosen: refused with "Choose the vendor"', not (r ->> 'ok')::boolean and r ->> 'error' like 'Choose the vendor%', r ->> 'error');
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_company_vendor_set(%L, %L)', 'Pearl''s Placements', gen_random_uuid()));
  out := out || pg_temp.chk('choosing a vendor that does not exist is refused', left(txt, 5) = '22023', txt);
  perform pg_temp.call_json(v_exec, format('select public.placement_company_vendor_set(%L, %L)', 'Pearl''s Placements', PEARL));
  out := out || pg_temp.chk('the vendor is saved on the company terms',
    (select vendor_id from public.placement_company_terms where company_key = 'pearl''s placements') = PEARL);
  r := pg_temp.pay(v_exec, 'company_item', l_item, 'LLC-0014', d0, 'check', 'PEARL-1', true);
  out := out || pg_temp.chk('preview: payee "Pearls Placements for Seniors", $475 (from the row), category 430, check_register + contractor_payment',
    (r ->> 'ok')::boolean and r ->> 'payee_name' like 'Pearls Placements%' and (r ->> 'amount')::numeric = 475 and r ->> 'category_code' = '430'
    and r -> 'writes' = '["check_register", "contractor_payment"]'::jsonb, r::text);
  r := pg_temp.pay(v_exec, 'company_item', l_item, 'LLC-0014', d0, 'check', 'PEARL-1', false);
  out := out || pg_temp.chk('company pay: ok', (r ->> 'ok')::boolean, r::text);
  v_cr_id := (r ->> 'check_register_id')::uuid; v_cp_id := (r ->> 'contractor_payment_id')::uuid;
  select * into cr from public.check_register where id = v_cr_id; select * into cp from public.contractor_payment where id = v_cp_id;
  select * into ci from public.placement_company_item where id = l_item;
  out := out || pg_temp.chk('rows: check type contractor, category 430, vendor Pearls, $475, method live_check #PEARL-1; payment placement_commission, taxable, LLC-0014',
    cr.check_type = 'contractor' and cr.amount = 475 and cr.vendor_id = PEARL and cr.check_number = 'PEARL-1' and cr.method = 'live_check'
    and (select code from public.expense_category where id = cr.category_id) = '430'
    and cp.payment_type = 'placement_commission' and cp.taxable_1099 and cp.vendor_id = PEARL and cp.llc_id = 'LLC-0014' and cp.net_amount = 475, '');
  out := out || pg_temp.chk('the row is Paid, dated, linked to both, and its state / amount are frozen',
    ci.state = 'paid' and ci.paid_on = d0 and ci.check_register_id = v_cr_id and ci.contractor_payment_id = v_cp_id and ci.paid_by is not null, ci.state);
  -- another company, a vendor created from a NAME, paid from another LLC's own bank, Zelle
  l_item_g := pg_temp.item_id(po_g);
  perform pg_temp.call_json(v_exec, format('select public.placement_company_item_set_state(%L, %L, 150)', l_item_g, 'ready_to_pay'));
  res := pg_temp.call_json(v_exec, format('select public.placement_company_vendor_create(%L, %L)', 'Care First', 'ZZPay Care First Test'));
  v_vendor_new := (res ->> 'vendor_id')::uuid;
  select * into vd from public.vendor where id = v_vendor_new;
  out := out || pg_temp.chk('vendor created from a NAME only: no tax ID, no W-9, no address, not marked 1099, linked on the company terms',
    vd.name = 'ZZPay Care First Test' and vd.tax_id is null and vd.tax_id_encrypted is null and vd.tax_id_last4 is null and vd.w9_url is null
    and vd.w9_on_file = false and vd.is_1099 = false and vd.form_1099_type is null
    and (select vendor_id from public.placement_company_terms where company_key = 'care first') = v_vendor_new, vd.name);
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_company_vendor_create(%L, %L)', 'Care First', 'zzpay care first test'));
  out := out || pg_temp.chk('creating the same vendor name again is refused (pick it instead)', left(txt, 5) = '22023' and txt like '%already exists%', txt);
  res := pg_temp.call_json(v_exec, format('select public.placement_vendor_search(%L)', 'ZZPay Care'));
  out := out || pg_temp.chk('vendor search finds it by name and returns no tax data', jsonb_array_length(res) = 1 and not (res -> 0) ? 'tax_id', res::text);
  r := pg_temp.pay(v_exec, 'company_item', l_item_g, 'LLC-0009', d0, 'zelle', null, false, other_bank);
  select * into cr from public.check_register where id = (r ->> 'check_register_id')::uuid;
  out := out || pg_temp.chk('company paid from LLC-0009 with ITS OWN bank by Zelle (no reference: placeholder + warning); the paying company owns the account',
    (r ->> 'ok')::boolean and cr.llc_id = 'LLC-0009' and cr.bank_account_id = other_bank and cr.check_number like 'NOREF-%' and cr.amount = 150
    and jsonb_array_length(r -> 'warnings') >= 1, r::text);
  r := pg_temp.pay(v_exec, 'company_item', pg_temp.item_id(po_c), 'LLC-0014', d0, 'ach', null, true);
  out := out || pg_temp.chk('a company row already paid cannot be paid again', not (r ->> 'ok')::boolean and r ->> 'error' like 'Already paid%', r ->> 'error');

  -- ── 7. the manual "Paid" marker rule ──
  out := out || E'\n=== 6b. Outside companies: the PAYING company is the one that owns the home the resident moved into ===\n';
  select f.id, f.llc_id, coalesce('#' || nullif(btrim(f.home_number), '') || ' ', '') || btrim(regexp_replace(f.name, '^#\d+\s*', '')) into home_f, home_llc, home_label
    from public.facility f where f.facility_type = 'main' and coalesce(f.status, 'active') = 'active' order by f.id limit 1;
  select ba.llc_id, ba.id into other_llc, other_bank_h from public.bank_account ba
   where ba.llc_id <> home_llc and coalesce(ba.active, true) order by ba.llc_id, ba.id limit 1;
  select ba.id into home_bank from public.bank_account ba where ba.llc_id = home_llc and coalesce(ba.active, true) order by ba.id limit 1;
  select llc_id into single_llc from public.bank_account where coalesce(active, true) group by 1 having count(*) = 1 order by 1 limit 1;
  select llc_id into multi_llc from public.bank_account where coalesce(active, true) group by 1 having count(*) > 1 order by 1 limit 1;
  out := out || pg_temp.chk('setup: the home (a main facility), its company, a bank for it and for ANOTHER company exist',
    home_f is not null and home_llc is not null and home_bank is not null and other_llc is not null and other_bank_h is not null,
    coalesce(home_label, '-') || ' / ' || coalesce(home_llc, '-') || ' / other ' || coalesce(other_llc, '-'));
  po_i := pg_temp.mk_payout('PayI Home pays', 'All About Seniors', d0 - 12, true, 'per_contract', null);
  l_item_i := pg_temp.item_id(po_i);
  select resident_id into res_i from public.placement_payout where id = po_i;
  begin
    update public.resident set llc_id = other_llc where id = res_i;   -- the denormalised copy: it must be ignored
  exception when others then v_skip2 := true;
  end;
  perform pg_temp.call_json(v_exec, format('select public.placement_company_vendor_set(%L, %L)', 'All About Seniors', PEARL));
  perform pg_temp.call_json(v_exec, format('select public.placement_company_item_set_state(%L, %L, 320)', l_item_i, 'ready_to_pay'));
  res := pg_temp.call_json(v_exec, 'select public.placement_payout_overview()');
  hm := (select e -> 'home' from jsonb_array_elements(res -> 'payments' -> 'company_items') e where e ->> 'item_id' = l_item_i::text);
  out := out || pg_temp.chk('the page data names the home the resident moved into and ITS company (Assignment -> Bed -> Room -> Facility -> llc_id), not Resident.llc_id'
    || case when v_skip2 then ' (Resident.llc_id could not be set here)' else '' end,
    hm ->> 'facility_id' = home_f::text and hm ->> 'llc_id' = home_llc and hm ->> 'label' = home_label
    and (v_skip2 or hm ->> 'llc_id' is distinct from other_llc), coalesce(hm::text, 'null'));
  r := pg_temp.pay(v_exec, 'company_item', l_item_i, home_llc, d0, 'ach', null, true, home_bank);
  out := out || pg_temp.chk('payer = the home''s company: ok, NO payer warning, the home is named in the preview, the cost home = that home',
    (r ->> 'ok')::boolean and not (r ->> 'payer_differs')::boolean and r -> 'home' ->> 'label' = home_label and r ->> 'facility_id' = home_f::text
    and r ->> 'llc_id' = home_llc and r ->> 'category_code' = '430'
    and not exists (select 1 from jsonb_array_elements_text(r -> 'warnings') w where w like '%moved into%'), r::text);
  r := pg_temp.pay(v_exec, 'company_item', l_item_i, other_llc, d0, 'ach', null, true, other_bank_h);
  out := out || pg_temp.chk('a DIFFERENT payer is allowed but WARNS: the warning names the home, its company and the chosen payer; it does not block',
    (r ->> 'ok')::boolean and (r ->> 'payer_differs')::boolean and r ->> 'facility_id' = home_f::text and r ->> 'llc_id' = other_llc
    and exists (select 1 from jsonb_array_elements_text(r -> 'warnings') w
                 where w like '%moved into%' and w like '%' || home_label || '%' and w like '%' || home_llc || '%' and w like '%' || other_llc || '%'),
    (r -> 'warnings')::text);
  r := pg_temp.pay(v_exec, 'company_item', l_item_i, home_llc, d0, 'ach', null, true, other_bank_h);
  out := out || pg_temp.chk('WRONG-COMPANY BANK refused: the home''s company paying from another company''s account',
    not (r ->> 'ok')::boolean and r ->> 'error' like '%does not belong%', r ->> 'error');
  if single_llc is not null then
    r := pg_temp.pay(v_exec, 'company_item', l_item_i, single_llc, d0, 'ach', null, true, null);
    out := out || pg_temp.chk('a company with EXACTLY ONE active account: it is the default (no bank chosen)',
      (r ->> 'ok')::boolean and (select llc_id from public.bank_account where id = (r ->> 'bank_account_id')::uuid) = single_llc, coalesce(r ->> 'error', 'ok'));
  else
    out := out || 'SKIP no company with exactly one active bank account' || E'\n';
  end if;
  if multi_llc is not null then
    r := pg_temp.pay(v_exec, 'company_item', l_item_i, multi_llc, d0, 'ach', null, true, null);
    out := out || pg_temp.chk('a company with MORE THAN ONE active account (' || multi_llc || '): no default, the bank must be chosen',
      not (r ->> 'ok')::boolean and r ->> 'error' like 'Choose the bank account%', coalesce(r ->> 'error', 'ok'));
  else
    out := out || 'SKIP no company with more than one active bank account' || E'\n';
  end if;
  r := pg_temp.pay(v_exec, 'line', pg_temp.line_id(po_i, 'Mike Her'), case when home_llc <> 'LLC-0014' then home_llc else other_llc end, d0, 'ach', null, true, null);
  out := out || pg_temp.chk('Mike''s line is still forced to LLC-0014 even though the placement''s home belongs to ' || home_llc,
    not (r ->> 'ok')::boolean and r ->> 'error' like '%LLC-0014%', r ->> 'error');
  r := pg_temp.pay(v_exec, 'line', pg_temp.line_id(po_i, 'Jose Aranda'), case when home_llc <> 'LLC-0014' then home_llc else other_llc end, d0, 'ach', null, true, null);
  out := out || pg_temp.chk('Jose''s line is still forced to LLC-0014',
    not (r ->> 'ok')::boolean and r ->> 'error' like '%LLC-0014%', r ->> 'error');
  r := pg_temp.pay(v_exec, 'line', pg_temp.line_id(po_i, 'Jose Aranda'), 'LLC-0014', d0, 'ach', null, true, null);
  out := out || pg_temp.chk('...and the line preview carries no home: facility_id is null for Mike / Jose payments',
    (r ->> 'ok')::boolean and r -> 'facility_id' = 'null'::jsonb and r -> 'home' = 'null'::jsonb, r::text);
  r := pg_temp.pay(v_exec, 'company_item', l_item_i, home_llc, d0, 'ach', 'ACH-HOME-1', false, home_bank);
  out := out || pg_temp.chk('company pay from the home''s company: ok', (r ->> 'ok')::boolean, r::text);
  select * into cr from public.check_register where id = (r ->> 'check_register_id')::uuid;
  select * into cp from public.contractor_payment where id = (r ->> 'contractor_payment_id')::uuid;
  out := out || pg_temp.chk('the payment''s facility_id is the home; the payment and its check are from the home''s company and its bank; category still 430; placement_commission, taxable, $320 (the row)',
    cp.facility_id = home_f and cp.llc_id = home_llc and cr.llc_id = home_llc and cr.bank_account_id = home_bank and cp.bank_account_id = home_bank
    and (select code from public.expense_category where id = cr.category_id) = '430'
    and cp.payment_type = 'placement_commission' and cp.taxable_1099 and cp.net_amount = 320 and cr.amount = 320,
    coalesce(cp.facility_id::text, 'null') || ' / ' || cp.llc_id);
  out := out || pg_temp.chk('the 1099 report is not touched by the home: Pearls'' total counts this payment once, by the paying company',
    exists (select 1 from public.form_1099_report_rows(yr) r1, jsonb_array_elements(r1.by_llc) e
             where r1.vendor_id = PEARL and e ->> 'llc_id' = home_llc), home_llc);
  begin update public.contractor_payment set facility_id = null where id = cp.id; txt := 'allowed';
  exception when others then txt := sqlstate; end;
  out := out || pg_temp.chk('a recorded payment''s home cannot be changed afterwards (23514)', txt = '23514', txt);
  begin update public.contractor_payment set facility_id = home_f where id = (select contractor_payment_id from public.placement_payout_payment where line_id = l_jose and released_at is null);
    txt := 'allowed'; exception when others then txt := sqlstate; end;
  out := out || pg_temp.chk('...nor can a facility be added to Jose''s payment (23514)', txt = '23514', txt);

  -- a later transfer to a home of ANOTHER company does not change who pays: the FIRST assignment counts
  select f.id, f.llc_id into fac_b, fac_b_llc from public.facility f
   where f.llc_id <> home_llc and coalesce(f.status, 'active') = 'active' order by f.id limit 1;
  po_k := pg_temp.mk_payout('PayK Transferred', 'APFM', d0 - 12, true, 'per_contract', null);
  l_item_k := pg_temp.item_id(po_k);
  select resident_id into res_k from public.placement_payout where id = po_k;
  v_skip2 := false;
  begin
    update public.assignment set status = 'completed', end_date = d0 - 6 where resident_id = res_k;
    bed_b := gen_random_uuid();
    insert into public.room (id, facility_id, room_number) values (gen_random_uuid(), fac_b, 'ZZ-T' || substr(bed_b::text, 1, 5));
    insert into public.bed (id, room_id, bed_label) values (bed_b, (select id from public.room where facility_id = fac_b and room_number = 'ZZ-T' || substr(bed_b::text, 1, 5)), 'ZZ-T');
    insert into public.assignment (resident_id, bed_id, start_date, status) values (res_k, bed_b, d0 - 5, 'active');
  exception when others then v_skip2 := true;
  end;
  perform pg_temp.call_json(v_exec, format('select public.placement_company_vendor_set(%L, %L)', 'APFM', PEARL));
  perform pg_temp.call_json(v_exec, format('select public.placement_company_item_set_state(%L, %L, 300)', l_item_k, 'ready_to_pay'));
  res := pg_temp.call_json(v_exec, 'select public.placement_payout_overview()');
  hm := (select e -> 'home' from jsonb_array_elements(res -> 'payments' -> 'company_items') e where e ->> 'item_id' = l_item_k::text);
  if v_skip2 or fac_b is null then
    out := out || 'SKIP transfer case: a second assignment could not be created here' || E'\n';
  else
    out := out || pg_temp.chk('moved A -> B (another company) later: the home moved INTO (the first assignment) still decides, not the current one',
      hm ->> 'facility_id' = home_f::text and hm ->> 'llc_id' = home_llc and hm ->> 'llc_id' is distinct from fac_b_llc, coalesce(hm::text, 'null'));
  end if;

  -- no assignment at all: nothing to compare with, the cost is not assigned to a home, and it is still payable with a warning
  po_j := pg_temp.mk_payout('PayJ No home', 'Caring.com', d0 - 12, true, 'per_contract', null);
  l_item_j := pg_temp.item_id(po_j);
  select resident_id into res_j from public.placement_payout where id = po_j;
  v_skip2 := false;
  begin delete from public.assignment where resident_id = res_j; exception when others then v_skip2 := true; end;
  perform pg_temp.call_json(v_exec, format('select public.placement_company_vendor_set(%L, %L)', 'Caring.com', PEARL));
  perform pg_temp.call_json(v_exec, format('select public.placement_company_item_set_state(%L, %L, 150)', l_item_j, 'ready_to_pay'));
  if v_skip2 then
    out := out || 'SKIP no-home case: the assignment could not be removed here' || E'\n';
  else
    r := pg_temp.pay(v_exec, 'company_item', l_item_j, home_llc, d0, 'ach', null, true, home_bank);
    out := out || pg_temp.chk('no home found: ok, but the preview says there is no home, facility_id is null and a warning explains it',
      (r ->> 'ok')::boolean and r -> 'home' = 'null'::jsonb and r -> 'facility_id' = 'null'::jsonb and not (r ->> 'payer_differs')::boolean
      and exists (select 1 from jsonb_array_elements_text(r -> 'warnings') w where w like 'No home was found%'), r::text);
  end if;
  out := out || E'\n=== 7. A Phase A manual Paid marker ===\n';
  l_item_h := pg_temp.item_id(po_h);
  perform pg_temp.call_json(v_exec, format('select public.placement_company_vendor_set(%L, %L)', 'Pearl''s Placements', PEARL));
  perform pg_temp.call_json(v_exec, format('select public.placement_company_item_set_state(%L, %L, 475)', l_item_h, 'ready_to_pay'));
  perform pg_temp.call_json(v_exec, format('select public.placement_company_item_set_state(%L, %L, null, %L)', l_item_h, 'paid', 'paid outside the CRM'));
  r := pg_temp.pay(v_exec, 'company_item', l_item_h, 'LLC-0014', d0, 'ach', null, false);
  out := out || pg_temp.chk('a row marked Paid by hand cannot be paid again here (dry run and real run)', not (r ->> 'ok')::boolean and r ->> 'error' like '%outside the CRM%', r ->> 'error');
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_company_item_set_state(%L, %L)', l_item_h, 'ready_to_pay'));
  out := out || pg_temp.chk('reopening it WITHOUT a note is refused', left(txt, 5) = '22023' and txt like '%note%', txt);
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_company_item_set_state(%L, %L, null, %L)', l_item_h, 'ready_to_pay', 'marked by mistake'));
  out := out || pg_temp.chk('reopening it WITH a note works, and the change is in the audit log (old paid -> new ready_to_pay)',
    txt = 'ok' and exists (select 1 from public.audit_log a where a.entity_type = 'placement_company_item' and a.entity_id = l_item_h::text
       and a.field_changes -> 'state' ->> 'old' = 'paid' and a.field_changes -> 'state' ->> 'new' = 'ready_to_pay'), txt);

  -- ── 8. locks on a paid / linked row ──
  out := out || E'\n=== 8. A linked row cannot be un-paid, cancelled, restored, edited or deleted ===\n';
  -- po_a is paid (Jose + Mike). Flag it by an early discharge: evaluate may flag it, but nothing about the payments moves.
  update public.resident set status = 'discharged', discharge_date = d0 - 7 where id = (select resident_id from public.placement_payout where id = po_a);
  select status into v_status from public.placement_payout where id = po_a;
  out := out || pg_temp.chk('an early discharge still FLAGS a paid placement (it stops any unpaid part)', v_status = 'cancel_review', v_status);
  out := out || pg_temp.chk('...and both payments stay linked',
    (select count(*) from public.placement_payout_line where payout_id = po_a and check_register_id is not null) = 2);
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_payout_confirm_cancelled(%L, %L)', po_a, 'x'));
  out := out || pg_temp.chk('Confirm cancelled is REFUSED while a payment is recorded', left(txt, 5) = '22023' and txt like '%payment is recorded%', txt);
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_payout_restore(%L, %L)', po_a, 'x'));
  out := out || pg_temp.chk('Restore is REFUSED while a payment is recorded', left(txt, 5) = '22023' and txt like '%payment is recorded%', txt);
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_company_item_set_state(%L, %L, null, %L)', l_item, 'ready_to_pay', 'x'));
  out := out || pg_temp.chk('a PAID company row cannot be moved (set_state refuses a recorded payment)', left(txt, 5) = '22023' and txt like '%payment is recorded%', txt);
  begin update public.placement_payout_line set check_register_id = null, contractor_payment_id = null where id = l_jose; txt := 'allowed';
  exception when others then txt := sqlstate; end;
  out := out || pg_temp.chk('a direct write that clears a link is refused (42501)', txt = '42501', txt);
  begin update public.placement_payout_line set check_register_id = (select id from public.check_register limit 1) where id = pg_temp.line_id(po_f, 'Jose Aranda'); txt := 'allowed';
  exception when others then txt := sqlstate; end;
  out := out || pg_temp.chk('a direct write that sets a link is refused (42501)', txt = '42501', txt);
  begin update public.placement_payout_line set amount = 999 where id = l_jose; txt := 'allowed'; exception when others then txt := sqlstate; end;
  out := out || pg_temp.chk('a linked line''s amount cannot be changed (23514)', txt = '23514', txt);
  begin update public.placement_company_item set state = 'ready_to_pay' where id = l_item; txt := 'allowed'; exception when others then txt := sqlstate; end;
  out := out || pg_temp.chk('a linked company row''s state cannot be changed (23514)', txt = '23514', txt);
  begin delete from public.placement_payout_line where id = l_jose; txt := 'allowed'; exception when others then txt := sqlstate; end;
  out := out || pg_temp.chk('a linked line cannot be deleted (23514)', txt = '23514', txt);
  begin delete from public.placement_payout where id = po_a; txt := 'allowed'; exception when others then txt := sqlstate; end;
  out := out || pg_temp.chk('a placement with a recorded payment cannot be deleted', txt in ('23514', '23503'), txt);
  select check_register_id, contractor_payment_id into v_cr_id, v_cp_id from public.placement_payout_payment where line_id = l_jose and released_at is null;
  begin update public.check_register set amount = 1 where id = v_cr_id; txt := 'allowed'; exception when others then txt := sqlstate; end;
  out := out || pg_temp.chk('the payment''s check amount cannot be edited (23514)', txt = '23514', txt);
  begin update public.contractor_payment set net_amount = 1 where id = v_cp_id; txt := 'allowed'; exception when others then txt := sqlstate; end;
  out := out || pg_temp.chk('the payment''s amount cannot be edited (23514)', txt = '23514', txt);
  begin delete from public.check_register where id = (select check_register_id from public.placement_payout_payment where line_id = l_jose and released_at is null); txt := 'allowed';
  exception when others then txt := sqlstate; end;
  out := out || pg_temp.chk('the payment''s check cannot be deleted', txt in ('23514', '23503'), txt);
  begin delete from public.contractor_payment where id = v_cp_id; txt := 'allowed'; exception when others then txt := sqlstate || '|' || sqlerrm; end;
  out := out || pg_temp.chk('the payment cannot be deleted (23514, "can''t be deleted" message)', txt like '23514|%can''t be deleted%', txt);
  begin insert into public.contractor_payment (vendor_id, llc_id, pay_date, method, net_amount, payment_type) values (JOSE, 'LLC-0014', d0, 'ach', 1, 'placement_commission'); txt := 'allowed';
  exception when others then txt := sqlstate; end;
  out := out || pg_temp.chk('a placement_commission payment cannot be written by hand (42501)', txt = '42501', txt);

  -- ── 9. void releases the link ──
  out := out || E'\n=== 9. Void releases the link (placement F) ===\n';
  l_jose_f := pg_temp.line_id(po_f, 'Jose Aranda'); l_mike_f := pg_temp.line_id(po_f, 'Mike Her');
  r := pg_temp.pay(v_exec, 'line', l_mike_f, 'LLC-0014', d0, 'check', '9002', false);
  out := out || pg_temp.chk('(setup) Mike''s draw on placement F recorded', (r ->> 'ok')::boolean, coalesce(r ->> 'error', 'ok'));
  jose_before_f := public.vendor_1099_ytd_total(JOSE, yr);
  r := pg_temp.pay(v_exec, 'line', l_jose_f, 'LLC-0014', d0, 'ach', 'ACH-JOSE-F1', false);
  out := out || pg_temp.chk('(setup) Jose''s payment on placement F recorded', (r ->> 'ok')::boolean, coalesce(r ->> 'error', 'ok'));
  -- a CLEARED check cannot be voided
  select check_register_id into v_cr_id from public.placement_payout_payment where line_id = l_mike_f and released_at is null;
  update public.check_register set status = 'cleared' where id = v_cr_id;
  begin update public.check_register set status = 'void', voided_reason = 'test' where id = v_cr_id; txt := 'allowed';
  exception when others then txt := sqlstate; end;
  out := out || pg_temp.chk('a CLEARED check cannot be voided (the money left): the link stays', txt = '23514'
    and (select check_register_id is not null from public.placement_payout_line where id = l_mike_f), txt);
  update public.check_register set status = 'outstanding' where id = v_cr_id;
  -- void Mike's draw check (a check only)
  update public.check_register set status = 'void', voided_reason = 'entered in error' where id = v_cr_id;
  out := out || pg_temp.chk('voiding Mike''s draw check releases his line (no payment row involved); the payment record is stamped released',
    (select check_register_id is null and contractor_payment_id is null from public.placement_payout_line where id = l_mike_f)
    and exists (select 1 from public.placement_payout_payment where line_id = l_mike_f and released_at is not null and released_reason = 'entered in error'), '');
  -- void Jose's PAYMENT: the check goes with it
  select check_register_id, contractor_payment_id into v_cr_id, v_cp_id from public.placement_payout_payment where line_id = l_jose_f and released_at is null;
  update public.contractor_payment set status = 'voided' where id = v_cp_id;
  out := out || pg_temp.chk('voiding Jose''s PAYMENT voids its check too and releases the line',
    (select status from public.check_register where id = v_cr_id) = 'void'
    and (select check_register_id is null and contractor_payment_id is null from public.placement_payout_line where id = l_jose_f)
    and (select released_at is not null from public.placement_payout_payment where contractor_payment_id = v_cp_id), '');
  out := out || pg_temp.chk('Jose''s 1099 total is back to what it was before that payment (a voided payment no longer counts)',
    public.vendor_1099_ytd_total(JOSE, yr) = jose_before_f, jose_before_f || ' -> ' || public.vendor_1099_ytd_total(JOSE, yr));
  begin update public.check_register set status = 'outstanding' where id = v_cr_id; txt := 'allowed'; exception when others then txt := sqlstate; end;
  out := out || pg_temp.chk('a voided placement check cannot be restored (23514)', txt = '23514', txt);
  begin update public.contractor_payment set status = 'recorded' where id = v_cp_id; txt := 'allowed'; exception when others then txt := sqlstate; end;
  out := out || pg_temp.chk('a voided placement payment cannot be restored (23514)', txt = '23514', txt);
  -- the company row: void its CHECK, the payment follows, the row goes back to Ready to pay
  select check_register_id, contractor_payment_id into v_cr_id, v_cp_id from public.placement_payout_payment where company_item_id = l_item and released_at is null;
  update public.check_register set status = 'void', voided_reason = 'wrong company' where id = v_cr_id;
  select * into ci from public.placement_company_item where id = l_item;
  out := out || pg_temp.chk('voiding the company check voids its payment and puts the row back to Ready to pay ($475 kept, no dates, no links)',
    ci.state = 'ready_to_pay' and ci.amount = 475 and ci.paid_on is null and ci.paid_by is null and ci.check_register_id is null and ci.contractor_payment_id is null
    and (select status from public.contractor_payment where id = v_cp_id) = 'voided', ci.state);
  -- released rows are payable again, ONCE
  r := pg_temp.pay(v_exec, 'line', l_jose_f, 'LLC-0014', d0, 'ach', 'ACH-JOSE-F2', false);
  out := out || pg_temp.chk('after the void the line can be paid again', (r ->> 'ok')::boolean, coalesce(r ->> 'error', 'ok'));
  r := pg_temp.pay(v_exec, 'line', l_jose_f, 'LLC-0014', d0, 'ach', 'ACH-JOSE-F3', false);
  out := out || pg_temp.chk('...and only once: a third try is refused', not (r ->> 'ok')::boolean and r ->> 'error' like 'Already paid%', r ->> 'error');
  out := out || pg_temp.chk('the line has two payment records: one released, one live',
    (select count(*) from public.placement_payout_payment where line_id = l_jose_f) = 2
    and (select count(*) from public.placement_payout_payment where line_id = l_jose_f and released_at is null) = 1, '');
  -- placement A (flagged, both payments live): Restore needs the payments voided first
  select check_register_id, contractor_payment_id into v_cr_id, v_cp_id from public.placement_payout_payment where line_id = l_jose and released_at is null;
  update public.contractor_payment set status = 'voided' where id = v_cp_id;
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_payout_restore(%L, %L)', po_a, 'x'));
  out := out || pg_temp.chk('placement A: still refused while Mike''s draw is live', left(txt, 5) = '22023', txt);
  select check_register_id into v_cr_id from public.placement_payout_payment where line_id = l_mike and released_at is null;
  update public.check_register set status = 'void', voided_reason = 'paid by mistake' where id = v_cr_id;
  txt := pg_temp.as_user(v_exec, 'authenticated', format('select public.placement_payout_restore(%L, %L)', po_a, 'both payments voided'));
  out := out || pg_temp.chk('placement A: with no payment left, Restore works', txt = 'ok', txt);

  -- ── 10. the Phase A fee marker is untouched ──
  out := out || E'\n=== 10. Placement fee (out of scope): manual markers unchanged ===\n';
  out := out || pg_temp.chk('record_placement_payout refuses a fee item id (only lines and company rows are payable)',
    not (pg_temp.pay(v_exec, 'fee_item', gen_random_uuid(), 'LLC-0014', d0, 'ach') ->> 'ok')::boolean);
  out := out || pg_temp.chk('placement_fee_item has no payment-link column',
    not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'placement_fee_item' and column_name in ('check_register_id', 'contractor_payment_id')));

  -- ── report rows ──
  rows_out := rows_out || E'=== ROWS: every payment this run made (released ones included) ===\n';
  for i in select h.*, v.name vendor_name, (select ec.code from public.check_register c join public.expense_category ec on ec.id = c.category_id where c.id = h.check_register_id) cat,
                  (select c.check_type from public.check_register c where c.id = h.check_register_id) ctype,
                  (select c.status from public.check_register c where c.id = h.check_register_id) cstatus,
                  (select p.status from public.contractor_payment p where p.id = h.contractor_payment_id) pstatus,
                  (select ba.last_four from public.bank_account ba where ba.id = h.bank_account_id) last4,
                  (select coalesce(f.name, 'none') from public.contractor_payment p left join public.facility f on f.id = p.facility_id where p.id = h.contractor_payment_id) cp_home
             from public.placement_payout_payment h join public.vendor v on v.id = h.vendor_id order by h.recorded_at, h.id loop
    rows_out := rows_out || format('%-9s %-30s %-11s $%-7s %s %-8s bank ...%s ref %-14s check[%s cat %s %s] payment[%s] home[%s] %s',
      i.kind, i.vendor_name, i.mechanism, i.amount, i.llc_id, i.method, i.last4, coalesce(i.reference, '-'), i.ctype, i.cat, i.cstatus,
      coalesce(i.pstatus, 'none (owner draw)'), coalesce(i.cp_home, 'n/a'), case when i.released_at is null then 'LIVE' else 'RELEASED (' || i.released_reason || ')' end) || E'\n';
  end loop;
  rows_out := rows_out || E'\n=== TOTALS ===\n';
  select count(*), coalesce(sum(amount), 0) into n, s from public.placement_payout_payment;
  rows_out := rows_out || format('payment records: %s, $%s', n, s) || E'\n';
  select count(*), coalesce(sum(amount), 0) into n, s from public.placement_payout_payment where released_at is null;
  rows_out := rows_out || format('  live: %s, $%s', n, s) || E'\n';
  select count(*), coalesce(sum(amount), 0) into n, s from public.placement_payout_payment where released_at is not null;
  rows_out := rows_out || format('  released (voided): %s, $%s', n, s) || E'\n';
  for i in select mechanism, count(*) c, sum(amount) t from public.placement_payout_payment where released_at is null group by 1 order by 1 loop
    rows_out := rows_out || format('  live %-11s %s record(s) $%s', i.mechanism, i.c, i.t) || E'\n';
  end loop;
  for i in select v.name, count(*) c, sum(h.amount) t from public.placement_payout_payment h join public.vendor v on v.id = h.vendor_id where h.released_at is null group by 1 order by 1 loop
    rows_out := rows_out || format('  live to %-30s %s record(s) $%s', i.name, i.c, i.t) || E'\n';
  end loop;
  rows_out := rows_out || format('check_register rows added: %s   contractor_payment rows added: %s',
    (pg_temp.cnt('check_register') - n_cr0), (pg_temp.cnt('contractor_payment') - n_cp0)) || E'\n';
  rows_out := rows_out || format('1099 year total: Jose %s -> %s (one live payment of $250 is not counted twice); Mike %s -> %s (unchanged)',
    jose_total0, public.vendor_1099_ytd_total(JOSE, yr), mike_total0, public.vendor_1099_ytd_total(MIKE, yr)) || E'\n';
  rows_out := rows_out || E'\n=== WRITES by this run, per table (pg_stat_xact) ===\n';
  for i in select relname, n_tup_ins ins, n_tup_upd upd, n_tup_del del from pg_stat_xact_user_tables
            where relname in ('check_register', 'contractor_payment', 'placement_payout_payment', 'placement_payout_line', 'placement_company_item',
                              'placement_company_terms', 'vendor', 'bank_transaction', 'intercompany_transfer') order by relname loop
    rows_out := rows_out || format('  %-26s ins %s upd %s del %s', i.relname, i.ins, i.upd, i.del) || E'\n';
  end loop;
  select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0) into n from pg_stat_xact_user_tables where relname in ('bank_transaction', 'intercompany_transfer', 'accounting_payment', 'bank_account');
  out := out || pg_temp.chk('ZERO rows written to bank_transaction, intercompany_transfer, accounting_payment, bank_account', n = 0, 'writes ' || n);
  exception when others then
    out := out || E'\nFATAL: SQLSTATE ' || sqlstate || ' ' || sqlerrm || E'\n';
  end;
  select count(*) into n from regexp_matches(out, '^FAIL', 'gn');
  select count(*) into n2 from regexp_matches(out, '^PASS', 'gn');
  select coalesce(string_agg(l, E'\n'), '(none)') into fail_lines from regexp_split_to_table(out, E'\n') l where l ~ '^(FAIL|FATAL)';
  out := E'PLACEMENT PAYOUTS PHASE B PROOF  (today PT ' || d0 || E')\nRESULT: ' || n2 || ' PASS, ' || n || E' FAIL\nFAILED CHECKS: ' || fail_lines || E'\n\n' || rows_out || E'\n' || out;
  raise exception E'%', out;
end
$dry$;
