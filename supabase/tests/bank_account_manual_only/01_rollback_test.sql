-- Live dry run for 20261117180200_bank_account_manual_only.sql. NOTHING PERSISTS.
--
-- HOW TO RUN: ONE execute_sql call (one implicit transaction), in this order:
--   begin;
--   1. PART 1 (the first DO block below)
--   2. the full text of supabase/migrations/20261117180200_bank_account_manual_only.sql
--   3. PART 2 (the second DO block below)
-- PART 2 always ends in RAISE EXCEPTION, so the migration and every row the
-- simulated coding writes are rolled back; the results come back as the error
-- text. Never run the migration through apply_migration or any call that commits.
--
-- Afterwards confirm nothing persisted (both must be 0):
--   select count(*) from information_schema.columns where table_name = 'bank_account' and column_name = 'exclude_from_auto_coding';
--   select count(*) from pg_proc where proname = 'apply_vendor_rules' and prosrc ilike '%manual_only%';
--
-- Rows used: the two Chase 1053 checks 214 (4ec64105-44bf-4039-881a-cd1cf1dae9f8) and
-- 223 (3e02c831-dca5-4f8e-b949-a491b01a9f99); the Comcast row d46cec8b-70dc-48e1-a56a-75d6b0520e4e
-- (Chase 3809) as the unflagged control; control companies LLC-0012 (single account),
-- LLC-0014 and LLC-0015. Also auto_code_transactions (the second, older auto-coder).

-- ───────────────────────────── PART 1 (before the migration) ─────────────────
do $b$
declare
  v_res jsonb;
  c text;
begin
  -- census_by_facility() refuses an unauthenticated session (LLC-0015 census rules reach it);
  -- act as the oldest active executive_director login (by role), like the app does.
  perform set_config('request.jwt.claims', json_build_object('sub', (
    select up.id from user_profile up join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.is_active and normalize_role(fa.assigned_role) = 'executive_director' order by up.email limit 1), 'role', 'authenticated')::text, true);

  create temp table zz_before(k text primary key, v text);

  -- Fingerprint of EVERY non-pending transaction and its allocations (already-coded rows).
  insert into zz_before
  select 'coded_fingerprint', count(*) || ' rows / ' || md5(coalesce(string_agg(
           t.id::text || ':' || t.status || ':' || coalesce(a.id::text,'-') || ':' || coalesce(a.facility_id::text,'-') || ':' ||
           coalesce(a.expense_category_id::text,'-') || ':' || coalesce(a.amount::text,'-'), ',' order by t.id, a.id), ''))
    from bank_transaction t left join transaction_allocation a on a.bank_transaction_id = t.id
   where t.status <> 'pending_coding';

  -- apply_vendor_rules DRY RUN per company, before.
  foreach c in array array['LLC-0012','LLC-0013','LLC-0014','LLC-0015'] loop
    select public.apply_vendor_rules(coalesce(array_agg(t.id), array[]::uuid[]), true) into v_res
      from bank_transaction t where t.llc_id = c and t.status = 'pending_coding';
    insert into zz_before values ('avr_dry_' || c, (v_res - 'ran_at')::text);
  end loop;
  select public.apply_vendor_rules(null, true) into v_res;
  insert into zz_before values ('avr_dry_ALL', (v_res - 'ran_at')::text);

  -- auto_code_transactions (the second auto-coder): live text fingerprint + what a DRY RUN over
  -- every pending debit would code, per bank account, before.
  insert into zz_before select 'acf_md5', md5(pg_get_functiondef('public.auto_code_transactions(text,boolean)'::regprocedure));
  select public.auto_code_transactions(null, true) into v_res;
  insert into zz_before values ('act_dry_ALL', jsonb_build_object('coded', v_res->'coded', 'left_for_manual', v_res->'left_for_manual')::text);
  create temp table zz_act_before as
    select ba.llc_id llc, ba.last_four acct, count(*) n
      from jsonb_array_elements(v_res->'results') e
      join bank_transaction t on t.id = (e->>'bank_transaction_id')::uuid
      join bank_account ba on ba.id = t.bank_account_id
     group by 1, 2;

  -- Per-row group (SQL emulation of the client grouping; APPROXIMATE): pending debits.
  create temp table zz_rows_before as
  with tx as (
    select t.id, coalesce(t.llc_id, ba.llc_id) llc, ba.last_four acct, abs(t.amount) amt, nullif(btrim(t.check_number),'') chk,
           lower(coalesce(nullif(t.vendor_name,''), t.description)) txt
      from bank_transaction t join bank_account ba on ba.id = t.bank_account_id
     where t.status = 'pending_coding' and t.direction is distinct from 'credit'
       and coalesce(t.llc_id, ba.llc_id) in ('LLC-0012','LLC-0013','LLC-0014','LLC-0015')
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
  select id, llc, acct, amt,
         case when rule_id is not null and (public.is_company_level_coding(c2.llc) or rfac is not null or census or coalesce((select n from homes where llc_id = c2.llc),0) = 1) then 'Ready: vendor rule'
              when rule_id is not null then 'Needs a home'
              when cr_id is not null and (public.is_company_level_coding(c2.llc) or coalesce((select n from homes where llc_id = c2.llc),0) = 1) then 'Ready: check payee'
              when cr_id is not null then 'Check payee: needs a home'
              else 'Needs review' end grp
    from c2;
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
  v_before text;
  v_after text;
  v_1053 uuid;
  v_comcast constant uuid := 'd46cec8b-70dc-48e1-a56a-75d6b0520e4e';
  v_chk214 constant uuid := '4ec64105-44bf-4039-881a-cd1cf1dae9f8';
  v_chk223 constant uuid := '3e02c831-dca5-4f8e-b949-a491b01a9f99';
begin
  -- census_by_facility() refuses an unauthenticated session; act as the oldest
  -- active executive_director login (by role), like the app does.
  perform set_config('request.jwt.claims', json_build_object('sub', (
    select up.id from user_profile up join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.is_active and normalize_role(fa.assigned_role) = 'executive_director' order by up.email limit 1), 'role', 'authenticated')::text, true);

  -- 1. Flag ------------------------------------------------------------------
  out := out || E'\n== 1. FLAG ==';
  for r in select ba.llc_id, ba.bank_name, ba.last_four, ba.account_name, ba.exclude_from_auto_coding f from bank_account ba order by ba.llc_id, ba.last_four loop
    out := out || format(E'\n  %s %s %s [%s] exclude_from_auto_coding=%s', r.llc_id, r.bank_name, r.last_four, btrim(r.account_name), r.f);
  end loop;
  out := out || format(E'\n  accounts flagged: %s of %s   |   column: %s',
    (select count(*) from bank_account where exclude_from_auto_coding), (select count(*) from bank_account),
    (select data_type || ' nullable=' || is_nullable || ' default=' || column_default from information_schema.columns where table_name = 'bank_account' and column_name = 'exclude_from_auto_coding'));

  -- 2. Already-coded rows untouched -----------------------------------------
  out := out || E'\n== 2. ALREADY-CODED ROWS ==';
  select v into v_before from zz_before where k = 'coded_fingerprint';
  select count(*) || ' rows / ' || md5(coalesce(string_agg(
           t.id::text || ':' || t.status || ':' || coalesce(a.id::text,'-') || ':' || coalesce(a.facility_id::text,'-') || ':' ||
           coalesce(a.expense_category_id::text,'-') || ':' || coalesce(a.amount::text,'-'), ',' order by t.id, a.id), ''))
    into v_after
    from bank_transaction t left join transaction_allocation a on a.bank_transaction_id = t.id
   where t.status <> 'pending_coding';
  out := out || format(E'\n  before: %s\n  after : %s\n  identical: %s', v_before, v_after, v_before = v_after);

  -- 3. Per-row groups after (computed before this proof writes anything) ----
  create temp table zz_rows_after as
  with tx as (
    select t.id, coalesce(t.llc_id, ba.llc_id) llc, ba.last_four acct, abs(t.amount) amt, nullif(btrim(t.check_number),'') chk,
           ba.exclude_from_auto_coding manual_only,
           lower(coalesce(nullif(t.vendor_name,''), t.description)) txt
      from bank_transaction t join bank_account ba on ba.id = t.bank_account_id
     where t.status = 'pending_coding' and t.direction is distinct from 'credit'
       and coalesce(t.llc_id, ba.llc_id) in ('LLC-0012','LLC-0013','LLC-0014','LLC-0015')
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
  select id, llc, acct, amt,
         case when manual_only then 'Needs review'
              when rule_id is not null and (public.is_company_level_coding(c2.llc) or rfac is not null or census or coalesce((select n from homes where llc_id = c2.llc),0) = 1) then 'Ready: vendor rule'
              when rule_id is not null then 'Needs a home'
              when cr_id is not null and (public.is_company_level_coding(c2.llc) or coalesce((select n from homes where llc_id = c2.llc),0) = 1) then 'Ready: check payee'
              when cr_id is not null then 'Check payee: needs a home'
              else 'Needs review' end grp
    from c2;

  out := out || E'\n== 3. PENDING DEBITS PER GROUP BY BANK ACCOUNT (SQL emulation of the client grouping; APPROXIMATE) ==';
  for r in select coalesce(b.llc, a.llc) llc, coalesce(b.acct, a.acct) acct, coalesce(b.grp, a.grp) grp,
                  coalesce(b.n,0) bn, coalesce(a.n,0) an, coalesce(b.d,0) bd, coalesce(a.d,0) ad
             from (select llc, acct, grp, count(*) n, round(sum(amt),2) d from zz_rows_before group by 1,2,3) b
             full join (select llc, acct, grp, count(*) n, round(sum(amt),2) d from zz_rows_after group by 1,2,3) a
               on a.llc = b.llc and a.acct = b.acct and a.grp = b.grp
            order by 1, 2, 3 loop
    out := out || format(E'\n  %s acct %s  %-26s before=%s ($%s)  after=%s ($%s)%s', r.llc, r.acct, r.grp, r.bn, r.bd, r.an, r.ad,
      case when r.bn <> r.an then '   <-- changed' else '' end);
  end loop;
  out := out || format(E'\n  rows whose group changed: LLC-0013 acct 1053 = %s, LLC-0013 acct 3809 = %s, LLC-0012 = %s, LLC-0014 = %s, LLC-0015 = %s',
    (select count(*) from zz_rows_before b join zz_rows_after a using (id) where b.grp <> a.grp and b.llc = 'LLC-0013' and b.acct = '1053'),
    (select count(*) from zz_rows_before b join zz_rows_after a using (id) where b.grp <> a.grp and b.llc = 'LLC-0013' and b.acct = '3809'),
    (select count(*) from zz_rows_before b join zz_rows_after a using (id) where b.grp <> a.grp and b.llc = 'LLC-0012'),
    (select count(*) from zz_rows_before b join zz_rows_after a using (id) where b.grp <> a.grp and b.llc = 'LLC-0014'),
    (select count(*) from zz_rows_before b join zz_rows_after a using (id) where b.grp <> a.grp and b.llc = 'LLC-0015'));
  out := out || E'\n  the two 1053 checks:';
  for r in select b.id, b.amt, b.grp bg, a.grp ag from zz_rows_before b join zz_rows_after a using (id) where b.id in (v_chk214, v_chk223) order by b.amt desc loop
    out := out || format(E'\n    %s $%s  before=%s  after=%s', left(r.id::text, 8), r.amt, r.bg, r.ag);
  end loop;
  out := out || format(E'\n  1053 rows in ANY ready group after: %s   |   3809 rows in ready groups before/after: %s / %s',
    (select count(*) from zz_rows_after where acct = '1053' and grp like 'Ready%'),
    (select count(*) from zz_rows_before where acct = '3809' and llc = 'LLC-0013' and grp like 'Ready%'),
    (select count(*) from zz_rows_after where acct = '3809' and llc = 'LLC-0013' and grp like 'Ready%'));

  -- 4. apply_vendor_rules DRY RUN before vs after ------------------------------
  out := out || E'\n== 4. apply_vendor_rules DRY RUN (before -> after) ==';
  foreach c in array array['LLC-0012','LLC-0013','LLC-0014','LLC-0015'] loop
    select public.apply_vendor_rules(coalesce(array_agg(t.id), array[]::uuid[]), true) into v_res
      from bank_transaction t where t.llc_id = c and t.status = 'pending_coding';
    select v into v_before from zz_before where k = 'avr_dry_' || c;
    out := out || format(E'\n  %s\n    before: %s\n    after : %s (new key manual_only_skipped=%s)\n    same (ignoring the new key): %s', c, v_before, (v_res - 'ran_at')::text, v_res->>'manual_only_skipped', v_before = (v_res - 'ran_at' - 'manual_only_skipped')::text);
  end loop;
  select public.apply_vendor_rules(null, true) into v_res;
  select v into v_before from zz_before where k = 'avr_dry_ALL';
  out := out || format(E'\n  ALL pending\n    before: %s\n    after : %s\n    same (ignoring the new key): %s', v_before, (v_res - 'ran_at')::text, v_before = (v_res - 'ran_at' - 'manual_only_skipped')::text);

  -- 4B. auto_code_transactions: function text + a DRY RUN over every pending debit ---
  out := out || E'\n== 4B. auto_code_transactions (the second auto-coder) ==';
  select md5(replace(pg_get_functiondef('public.auto_code_transactions(text,boolean)'::regprocedure),
    E'    -- Manual-only bank account (bank_account.exclude_from_auto_coding): never\n    -- auto-coded; left for a person.\n    if exists (select 1 from bank_account ba where ba.id = t.bank_account_id and ba.exclude_from_auto_coding) then\n      v_skipped := v_skipped + 1; continue;\n    end if;\n\n', '')) into v_after;
  select v into v_before from zz_before where k = 'acf_md5';
  out := out || format(E'\n  new function text with the added block removed equals the live text before: %s', v_after = v_before);
  select public.auto_code_transactions(null, true) into v_res;
  create temp table zz_act_after as
    select ba.llc_id llc, ba.last_four acct, count(*) n
      from jsonb_array_elements(v_res->'results') e
      join bank_transaction t on t.id = (e->>'bank_transaction_id')::uuid
      join bank_account ba on ba.id = t.bank_account_id
     group by 1, 2;
  select v into v_before from zz_before where k = 'act_dry_ALL';
  out := out || format(E'\n  dry run over every pending debit\n    before: %s\n    after : %s', v_before, jsonb_build_object('coded', v_res->'coded', 'left_for_manual', v_res->'left_for_manual')::text);
  for r in select coalesce(b.llc, a.llc) llc, coalesce(b.acct, a.acct) acct, coalesce(b.n, 0) bn, coalesce(a.n, 0) an
             from zz_act_before b full join zz_act_after a on a.llc = b.llc and a.acct = b.acct order by 1, 2 loop
    out := out || format(E'\n    rows it would code: %s acct %s  before=%s  after=%s%s', r.llc, r.acct, r.bn, r.an, case when r.bn <> r.an then '   <-- changed' else '' end);
  end loop;
  out := out || format(E'\n    (1053 rows it would code: before=%s after=%s)',
    coalesce((select n from zz_act_before where acct = '1053'), 0), coalesce((select n from zz_act_after where acct = '1053'), 0));

  -- 5. A 1053 row that DOES match a rule: the flag decides ---------------------
  -- No 1053 row matches a rule today, so the test row's text is changed (inside
  -- this rolled-back transaction only) to include "Xfinity", which an existing
  -- rule matches. The Comcast row (3809) is the unflagged control.
  out := out || E'\n== 5. A 1053 ROW THAT MATCHES A RULE (rolled back) ==';
  select t.id into v_1053 from bank_transaction t join bank_account ba on ba.id = t.bank_account_id
   where ba.last_four = '1053' and ba.llc_id = 'LLC-0013' and t.status = 'pending_coding' and t.direction = 'debit'
     and t.id not in (v_chk214, v_chk223) order by t.id limit 1;
  update bank_transaction set description = 'COMCAST-XFINITY test ' || description where id = v_1053;
  -- 5a. flag temporarily OFF: both rows would be auto-coded (the old behaviour)
  update bank_account set exclude_from_auto_coding = false where llc_id = 'LLC-0013' and last_four = '1053';
  v_res := public.apply_vendor_rules(array[v_1053, v_comcast], true);
  out := out || format(E'\n  5a flag OFF dry run on [1053 row, 3809 Comcast]: %s', (v_res - 'ran_at')::text);
  update bank_account set exclude_from_auto_coding = true where llc_id = 'LLC-0013' and last_four = '1053';
  -- 5b. flag ON: dry run, then a REAL run
  v_res := public.apply_vendor_rules(array[v_1053, v_comcast], true);
  out := out || format(E'\n  5b flag ON  dry run on [1053 row, 3809 Comcast]: %s', (v_res - 'ran_at')::text);
  v_res := public.apply_vendor_rules(array[v_1053, v_comcast], false);
  out := out || format(E'\n  5c flag ON  REAL run: %s', (v_res - 'ran_at')::text);
  for r in select t.id, ba.last_four acct, t.status, t.payee_vendor_id, (select count(*) from transaction_allocation a where a.bank_transaction_id = t.id) allocs
             from bank_transaction t join bank_account ba on ba.id = t.bank_account_id where t.id in (v_1053, v_comcast) order by ba.last_four loop
    out := out || format(E'\n    acct %s %s: status=%s payee_vendor_id=%s allocations=%s', r.acct, left(r.id::text, 8), r.status, coalesce(r.payee_vendor_id::text, 'NULL'), r.allocs);
  end loop;

  -- 6. Manual coding of a flagged row still works (code_transaction untouched) ---
  out := out || E'\n== 6. MANUAL CODING OF A 1053 ROW STILL WORKS ==';
  insert into transaction_allocation(bank_transaction_id, facility_id, expense_category_id, amount)
    select v_1053, null, 'e166ceb9-f6a5-4a78-9793-790297dc548a', abs(amount) from bank_transaction where id = v_1053;
  out := out || format(E'\n  code_transaction on the 1053 row (company-level, blank home): %s', public.code_transaction(v_1053, null, null, null, true));

  -- 7. auto_code_transactions on a forced 1053 row: flag OFF codes it, flag ON leaves it ---
  out := out || E'\n== 7. auto_code_transactions ON A FORCED 1053 ROW (rolled back) ==';
  delete from transaction_allocation where bank_transaction_id in (v_1053, v_comcast);
  update bank_transaction set status = 'pending_coding', category_id = null, facility_id = null, import_batch_id = 'ZZ_PROOF_BATCH'
   where id in (v_1053, v_comcast);
  update bank_account set exclude_from_auto_coding = false where llc_id = 'LLC-0013' and last_four = '1053';
  v_res := public.auto_code_transactions('ZZ_PROOF_BATCH', false);
  out := out || format(E'\n  7a flag OFF real run on the 2-row proof batch [1053 row, 3809 Comcast]: coded=%s left_for_manual=%s', v_res->>'coded', v_res->>'left_for_manual');
  for r in select ba.last_four acct, left(t.id::text, 8) id, t.status, (t.category_id is not null) cat_set, (t.payee_vendor_id is not null) payee_set,
                  (select count(*) from transaction_allocation a where a.bank_transaction_id = t.id) allocs
             from bank_transaction t join bank_account ba on ba.id = t.bank_account_id where t.id in (v_1053, v_comcast) order by ba.last_four loop
    out := out || format(E'\n    acct %s %s: status=%s category_set=%s payee_set=%s allocations=%s', r.acct, r.id, r.status, r.cat_set, r.payee_set, r.allocs);
  end loop;
  update bank_transaction set status = 'pending_coding', category_id = null, facility_id = null where id in (v_1053, v_comcast);
  update bank_transaction set payee_vendor_id = null where id = v_1053;
  update bank_account set exclude_from_auto_coding = true where llc_id = 'LLC-0013' and last_four = '1053';
  v_res := public.auto_code_transactions('ZZ_PROOF_BATCH', false);
  out := out || format(E'\n  7b flag ON  real run on the 2-row proof batch: coded=%s left_for_manual=%s', v_res->>'coded', v_res->>'left_for_manual');
  for r in select ba.last_four acct, left(t.id::text, 8) id, t.status, (t.category_id is not null) cat_set, (t.payee_vendor_id is not null) payee_set,
                  (select count(*) from transaction_allocation a where a.bank_transaction_id = t.id) allocs
             from bank_transaction t join bank_account ba on ba.id = t.bank_account_id where t.id in (v_1053, v_comcast) order by ba.last_four loop
    out := out || format(E'\n    acct %s %s: status=%s category_set=%s payee_set=%s allocations=%s', r.acct, r.id, r.status, r.cat_set, r.payee_set, r.allocs);
  end loop;

  raise exception 'MANUAL-ONLY BANK ACCOUNT PROOF (rolled back):%', out;
end
$a$;
