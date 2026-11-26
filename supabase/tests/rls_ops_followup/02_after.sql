-- AFTER the migration: every persona x table x command, expectations written from the proposal (NOT derived from the new function),
-- the invoice-number functions as a finance seat and as a seat outside the gate, signed out, service_role, and the rollback.
\set ON_ERROR_STOP 1
create temp table zz_cells(seq serial, persona text, tbl text, op text, expect text, actual text);
grant all on zz_cells to public;
grant usage on sequence zz_cells_seq_seq to public;
create or replace function pg_temp.ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
grant execute on function pg_temp.ck(boolean, text) to public;
create or replace function pg_temp.probe(p_sql text) returns text language plpgsql as $f$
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
    else return 'ERROR ' || v_state || ' ' || left(v_msg, 80);
    end if;
  end;
end $f$;
grant execute on function pg_temp.probe(text) to public;

-- EXPECTED OUTCOMES, from the proposal ---------------------------------------------------------------------------------------------
--   WRITES (and the finance part of reads): the finance gate, re-derived below from role facts (this PR does not change it).
--   READS also: any login for which the app's canAccess(..., '/communications', additionalRoles, tabAccess) is true. That value is
--   zz_persona.can_compose, GENERATED from canAccess (compose_expectations.sql). No role list from the migration is copied here.
create or replace function pg_temp.has_tab(p zz_persona, pat text) returns boolean language sql as $$
  select exists (select 1 from jsonb_array_elements_text(coalesce(p.tabs,'[]'::jsonb)) t where t like pat) $$;
create or replace function pg_temp.fin(p zz_persona) returns boolean language sql as $$
  select coalesce(p.active and p.kind = 'auth' and (
        p.plat = 'admin'
     or p.depts ? 'accounting'
     or p.prim in ('app_manager','executive_director','office_manager','accounting_manager','resident_services_coordinator')
     or p.addl ?| array['accounting_manager','resident_services_coordinator']
     or pg_temp.has_tab(p, 'Finance') or pg_temp.has_tab(p, 'Bank Activity%')), false) $$;
create or replace function pg_temp.expect(p zz_persona, p_tbl text, p_op text) returns text language sql as $$
  select case
    when p.kind = 'anon' then 'blocked'
    when p_tbl = 'invoice_sequence' then 'blocked'
    when p_tbl = 'billing_contact' and p_op = 'select' then case when pg_temp.fin(p) or (p.active and p.can_compose) then 'allowed' else 'blocked' end
    when p_tbl = 'billing_contact' then case when pg_temp.fin(p) then 'allowed' else 'blocked' end
  end $$;
grant execute on function pg_temp.has_tab(zz_persona, text), pg_temp.fin(zz_persona), pg_temp.expect(zz_persona, text, text) to public;

create or replace function pg_temp.run_matrix(p_role text) returns void language plpgsql as $f$
declare p zz_persona; t text; op text; v_sql text; v_act text;
begin
  for p in select * from zz_persona where (p_role = 'anon') = (kind = 'anon') order by seq loop
    perform set_config('test.uid', coalesce(p.uid::text, ''), true);
    foreach t in array array['billing_contact','invoice_sequence'] loop
      foreach op in array array['select','insert','update','delete'] loop
        v_sql := case
          when t = 'billing_contact' and op = 'insert' then 'insert into public.billing_contact (name) values (''probe'')'
          when t = 'billing_contact' and op = 'update' then 'update public.billing_contact set notes = notes'
          when t = 'billing_contact' and op = 'delete' then 'delete from public.billing_contact'
          when t = 'invoice_sequence' and op = 'insert' then 'insert into public.invoice_sequence values (''LLC-9999'', 2026, 1)'
          when t = 'invoice_sequence' and op = 'update' then 'update public.invoice_sequence set last_seq = last_seq'
          when t = 'invoice_sequence' and op = 'delete' then 'delete from public.invoice_sequence'
          else format('select count(*) from public.%I', t) end;
        v_act := pg_temp.probe(v_sql);
        insert into zz_cells(persona, tbl, op, expect, actual)
          values (p.key, t, op, case when p_role = 'anon' then 'blocked' else pg_temp.expect(p, t, op) end, v_act);
      end loop;
    end loop;
  end loop;
end $f$;
grant execute on function pg_temp.run_matrix(text) to public;

set role authenticated;
select pg_temp.run_matrix('authenticated');
reset role;
set role anon;
select pg_temp.run_matrix('anon');
reset role;

do $$
declare bad int; tot int;
begin
  -- the inactive login and the login with no profile pass no arm, so they read nothing and write nothing (expectation function already says blocked)
  select count(*), count(*) filter (where expect <> actual) into tot, bad from zz_cells;
  if bad > 0 then
    raise exception 'FAIL % of % cells differ: %', bad, tot,
      (select string_agg(persona||'/'||tbl||'/'||op||' expected '||expect||' got '||actual, '; ') from (select * from zz_cells where expect <> actual order by seq limit 25) x);
  end if;
  raise notice 'PASS matrix: % persona x table x command cells all match the proposal', tot;
end $$;

-- Specific, plain-words checks ----------------------------------------------------------------------------------------------------
do $$
declare
  r zz_persona; v_acct uuid; v_hd uuid; v_place uuid; v_tl uuid; v_n bigint; v_a text; v_b text; v_c text; v_last int;
begin
  select uid into v_acct from zz_persona where key='ACCT';
  select uid into v_hd from zz_persona where key='HD';
  select uid into v_place from zz_persona where key='PLACE';
  select uid into v_tl from zz_persona where key='TEAMLEAD';

  -- invoice numbers: the owner-rights function keeps working while the table is closed
  perform pg_temp.ck(not has_table_privilege('authenticated','public.invoice_sequence','select') and not has_table_privilege('authenticated','public.invoice_sequence','insert')
                     and not has_table_privilege('authenticated','public.invoice_sequence','update') and not has_table_privilege('authenticated','public.invoice_sequence','delete'),
                     'invoice_sequence: the signed-in role holds no table privilege any more');
  perform pg_temp.ck(not has_table_privilege('anon','public.invoice_sequence','select'), 'invoice_sequence: signed-out holds no privilege');
  perform pg_temp.ck((select count(*) from pg_policy where polrelid = 'public.invoice_sequence'::regclass) = 0, 'invoice_sequence: no policy left, row security still on');
  perform pg_temp.ck((select relrowsecurity from pg_class where oid = 'public.invoice_sequence'::regclass), 'invoice_sequence: row security is ON');
  perform set_config('test.uid', v_acct::text, true);
  set local role authenticated;
  v_a := public.claim_invoice_number('LLC-0001', 2026);
  v_b := public.claim_invoice_number('LLC-0001', 2026);
  v_c := public.claim_invoice_number(gen_random_uuid(), gen_random_uuid())->>'invoice_number';
  reset role;
  perform pg_temp.ck(v_a = 'LLC0001-INV-2026-0042' and v_b = 'LLC0001-INV-2026-0043' and v_c = 'LLC0001-INV-2026-0044',
                     'invoice numbers: an accounting manager claims 0042, 0043, 0044 in order (' || v_a || ', ' || v_b || ', ' || v_c || ')');
  select last_seq into v_last from public.invoice_sequence where llc_id = 'LLC-0001' and year = 2026;
  perform pg_temp.ck(v_last = 44, 'invoice numbers: the counter moved to 44 behind the closed table');
  perform set_config('test.uid', v_hd::text, true);
  set local role authenticated;
  v_a := public.claim_invoice_number('LLC-0001', 2026);
  reset role;
  perform pg_temp.ck(v_a = 'LLC0001-INV-2026-0045', 'invoice numbers: a seat outside the gate can still call the function, exactly as before (unchanged; see the PR note)');
  set local role authenticated;
  perform set_config('test.uid', v_acct::text, true);
  begin perform 1 from public.invoice_sequence; perform pg_temp.ck(false, 'a finance seat read invoice_sequence'); exception when insufficient_privilege then perform pg_temp.ck(true, 'invoice_sequence: even a finance seat is refused (42501) when it reads the table directly'); end;
  reset role;

  -- billing_contact
  perform pg_temp.ck((select count(*) from pg_policy where polrelid = 'public.billing_contact'::regclass) = 4, 'billing_contact: exactly four policies (one per command)');
  perform pg_temp.ck(not exists (select 1 from pg_policy p where p.polrelid = 'public.billing_contact'::regclass and (pg_get_expr(p.polqual,p.polrelid) = 'true' or pg_get_expr(p.polwithcheck,p.polrelid) = 'true')), 'billing_contact: no literal-true policy left');
  perform set_config('test.uid', v_place::text, true);
  set local role authenticated;
  select count(*) into v_n from public.billing_contact; perform pg_temp.ck(v_n = 1, 'billing_contact: a placement agent still READS it (the composer keeps working)');
  update public.billing_contact set notes = 'by placement'; get diagnostics v_n = row_count;
  perform pg_temp.ck(v_n = 0, 'billing_contact: a placement agent can no longer CHANGE it');
  reset role;
  perform set_config('test.uid', v_tl::text, true);
  set local role authenticated;
  select count(*) into v_n from public.billing_contact; perform pg_temp.ck(v_n = 1, 'billing_contact: a Team Lead still READS it');
  delete from public.billing_contact; get diagnostics v_n = row_count; perform pg_temp.ck(v_n = 0, 'billing_contact: a Team Lead can no longer DELETE it');
  reset role;
  perform set_config('test.uid', v_acct::text, true);
  set local role authenticated;
  update public.billing_contact set notes = 'by finance'; get diagnostics v_n = row_count; perform pg_temp.ck(v_n = 1, 'billing_contact: an accounting manager can still CHANGE it');
  reset role;
  perform pg_temp.ck((select notes from public.billing_contact limit 1) = 'by finance', 'billing_contact: only the finance change landed');

  -- the reviewer's defect cases, read as the logins themselves (expected values come from canAccess, see zz_persona.can_compose)
  for r in select * from zz_persona where key in ('HD_ADDL_APP','HD_ADDL_ED','HD_ADDL_OM','HD_ADDL_CM','HD_ADDL_ALL_BLANKET','NOROLE_TAB','NOROLE_ROW_ADDL_TAB','CARE_PLACE_ADDL','CARE_IT_ADDL','HD_COMMS_TAB') order by key loop
    perform set_config('test.uid', r.uid::text, true);
    set local role authenticated;
    select count(*) into v_n from public.billing_contact;
    reset role;
    perform pg_temp.ck((v_n = 1) = r.can_compose, format('billing_contact read for %s = canAccess says %s (read %s row)', r.key, r.can_compose, v_n));
  end loop;

  -- service_role and the gate function
  set local role service_role;
  select count(*) into v_n from public.invoice_sequence; perform pg_temp.ck(v_n = 1, 'service_role still reads invoice_sequence');
  select count(*) into v_n from public.billing_contact; perform pg_temp.ck(v_n = 1, 'service_role still reads billing_contact');
  reset role;
  perform pg_temp.ck(not has_function_privilege('anon','public.can_read_billing_contacts()','execute'), 'gate: anon cannot execute can_read_billing_contacts');
  perform pg_temp.ck(has_function_privilege('authenticated','public.can_read_billing_contacts()','execute'), 'gate: signed-in policies can still call it');
  perform pg_temp.ck(not exists (select 1 from pg_proc p, aclexplode(p.proacl) x where p.oid = 'public.can_read_billing_contacts()'::regprocedure and x.grantee = 0), 'gate: PUBLIC has no execute right');
  perform pg_temp.ck((select provolatile = 's' and prosecdef from pg_proc where oid = 'public.can_read_billing_contacts()'::regprocedure), 'gate: read-only (STABLE) and runs as owner');
end $$;
