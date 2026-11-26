-- LIVE DRY RUN for supabase/migrations/20261126041500_rls_ops_followup_invoice_sequence_billing_contact.sql. ALWAYS ROLLED BACK.
--
-- HOW TO RUN ON LIVE: ONE execute_sql call that contains `begin;`, the migration file's text, compose_expectations.sql (GENERATED from the
-- app's canAccess; it creates the temp table zz_gen), then THIS file. The last statement is a
-- RAISE EXCEPTION, so the migration, every synthetic login, every probe and every invoice number claimed are undone; the report comes
-- back as the error text. Afterwards confirm nothing persisted (all must be 0 / false / equal to before):
--   select count(*) from pg_proc where proname = 'can_read_billing_contacts';                                              -- 0
--   select count(*) from pg_policy where polrelid = 'public.invoice_sequence'::regclass;                                   -- 4 (still the old policies)
--   select count(*) from pg_policy where polrelid = 'public.billing_contact'::regclass and polname like 'billing_contact_%'; -- 0
--   select exists (select 1 from public.user_profile where email like 'zzfu-%');                                           -- false
--   select sum(last_seq), count(*) from public.invoice_sequence;                                                           -- same as the first read
--
-- WHAT IT DOES
--   * Takes the REAL active logins as they are in user_profile / functional_assignment (labelled by role only) plus SYNTHETIC logins
--     (zzfu-*@example.invalid), one per row of zz_gen (see composePersonas.js): every role, a Home Director holding each of the four
--     blanket roles as an ADDITIONAL role, logins with NO functional role but a Communications tab and/or additional roles, a deactivated
--     login; plus a login with no profile; and signed-out.
--   * "Can compose email" expectations are NOT written here: they are zz_gen.can_compose, produced by calling the app's
--     canAccess(role, platformRole, '/communications', additionalRoles, tabAccess). A REAL login is matched to a zz_gen row by its shape
--     (platform role, primary role, additional roles, tab grants); a shape with no row is reported UNMATCHED and counts as a difference.
--   * billing_contact and invoice_sequence x every persona x {select, insert, update, delete}. A probe touches / copies ONE existing row
--     inside an undone sub-transaction (a unique collision 23505 on the copy-insert counts as "allowed": the policy already passed).
--   * Expected outcomes are re-derived below from the role facts in the proposal, NOT by calling the new gate function.
--   * Then the invoice-number functions: the nine-argument one the app calls (with a real facility and customer) and the text one, as a
--     real accounting manager, and the text one as a seat outside the gate (unchanged); the counter is read as the owner before and after.
create temp table zz_p(seq serial, key text primary key, uid uuid, kind text, plat text, prim text, addl jsonb, depts jsonb, tabs jsonb, active boolean, can_compose boolean);
create temp table zz_cells(seq serial, persona text, tbl text, op text, expect text, actual text);
grant all on zz_p, zz_cells to public;
grant usage on sequence zz_p_seq_seq, zz_cells_seq_seq to public;

create function pg_temp.probe(p_sql text) returns text language plpgsql as $f$
declare n int := 0; v_msg text; v_state text;
begin
  begin
    if p_sql ilike 'select count%' then execute p_sql into n; else execute p_sql; get diagnostics n = row_count; end if;
    raise exception 'UNDO:%', n;
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_state := sqlstate;
    if v_msg like 'UNDO:%' then return case when substring(v_msg from 6)::int >= 1 then 'allowed' else 'blocked' end;
    elsif v_state = '42501' then return 'blocked';
    elsif v_state in ('23505','23503') then return 'allowed';
    else return 'ERROR ' || v_state || ' ' || left(v_msg, 80);
    end if;
  end;
end $f$;

-- 1. PERSONAS ---------------------------------------------------------------------------------------------------------------
set local session_replication_role = replica;
do $setup$
declare r record; v uuid; i int := 0; v_cc boolean; v_matched int;
begin
  -- real active logins, by role only; can_compose comes from the canAccess-generated row with the same shape
  for r in select up.id, up.role plat, fa.assigned_role prim, coalesce(fa.additional_roles,'[]'::jsonb) addl,
                  coalesce(up.departments,'[]'::jsonb) depts, coalesce(up.tab_access,'[]'::jsonb) tabs
             from public.user_profile up left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
            where up.is_active order by fa.assigned_role nulls last, up.id loop
    i := i + 1;
    select count(*), bool_or(g.can_compose) into v_matched, v_cc from zz_gen g
     where not g.synthetic and g.plat is not distinct from r.plat and g.prim is not distinct from r.prim
       and g.addl = r.addl and g.tabs = r.tabs;
    insert into zz_p(key, uid, kind, plat, prim, addl, depts, tabs, active, can_compose)
      values ('REAL' || i || ':' || coalesce(r.prim, 'platform_admin') || case when v_matched = 0 then ' UNMATCHED-SHAPE' else '' end,
              r.id, 'auth', r.plat, r.prim, r.addl, r.depts, r.tabs, true, case when v_matched = 0 then null else v_cc end);
  end loop;
  -- synthetic logins: one per generated row
  for r in select * from zz_gen where synthetic order by key loop
    v := gen_random_uuid();
    insert into auth.users(id) values (v);
    insert into public.user_profile(id,email,role,is_active,tab_access,departments)
      values (v, 'zzfu-' || lower(r.key) || '@example.invalid', r.plat, r.active, r.tabs, r.depts);
    if r.prim is not null or r.fa_row then
      insert into public.functional_assignment(user_email,assigned_role,additional_roles)
        values ('zzfu-' || lower(r.key) || '@example.invalid', r.prim, r.addl);
    end if;
    insert into zz_p(key, uid, kind, plat, prim, addl, depts, tabs, active, can_compose)
      values ('SYN:' || r.key, v, 'auth', r.plat, r.prim, r.addl, r.depts, r.tabs, r.active, r.can_compose);
  end loop;
  insert into zz_p(key, uid, kind, active, can_compose) values ('SYN:NOPROFILE', gen_random_uuid(), 'auth', true, false);
  insert into zz_p(key, uid, kind, active, can_compose) values ('ANON', null, 'anon', true, false);
end $setup$;
set local session_replication_role = origin;

-- 2. EXPECTED OUTCOMES. Writes and the finance part of reads: the finance gate, re-derived from role facts (not changed by this PR).
--    The compose part: zz_p.can_compose, i.e. what canAccess said. No role list from the migration is copied here.
create function pg_temp.has_tab(p zz_p, pat text) returns boolean language sql as $$
  select exists (select 1 from jsonb_array_elements_text(coalesce(p.tabs,'[]'::jsonb)) t where t like pat) $$;
create function pg_temp.fin(p zz_p) returns boolean language sql as $$
  select coalesce(p.active and p.kind = 'auth' and (
        p.plat = 'admin'
     or p.depts ? 'accounting'
     or p.prim in ('app_manager','executive_director','office_manager','accounting_manager','resident_services_coordinator')
     or p.addl ?| array['accounting_manager','resident_services_coordinator']
     or pg_temp.has_tab(p, 'Finance') or pg_temp.has_tab(p, 'Bank Activity%')), false) $$;
create function pg_temp.expect(p zz_p, p_tbl text, p_op text) returns text language sql as $$
  select case
    when p.kind = 'anon' then 'blocked'
    when p_tbl = 'invoice_sequence' then 'blocked'
    when p_op = 'select' and p.can_compose is null then 'UNMATCHED'
    when p_op = 'select' then case when pg_temp.fin(p) or (p.active and p.can_compose) then 'allowed' else 'blocked' end
    else case when pg_temp.fin(p) then 'allowed' else 'blocked' end
  end $$;

-- 3. MATRIX ---------------------------------------------------------------------------------------------------------------------------
create function pg_temp.run_matrix() returns void language plpgsql as $f$
declare p zz_p; t text; op text; v_sql text; v_col text; v_n bigint;
begin
  for p in select * from zz_p order by seq loop
    perform set_config('request.jwt.claims', case when p.uid is null then '' else json_build_object('sub', p.uid, 'role', 'authenticated')::text end, true);
    perform set_config('request.jwt.claim.sub', coalesce(p.uid::text, ''), true);
    perform set_config('test.uid', coalesce(p.uid::text, ''), true);   -- only the local fixture reads this; harmless on live
    foreach t in array array['billing_contact','invoice_sequence'] loop
      execute 'reset role';
      execute format('select count(*) from public.%I', t) into v_n;
      select column_name into v_col from information_schema.columns where table_schema='public' and table_name=t order by ordinal_position limit 1;
      execute case when p.kind = 'anon' then 'set local role anon' else 'set local role authenticated' end;
      foreach op in array array['select','insert','update','delete'] loop
        if v_n = 0 then continue; end if;
        v_sql := case op
          when 'select' then format('select count(*) from public.%I', t)
          when 'insert' then format('insert into public.%1$I select * from public.%1$I where ctid = (select ctid from public.%1$I limit 1)', t)
          when 'update' then format('update public.%1$I set %2$I = %2$I where ctid = (select ctid from public.%1$I limit 1)', t, v_col)
          else format('delete from public.%1$I where ctid = (select ctid from public.%1$I limit 1)', t) end;
        insert into zz_cells(persona, tbl, op, expect, actual) values (p.key, t, op, pg_temp.expect(p, t, op), pg_temp.probe(v_sql));
      end loop;
    end loop;
    execute 'reset role';
  end loop;
end $f$;
select pg_temp.run_matrix();

-- 4. THE INVOICE-NUMBER FUNCTIONS + REPORT -----------------------------------------------------------------------------------------
do $$
declare
  v_msgs text := ''; v_tot int; v_bad int; r record;
  v_acct uuid; v_hd uuid; v_llc text; v_fac uuid; v_cust uuid; v_before bigint; v_mid bigint; v_after bigint;
  v_n1 text; v_n2 text; v_app jsonb; v_hdnum text; v_draft int;
begin
  select count(*), count(*) filter (where expect <> actual) into v_tot, v_bad from zz_cells;
  v_msgs := v_msgs || format(E'MATRIX: %s cells, %s differ from the proposal\n', v_tot, v_bad);
  for r in select persona||'/'||tbl||'/'||op||' expected '||expect||' got '||actual as m from zz_cells where expect <> actual order by seq limit 30 loop
    v_msgs := v_msgs || '  DIFF ' || r.m || E'\n';
  end loop;
  v_msgs := v_msgs || format(E'REAL SEATS: %s, of which %s matched a canAccess-generated shape; SYNTHETIC logins: %s (one per generated row); expected-compose true for %s of them\n',
    (select count(*) from zz_p where key like 'REAL%'), (select count(*) from zz_p where key like 'REAL%' and can_compose is not null),
    (select count(*) from zz_p where key like 'SYN:%' and key <> 'SYN:NOPROFILE'), (select count(*) from zz_p where key like 'SYN:%' and can_compose));
  for r in select persona,
        bool_or(tbl='billing_contact' and op='select' and actual='allowed') reads_contacts,
        bool_or(tbl='billing_contact' and op in ('insert','update','delete') and actual='allowed') writes_contacts,
        bool_or(tbl='invoice_sequence' and actual='allowed') touches_counter,
        count(*) filter (where actual like 'ERROR%') errs
      from zz_cells where persona like 'REAL%' group by persona order by min(seq) loop
    v_msgs := v_msgs || format(E'  REAL SEAT %-34s reads billing contacts: %s | changes them: %s | touches invoice counters: %s | probe errors: %s\n',
      r.persona, r.reads_contacts, r.writes_contacts, r.touches_counter, r.errs);
  end loop;

  -- invoice numbers, as the owner reads the counter
  select uid into v_acct from zz_p where key like 'REAL%:accounting_manager' order by seq limit 1;
  select uid into v_hd from zz_p where key = 'SYN:HD';
  select f.llc_id, f.id into v_llc, v_fac from public.facility f join public.llc l on l.llc_id = f.llc_id where f.llc_id is not null order by f.id limit 1;
  select id into v_cust from public.accounting_customer order by id limit 1;
  select coalesce(sum(last_seq), 0) into v_before from public.invoice_sequence;
  perform set_config('request.jwt.claims', json_build_object('sub', v_acct, 'role', 'authenticated', 'email', 'zzfu-proof@example.invalid')::text, true);
  perform set_config('request.jwt.claim.sub', v_acct::text, true);
  perform set_config('test.uid', v_acct::text, true);
  execute 'set local role authenticated';
  begin
    v_n1 := public.claim_invoice_number(v_llc, extract(year from now())::int);
    v_n2 := public.claim_invoice_number(v_llc, extract(year from now())::int);
    v_app := public.claim_invoice_number(v_fac, v_cust, (now() at time zone 'America/Los_Angeles')::date);
  exception when others then
    v_msgs := v_msgs || E'INVOICE NUMBERS: FAILED as an accounting manager: ' || sqlstate || ' ' || left(sqlerrm, 160) || E'\n';
  end;
  execute 'reset role';
  select coalesce(sum(last_seq), 0) into v_mid from public.invoice_sequence;
  select count(*) into v_draft from public.accounting_invoice where number = v_app->>'invoice_number' and status = 'draft';
  v_msgs := v_msgs || format(E'INVOICE NUMBERS as an accounting manager (table closed to everyone): text function gave %s then %s; the app function gave %s (a draft invoice exists: %s); counters moved by %s (expected 3)\n',
    v_n1, v_n2, v_app->>'invoice_number', v_draft = 1, v_mid - v_before);
  perform set_config('request.jwt.claims', json_build_object('sub', v_hd, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_hd::text, true);
  perform set_config('test.uid', v_hd::text, true);
  execute 'set local role authenticated';
  begin v_hdnum := public.claim_invoice_number(v_llc, extract(year from now())::int); exception when others then v_hdnum := 'REFUSED ' || sqlstate; end;
  execute 'reset role';
  select coalesce(sum(last_seq), 0) into v_after from public.invoice_sequence;
  v_msgs := v_msgs || format(E'INVOICE NUMBERS as a Home Director (outside the gate; callable today, unchanged by this PR): %s; counters moved by %s more\n', v_hdnum, v_after - v_mid);
  execute 'set local role authenticated';
  begin perform 1 from public.invoice_sequence; v_msgs := v_msgs || E'DIRECT READ of invoice_sequence as the last caller: ALLOWED (unexpected)\n';
  exception when others then v_msgs := v_msgs || E'DIRECT READ of invoice_sequence as a signed-in login: refused ' || sqlstate || E'\n'; end;
  execute 'reset role';

  v_msgs := v_msgs || format(E'POLICIES: invoice_sequence=%s (expected 0), billing_contact=%s (expected 4); invoice_sequence row security on=%s; authenticated privileges on invoice_sequence=%s\n',
    (select count(*) from pg_policy where polrelid = 'public.invoice_sequence'::regclass),
    (select count(*) from pg_policy where polrelid = 'public.billing_contact'::regclass),
    (select relrowsecurity from pg_class where oid = 'public.invoice_sequence'::regclass),
    (select count(*) from information_schema.role_table_grants where table_schema='public' and table_name='invoice_sequence' and grantee in ('authenticated','anon','PUBLIC')));
  v_msgs := v_msgs || format(E'GATE FUNCTION can_read_billing_contacts: anon can execute=%s, authenticated can execute=%s, PUBLIC has execute=%s (expected f / t / f)\n',
    has_function_privilege('anon','public.can_read_billing_contacts()','execute'),
    has_function_privilege('authenticated','public.can_read_billing_contacts()','execute'),
    exists (select 1 from pg_proc p, aclexplode(p.proacl) x where p.oid = 'public.can_read_billing_contacts()'::regprocedure and x.grantee = 0));
  raise exception E'DRY RUN REPORT (everything is rolled back)\n%', v_msgs;
end $$;
