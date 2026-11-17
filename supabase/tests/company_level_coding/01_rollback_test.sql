-- Live dry run for 20261117003500_company_level_coding.sql. NOTHING PERSISTS.
--
-- HOW TO RUN: ONE execute_sql call (one implicit transaction), in this order:
--   1. PART 1 (the first DO block below)
--   2. the full text of supabase/migrations/20261117003500_company_level_coding.sql
--   3. PART 2 (the second DO block below)
-- PART 2 always ends in RAISE EXCEPTION, so the migration and every row the
-- simulated "Accept all" / "Apply rules to existing" writes are rolled back;
-- the results come back as the error text. Never run the migration through
-- apply_migration or any non-rolled-back call.
--
-- Afterwards confirm nothing persisted (all three must be 0):
--   select count(*) from information_schema.columns where table_name = 'llc' and column_name = 'company_level_coding_only';
--   select count(*) from pg_proc where proname = 'is_company_level_coding';
--   select count(*) from transaction_allocation where bank_transaction_id = 'd46cec8b-70dc-48e1-a56a-75d6b0520e4e';
--
-- Rows used: Comcast row d46cec8b-70dc-48e1-a56a-75d6b0520e4e (LLC-0013, $178.05);
-- LLC-0014 "QBooks Onl" (census-split rule) row 16575f94-5036-4a91-9c91-fdca76d7b428;
-- the "7044668" fixed-home-rule row 6814e622-198d-4f77-bcfd-f76caa3d7f80 (LLC-0013);
-- control company LLC-0012 (3 homes, not flagged) and LLC-0015 (1 home).

-- ───────────────────────────── PART 1 (before the migration) ─────────────────
do $b$
declare
  v_ids jsonb := '{}'::jsonb;
  v_res jsonb;
  c text;
  v_alloc uuid;
begin
  create temp table zz_before(k text primary key, v text);

  -- Fingerprint of EVERY non-pending transaction and its allocations (already-coded rows).
  insert into zz_before
  select 'coded_fingerprint', count(*) || ' rows / ' || md5(coalesce(string_agg(
           t.id::text || ':' || t.status || ':' || coalesce(a.id::text,'-') || ':' || coalesce(a.facility_id::text,'-') || ':' ||
           coalesce(a.expense_category_id::text,'-') || ':' || coalesce(a.amount::text,'-'), ',' order by t.id, a.id), ''))
    from bank_transaction t left join transaction_allocation a on a.bank_transaction_id = t.id
   where t.status <> 'pending_coding';

  -- apply_vendor_rules DRY RUN, per company, before.
  foreach c in array array['LLC-0012','LLC-0013','LLC-0014','LLC-0015'] loop
    select public.apply_vendor_rules(coalesce(array_agg(t.id), array[]::uuid[]), true) into v_res
      from bank_transaction t where t.llc_id = c and t.status = 'pending_coding';
    insert into zz_before values ('avr_dry_' || c, (v_res - 'ran_at')::text);
  end loop;
  select public.apply_vendor_rules(null, true) into v_res;
  insert into zz_before values ('avr_dry_ALL', (v_res - 'ran_at')::text);

  -- Control: before the migration a blank-home allocation is rejected for LLC-0013 too.
  insert into transaction_allocation(bank_transaction_id, facility_id, expense_category_id, amount)
    values ('d46cec8b-70dc-48e1-a56a-75d6b0520e4e', null, 'e166ceb9-f6a5-4a78-9793-790297dc548a', 178.05)
    returning id into v_alloc;
  insert into zz_before values ('code_transaction_blank_home_LLC-0013', (public.code_transaction('d46cec8b-70dc-48e1-a56a-75d6b0520e4e', null, null, null, true))::text);
  delete from transaction_allocation where id = v_alloc;

  -- Group counts (SQL emulation of the client grouping; approximate): company-level NOT applied.
  create temp table zz_grp_before as
  with tx as (
    select t.id, coalesce(t.llc_id, ba.llc_id) llc, nullif(btrim(t.check_number),'') chk,
           lower(coalesce(nullif(t.vendor_name,''), t.description)) txt
      from bank_transaction t left join bank_account ba on ba.id = t.bank_account_id
     where t.status = 'pending_coding' and coalesce(t.llc_id, ba.llc_id) in ('LLC-0012','LLC-0013','LLC-0014','LLC-0015')
  ), m as (
    select tx.*, r.id rule_id, r.facility_id rfac, coalesce(r.split_by_census,false) census
      from tx left join lateral (
        select * from vendor_rule r where r.active and r.match_pattern is not null and
          case r.match_type when 'exact' then tx.txt = lower(r.match_pattern)
            when 'contains' then position(lower(r.match_pattern) in tx.txt) > 0
            when 'regex' then tx.txt ~* r.match_pattern
            else tx.txt ~ ('\y' || regexp_replace(lower(r.match_pattern), '([.*+?^${}()|\[\]\\])', '\\\1', 'g') || '\y') end
         order by r.priority, length(r.match_pattern) desc limit 1) r on true
  ), c2 as (
    select m.*, cr.id cr_id from m
      left join check_register cr on cr.llc_id = m.llc and cr.check_number = m.chk and cr.status <> 'voided' and m.rule_id is null
  ), homes as (select llc_id, count(*) n from facility group by 1)
  select llc,
         case when rule_id is not null and (rfac is not null or census or coalesce((select n from homes where llc_id = c2.llc),0) = 1) then 'Ready'
              when rule_id is not null then 'Needs a home'
              when cr_id is not null then 'Check payee'
              else 'Needs review' end grp, count(*) n
    from c2 group by 1,2;
end
$b$;

-- ───────────────────────────── (paste the migration here) ────────────────────

-- ───────────────────────────── PART 2 (after the migration) ──────────────────
do $a$
declare
  out text := '';
  v_res jsonb;
  c text;
  r record;
  v_alloc uuid;
  v_before text;
  v_after text;
  v_id uuid;
  v_vendor record;
  v_cat constant uuid := 'e166ceb9-f6a5-4a78-9793-790297dc548a';   -- 200 Utilities
  v_comcast constant uuid := 'd46cec8b-70dc-48e1-a56a-75d6b0520e4e';
  v_qbooks constant uuid := '16575f94-5036-4a91-9c91-fdca76d7b428';
  v_7044668 constant uuid := '6814e622-198d-4f77-bcfd-f76caa3d7f80';
  v_home13 uuid;
  v_home01 uuid;
  v_ctl uuid;
  v_credit uuid;
begin
  -- census_by_facility() refuses an unauthenticated session; the app always calls it as a
  -- signed-in finance user. Act as the oldest active executive_director login (by role).
  perform set_config('request.jwt.claims', json_build_object('sub', (
    select up.id from user_profile up join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.is_active and normalize_role(fa.assigned_role) = 'executive_director' order by up.email limit 1), 'role', 'authenticated')::text, true);

  -- 1. Flag and predicate ----------------------------------------------------
  out := out || E'\n== 1. FLAG / PREDICATE ==';
  for r in select llc_id, status st, company_level_coding_only f, (select count(*) from facility x where x.llc_id = l.llc_id) homes,
                  public.is_company_level_coding(l.llc_id) cl
             from llc l where company_level_coding_only or llc_id in ('LLC-0001','LLC-0012','LLC-0013','LLC-0014','LLC-0015','LLC-0016','LLC-0017','LLC-0018','LLC-0019','LLC-0020') order by 1 loop
    out := out || format(E'\n  %s status=%s flag=%s homes=%s is_company_level=%s', r.llc_id, r.st, r.f, r.homes, r.cl);
  end loop;
  out := out || format(E'\n  flagged companies: %s   |   unknown LLC-9999 -> %s   |   NULL -> %s',
    (select string_agg(llc_id, ',') from llc where company_level_coding_only), public.is_company_level_coding('LLC-9999'), public.is_company_level_coding(null));
  out := out || format(E'\n  every company that is company-level now: %s',
    (select string_agg(llc_id, ',' order by llc_id) from llc where public.is_company_level_coding(llc_id)));

  -- 2. Already-coded rows untouched -------------------------------------------
  out := out || E'\n== 2. ALREADY-CODED ROWS ==';
  select v into v_before from zz_before where k = 'coded_fingerprint';
  select count(*) || ' rows / ' || md5(coalesce(string_agg(
           t.id::text || ':' || t.status || ':' || coalesce(a.id::text,'-') || ':' || coalesce(a.facility_id::text,'-') || ':' ||
           coalesce(a.expense_category_id::text,'-') || ':' || coalesce(a.amount::text,'-'), ',' order by t.id, a.id), ''))
    into v_after
    from bank_transaction t left join transaction_allocation a on a.bank_transaction_id = t.id
   where t.status <> 'pending_coding';
  out := out || format(E'\n  before: %s\n  after : %s\n  identical: %s', v_before, v_after, v_before = v_after);

  -- Group counts AFTER, computed before this proof writes anything (see section 7).
  create temp table zz_grp_after as
  with tx as (
    select t.id, coalesce(t.llc_id, ba.llc_id) llc, nullif(btrim(t.check_number),'') chk,
           lower(coalesce(nullif(t.vendor_name,''), t.description)) txt
      from bank_transaction t left join bank_account ba on ba.id = t.bank_account_id
     where t.status = 'pending_coding' and coalesce(t.llc_id, ba.llc_id) in ('LLC-0012','LLC-0013','LLC-0014','LLC-0015')
  ), m as (
    select tx.*, vr.id rule_id, vr.facility_id rfac, coalesce(vr.split_by_census,false) census
      from tx left join lateral (
        select * from vendor_rule vr where vr.active and vr.match_pattern is not null and
          case vr.match_type when 'exact' then tx.txt = lower(vr.match_pattern)
            when 'contains' then position(lower(vr.match_pattern) in tx.txt) > 0
            when 'regex' then tx.txt ~* vr.match_pattern
            else tx.txt ~ ('\y' || regexp_replace(lower(vr.match_pattern), '([.*+?^${}()|\[\]\\])', '\\\1', 'g') || '\y') end
         order by vr.priority, length(vr.match_pattern) desc limit 1) vr on true
  ), c2 as (
    select m.*, cr.id cr_id from m
      left join check_register cr on cr.llc_id = m.llc and cr.check_number = m.chk and cr.status <> 'voided' and m.rule_id is null
  ), homes as (select llc_id, count(*) n from facility group by 1)
  select llc,
         case when rule_id is not null and (public.is_company_level_coding(c2.llc) or rfac is not null or census or coalesce((select n from homes where llc_id = c2.llc),0) = 1) then 'Ready'
              when rule_id is not null then 'Needs a home'
              when cr_id is not null then 'Check payee'
              else 'Needs review' end grp, count(*) n
    from c2 group by 1,2;

  -- 3. apply_vendor_rules DRY RUN before vs after ------------------------------
  out := out || E'\n== 3. apply_vendor_rules DRY RUN (before -> after) ==';
  foreach c in array array['LLC-0012','LLC-0013','LLC-0014','LLC-0015'] loop
    select public.apply_vendor_rules(coalesce(array_agg(t.id), array[]::uuid[]), true) into v_res
      from bank_transaction t where t.llc_id = c and t.status = 'pending_coding';
    select v into v_before from zz_before where k = 'avr_dry_' || c;
    out := out || format(E'\n  %s\n    before: %s\n    after : %s\n    same: %s', c, v_before, (v_res - 'ran_at')::text, v_before = (v_res - 'ran_at')::text);
  end loop;
  select public.apply_vendor_rules(null, true) into v_res;
  select v into v_before from zz_before where k = 'avr_dry_ALL';
  out := out || format(E'\n  ALL pending\n    before: %s\n    after : %s', v_before, (v_res - 'ran_at')::text);

  -- 4. code_transaction controls ----------------------------------------------
  out := out || E'\n== 4. code_transaction CONTROLS ==';
  select v into v_before from zz_before where k = 'code_transaction_blank_home_LLC-0013';
  out := out || format(E'\n  LLC-0013 blank home BEFORE migration: %s', v_before);
  select id into v_home13 from facility where llc_id = 'LLC-0013' order by id limit 1;
  select id into v_home01 from facility where llc_id = 'LLC-0012' order by id limit 1;

  -- 4a flagged company, blank home -> accepted
  insert into transaction_allocation(bank_transaction_id, facility_id, expense_category_id, amount) values (v_comcast, null, v_cat, 178.05) returning id into v_alloc;
  out := out || format(E'\n  4a LLC-0013 blank home AFTER : %s', public.code_transaction(v_comcast, null, null, null, true));
  delete from transaction_allocation where id = v_alloc;
  -- 4b flagged company, one of ITS OWN homes picked by hand -> still accepted
  insert into transaction_allocation(bank_transaction_id, facility_id, expense_category_id, amount) values (v_comcast, v_home13, v_cat, 178.05) returning id into v_alloc;
  out := out || format(E'\n  4b LLC-0013 own home picked : %s', public.code_transaction(v_comcast, null, null, null, true));
  delete from transaction_allocation where id = v_alloc;
  -- 4c flagged company, ANOTHER company's home -> still rejected
  insert into transaction_allocation(bank_transaction_id, facility_id, expense_category_id, amount) values (v_comcast, v_home01, v_cat, 178.05) returning id into v_alloc;
  out := out || format(E'\n  4c LLC-0013 with LLC-0012 home: %s', public.code_transaction(v_comcast, null, null, null, true));
  delete from transaction_allocation where id = v_alloc;
  -- 4d normal multi-home company (LLC-0012), blank home -> STILL rejected exactly as before
  select t.id into v_ctl from bank_transaction t where t.llc_id = 'LLC-0012' and t.status = 'pending_coding' and t.direction = 'debit' order by t.id limit 1;
  insert into transaction_allocation(bank_transaction_id, facility_id, expense_category_id, amount)
    select v_ctl, null, v_cat, abs(amount) from bank_transaction where id = v_ctl returning id into v_alloc;
  out := out || format(E'\n  4d LLC-0012 (3 homes, not flagged) blank home: %s', public.code_transaction(v_ctl, null, null, null, true));
  delete from transaction_allocation where id = v_alloc;
  -- 4e same normal company with one of its homes -> accepted
  insert into transaction_allocation(bank_transaction_id, facility_id, expense_category_id, amount)
    select v_ctl, v_home01, v_cat, abs(amount) from bank_transaction where id = v_ctl returning id into v_alloc;
  out := out || format(E'\n  4e LLC-0012 with its own home: %s', public.code_transaction(v_ctl, null, null, null, true));
  delete from transaction_allocation where id = v_alloc;
  -- 4f money IN (credit) on a flagged company, blank home -> rejected (rule is money-out only)
  select t.id into v_credit from bank_transaction t where t.llc_id = 'LLC-0013' and t.status = 'pending_coding' and t.direction = 'credit' order by t.id limit 1;
  if v_credit is null then
    out := out || E'\n  4f LLC-0013 credit row: none pending (skipped)';
  else
    insert into transaction_allocation(bank_transaction_id, facility_id, expense_category_id, amount)
      select v_credit, null, v_cat, abs(amount) from bank_transaction where id = v_credit returning id into v_alloc;
    out := out || format(E'\n  4f LLC-0013 money IN, blank home: %s', public.code_transaction(v_credit, null, null, null, true));
    delete from transaction_allocation where id = v_alloc;
  end if;

  -- 5. "Accept all" on the Comcast row: the exact client write sequence --------
  out := out || E'\n== 5. ACCEPT ALL on Comcast d46cec8b (same writes as codeTransactionFromVendorRule) ==';
  select * into r from bank_transaction where id = v_comcast;
  out := out || format(E'\n  BEFORE: status=%s payee_vendor_id=%s vendor_name=%s facility_id=%s allocations=%s',
    r.status, r.payee_vendor_id, r.vendor_name, r.facility_id, (select count(*) from transaction_allocation where bank_transaction_id = v_comcast));
  select * into v_vendor from vendor where id = '2957933f-9b67-4642-9b47-4ff7928418ef';
  -- write 1: BankTransaction.update (rule vendor)
  update bank_transaction set payee_vendor_id = v_vendor.id, vendor_name = coalesce(v_vendor.display_name, v_vendor.legal_name, vendor_name) where id = v_comcast;
  -- write 2: delete prior allocations (none expected)
  delete from transaction_allocation where bank_transaction_id = v_comcast;
  -- write 3: TransactionAllocation.create — facility_id NULL (company level), category 200, full amount
  insert into transaction_allocation(bank_transaction_id, facility_id, expense_category_id, resident_id, staff_id, amount, notes)
    values (v_comcast, null, v_cat, null, null, 178.05, '');
  -- write 4: validateAndCodeTransaction -> code_transaction (persisting call)
  out := out || format(E'\n  code_transaction result: %s', public.code_transaction(v_comcast, null, null, null, false));
  select * into r from bank_transaction where id = v_comcast;
  out := out || format(E'\n  AFTER : status=%s payee_vendor_id=%s vendor_name=%s facility_id=%s', r.status, r.payee_vendor_id, r.vendor_name, r.facility_id);
  for r in select a.*, ec.code, ec.name from transaction_allocation a join expense_category ec on ec.id = a.expense_category_id where a.bank_transaction_id = v_comcast loop
    out := out || format(E'\n  ROW WRITTEN transaction_allocation: facility_id=%s category=%s %s amount=%s resident_id=%s staff_id=%s notes=[%s]',
      coalesce(r.facility_id::text, 'NULL (company level)'), r.code, r.name, r.amount, r.resident_id, r.staff_id, r.notes);
  end loop;
  out := out || format(E'\n  total rows written for this row: bank_transaction UPDATE x2 (vendor, status), transaction_allocation INSERT x%s',
    (select count(*) from transaction_allocation where bank_transaction_id = v_comcast));

  -- 6. "Apply rules to existing" (apply_vendor_rules, REAL run, 3 rows) --------
  out := out || E'\n== 6. APPLY RULES TO EXISTING (real run inside the rolled-back txn) ==';
  delete from transaction_allocation where bank_transaction_id = v_comcast;
  update bank_transaction set status = 'pending_coding' where id = v_comcast;
  v_res := public.apply_vendor_rules(array[v_comcast, v_qbooks, v_7044668], false);
  out := out || format(E'\n  result: %s', (v_res - 'ran_at')::text);
  for r in select t.id, t.llc_id, t.status, a.facility_id, a.amount, a.notes, ec.code, ec.name
             from bank_transaction t left join transaction_allocation a on a.bank_transaction_id = t.id
             left join expense_category ec on ec.id = a.expense_category_id
            where t.id in (v_comcast, v_qbooks, v_7044668) order by t.llc_id, t.id loop
    out := out || format(E'\n  %s %s status=%s facility_id=%s category=%s %s amount=%s notes=[%s]',
      r.llc_id, left(r.id::text, 8), r.status, coalesce(r.facility_id::text, 'NULL (company level)'), r.code, r.name, r.amount, r.notes);
  end loop;
  out := out || format(E'\n  LLC-0014 QBooks row allocation count (1 = no census split): %s',
    (select count(*) from transaction_allocation where bank_transaction_id = v_qbooks));

  -- 7. Group counts after ---------------------------------------------------------
  out := out || E'\n== 7. PENDING ROWS PER GROUP (SQL emulation of the client grouping; APPROXIMATE) ==';
  for r in select coalesce(b.llc, a.llc) llc, coalesce(b.grp, a.grp) grp, coalesce(b.n,0) bn, coalesce(a.n,0) an
             from zz_grp_before b full join zz_grp_after a on a.llc = b.llc and a.grp = b.grp
            order by 1, case coalesce(b.grp, a.grp) when 'Ready' then 1 when 'Needs a home' then 2 when 'Check payee' then 3 else 4 end loop
    out := out || format(E'\n  %s  %-13s before=%s  after=%s', r.llc, r.grp, r.bn, r.an);
  end loop;

  raise exception 'COMPANY-LEVEL CODING PROOF (rolled back):%', out;
end
$a$;
