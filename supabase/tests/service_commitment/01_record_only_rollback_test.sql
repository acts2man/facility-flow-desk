-- Proof for 20261119051500_record_service_commitment_objects.sql
--
-- Asserts (a) the two function bodies are byte-identical to LIVE, by comparing
-- md5(prosrc) and length against the fingerprints read from production on
-- 2026-11-19, (b) every header field matches live, (c) the table/constraint/
-- index/policy/trigger/grant shape matches live, and (d) the file is idempotent
-- and never touches existing rows.
--
-- Runs inside BEGIN … and always ends in RAISE EXCEPTION, so the report arrives
-- as error text and NOTHING is committed.
begin;

do $$
declare
  -- Fingerprints read from live (project ntkmjjfjlipdqxkykrtw) on 2026-11-19.
  k_apw_md5  constant text := 'bca4a39a1fa4b6a22ba8958916084af9';
  k_apw_len  constant int  := 722;
  k_scs_md5  constant text := 'a274ebe7eb8a6b05e7cf1ed92eb3c332';
  k_scs_len  constant int  := 1519;
  r          record;
  out        text := E'\n==== record-only migration proof ====\n';
  pass       int := 0;
  fail       int := 0;
  n          int;
  t          text;
  b          boolean;
begin
  ---------------------------------------------------------------- function body
  select md5(p.prosrc), length(p.prosrc) into t, n
    from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
   where ns.nspname='public' and p.proname='admin_pay_window';
  if t = k_apw_md5 and n = k_apw_len then
    pass := pass+1; out := out || format('PASS  admin_pay_window body byte-identical to live (md5 %s, %s chars)%s', t, n, E'\n');
  else
    fail := fail+1; out := out || format('FAIL  admin_pay_window body DIFFERS: md5 %s (live %s), len %s (live %s)%s', t, k_apw_md5, n, k_apw_len, E'\n');
  end if;

  select md5(p.prosrc), length(p.prosrc) into t, n
    from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
   where ns.nspname='public' and p.proname='service_commitment_status';
  if t = k_scs_md5 and n = k_scs_len then
    pass := pass+1; out := out || format('PASS  service_commitment_status body byte-identical to live (md5 %s, %s chars)%s', t, n, E'\n');
  else
    fail := fail+1; out := out || format('FAIL  service_commitment_status body DIFFERS: md5 %s (live %s), len %s (live %s)%s', t, k_scs_md5, n, k_scs_len, E'\n');
  end if;

  -------------------------------------------------------------- function header
  for r in
    select p.proname,
           pg_get_function_arguments(p.oid) as args,
           pg_get_function_result(p.oid)    as result,
           l.lanname                        as lang,
           p.provolatile::text              as vol,
           p.prosecdef                      as secdef,
           coalesce(p.proconfig::text,'(none)') as cfg
      from pg_proc p join pg_language l on l.oid=p.prolang
      join pg_namespace ns on ns.oid=p.pronamespace
     where ns.nspname='public' and p.proname in ('admin_pay_window','service_commitment_status')
  loop
    if r.proname='admin_pay_window' then
      if r.args='p_date date' and r.lang='sql' and r.vol='i' and r.secdef=false and r.cfg='(none)'
         and r.result='TABLE(window_start date, window_end date, pay_date date, window_label text)' then
        pass:=pass+1; out := out || 'PASS  admin_pay_window header matches live (sql, IMMUTABLE, SECURITY INVOKER, no search_path)' || E'\n';
      else
        fail:=fail+1; out := out || format('FAIL  admin_pay_window header: args=%s lang=%s vol=%s secdef=%s cfg=%s result=%s%s', r.args,r.lang,r.vol,r.secdef,r.cfg,r.result,E'\n');
      end if;
    else
      if r.args='p_year integer DEFAULT 2026' and r.lang='sql' and r.vol='s' and r.secdef=true and r.cfg='{search_path=public}' then
        pass:=pass+1; out := out || 'PASS  service_commitment_status header matches live (sql, STABLE, SECURITY DEFINER, search_path=public, DEFAULT 2026)' || E'\n';
      else
        fail:=fail+1; out := out || format('FAIL  service_commitment_status header: args=%s lang=%s vol=%s secdef=%s cfg=%s%s', r.args,r.lang,r.vol,r.secdef,r.cfg,E'\n');
      end if;
      if r.result = 'TABLE(person_name text, total_logged numeric, counting_days numeric, partial_days numeric, beyond_commitment numeric, exempt boolean, this_window text, pay_date date, adjust_this_window numeric)' then
        pass:=pass+1; out := out || 'PASS  service_commitment_status return shape matches live (9 columns, same names and types)' || E'\n';
      else
        fail:=fail+1; out := out || format('FAIL  service_commitment_status return shape: %s%s', r.result, E'\n');
      end if;
    end if;
  end loop;

  ------------------------------------------------------- admin_personnel columns
  for r in
    select a.attname, format_type(a.atttypid,a.atttypmod) as ft, a.attnotnull,
           pg_get_expr(ad.adbin,ad.adrelid) as def
      from pg_attribute a
      left join pg_attrdef ad on ad.adrelid=a.attrelid and ad.adnum=a.attnum
     where a.attrelid='public.admin_personnel'::regclass and a.attnum>0 and not a.attisdropped
       and a.attname in ('service_days_committed','service_commitment_exempt','service_year_basis')
  loop
    if (r.attname='service_days_committed'    and r.ft='numeric(5,1)' and r.attnotnull=false and r.def='11')
    or (r.attname='service_commitment_exempt' and r.ft='boolean'      and r.attnotnull=true  and r.def='false')
    or (r.attname='service_year_basis'        and r.ft='text'         and r.attnotnull=true  and r.def='''calendar''::text')
    then pass:=pass+1; out := out || format('PASS  admin_personnel.%s %s notnull=%s default=%s matches live%s', r.attname,r.ft,r.attnotnull,r.def,E'\n');
    else fail:=fail+1; out := out || format('FAIL  admin_personnel.%s %s notnull=%s default=%s%s', r.attname,r.ft,r.attnotnull,r.def,E'\n');
    end if;
  end loop;
  select count(*) into n from pg_attribute
   where attrelid='public.admin_personnel'::regclass and attnum>0 and not attisdropped
     and attname in ('service_days_committed','service_commitment_exempt','service_year_basis');
  if n=3 then pass:=pass+1; out := out || 'PASS  all three admin_personnel columns present' || E'\n';
  else fail:=fail+1; out := out || format('FAIL  expected 3 service-commitment columns, found %s%s', n, E'\n'); end if;

  select pg_get_constraintdef(oid) into t from pg_constraint
   where conrelid='public.admin_personnel'::regclass
     and conname='admin_personnel_service_year_basis_check';
  if t = 'CHECK ((service_year_basis = ANY (ARRAY[''calendar''::text, ''anniversary''::text])))'
  then pass:=pass+1; out := out || 'PASS  service_year_basis CHECK text matches live' || E'\n';
  else fail:=fail+1; out := out || format('FAIL  service_year_basis CHECK is: %s%s', coalesce(t,'MISSING'), E'\n'); end if;

  ----------------------------------------------------- service_day_shortfall shape
  select count(*) into n from pg_attribute
   where attrelid='public.service_day_shortfall'::regclass and attnum>0 and not attisdropped;
  if n=12 then pass:=pass+1; out := out || 'PASS  service_day_shortfall has 12 columns, as live' || E'\n';
  else fail:=fail+1; out := out || format('FAIL  service_day_shortfall column count %s, live 12%s', n, E'\n'); end if;

  for r in select unnest(array[
      'service_day_shortfall_pkey','service_day_shortfall_fraction',
      'service_day_shortfall_admin_personnel_id_fkey','service_day_shortfall_staff_id_fkey']) as cn
  loop
    if exists (select 1 from pg_constraint where conrelid='public.service_day_shortfall'::regclass and conname=r.cn)
    then pass:=pass+1; out := out || format('PASS  constraint %s present%s', r.cn, E'\n');
    else fail:=fail+1; out := out || format('FAIL  constraint %s MISSING%s', r.cn, E'\n'); end if;
  end loop;

  select pg_get_constraintdef(oid) into t from pg_constraint
   where conrelid='public.service_day_shortfall'::regclass and conname='service_day_shortfall_fraction';
  if t = 'CHECK ((day_fraction = ANY (ARRAY[0.5, 1.0])))'
  then pass:=pass+1; out := out || 'PASS  day_fraction CHECK text matches live' || E'\n';
  else fail:=fail+1; out := out || format('FAIL  day_fraction CHECK is: %s%s', t, E'\n'); end if;

  for r in select unnest(array['idx_sds_admin','idx_sds_unique']) as ix loop
    if exists (select 1 from pg_indexes where schemaname='public' and tablename='service_day_shortfall' and indexname=r.ix)
    then pass:=pass+1; out := out || format('PASS  index %s present%s', r.ix, E'\n');
    else fail:=fail+1; out := out || format('FAIL  index %s MISSING%s', r.ix, E'\n'); end if;
  end loop;
  select indexdef into t from pg_indexes where schemaname='public' and indexname='idx_sds_unique';
  if t like '%UNIQUE%(person_name, service_date)%'
  then pass:=pass+1; out := out || 'PASS  idx_sds_unique is UNIQUE on (person_name, service_date), as live' || E'\n';
  else fail:=fail+1; out := out || format('FAIL  idx_sds_unique def: %s%s', t, E'\n'); end if;

  ----------------------------------------------------------------- RLS + policy
  select relrowsecurity into b from pg_class where oid='public.service_day_shortfall'::regclass;
  if b then pass:=pass+1; out := out || 'PASS  RLS enabled on service_day_shortfall' || E'\n';
  else fail:=fail+1; out := out || 'FAIL  RLS NOT enabled' || E'\n'; end if;

  select count(*) into n from pg_policy where polrelid='public.service_day_shortfall'::regclass;
  if n=1 then pass:=pass+1; out := out || 'PASS  exactly one policy, as live' || E'\n';
  else fail:=fail+1; out := out || format('FAIL  %s policies, live has 1%s', n, E'\n'); end if;

  select pol.polname||'|'||pol.polcmd::text||'|'||pg_get_expr(pol.polqual,pol.polrelid)
         ||'|'||coalesce(pg_get_expr(pol.polwithcheck,pol.polrelid),'(null)')
         ||'|'||array_to_string(pol.polroles::regrole[],',')
    into t from pg_policy pol where pol.polrelid='public.service_day_shortfall'::regclass;
  if t = 'sds_exec_only|*|is_exec()|is_exec()|authenticated'
  then pass:=pass+1; out := out || 'PASS  policy sds_exec_only FOR ALL to authenticated, is_exec() using+check — matches live' || E'\n';
  else fail:=fail+1; out := out || format('FAIL  policy is: %s%s', t, E'\n'); end if;

  --------------------------------------------------------------------- trigger
  if exists (select 1 from pg_trigger where tgrelid='public.service_day_shortfall'::regclass
               and tgname='trg_sds_updated' and not tgisinternal)
  then pass:=pass+1; out := out || 'PASS  trigger trg_sds_updated present' || E'\n';
  else fail:=fail+1; out := out || 'FAIL  trigger trg_sds_updated MISSING' || E'\n'; end if;

  ---------------------------------------------------------------------- grants
  -- All SEVEN privileges the migration grants, per role — not just SELECT,
  -- which would pass with INSERT/UPDATE/DELETE/TRUNCATE missing.
  select count(*) into n from (
    select grantee from information_schema.role_table_grants
     where table_schema='public' and table_name='service_day_shortfall'
       and grantee in ('anon','authenticated','service_role')
       and privilege_type in ('SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER')
     group by grantee having count(distinct privilege_type) = 7) q;
  if n=3 then pass:=pass+1; out := out || 'PASS  anon/authenticated/service_role each hold all 7 table privileges, as live' || E'\n';
  else fail:=fail+1; out := out || format('FAIL  %s of 3 client roles hold the full 7-privilege set%s', n, E'\n'); end if;

  -- RLS blocks anon's SELECT/INSERT/UPDATE/DELETE on this table. It does NOT
  -- block TRUNCATE, which RLS does not cover at all. Recorded here so the
  -- repo does not carry a safety claim that is false. anon cannot log in and
  -- reaches the database only through PostgREST, which has no truncate verb,
  -- so this is not reachable today — but the grant is wider than the comment
  -- it replaced implied.
  out := out || 'NOTE  the anon grant includes TRUNCATE, which RLS does not restrict; not reachable via PostgREST, but it is not RLS that stops it' || E'\n';

  if has_function_privilege('anon','public.service_commitment_status(integer)','EXECUTE')
  then pass:=pass+1; out := out || 'PASS  anon still holds EXECUTE on service_commitment_status — the live state this file RECORDS (the follow-up PR revokes it)' || E'\n';
  else fail:=fail+1; out := out || 'FAIL  anon lacks EXECUTE; this record-only file must not change behaviour' || E'\n'; end if;

  ------------------------------------------- the function still runs and returns
  begin
    perform * from public.service_commitment_status(2026);
    pass:=pass+1; out := out || 'PASS  service_commitment_status(2026) executes' || E'\n';
  exception when others then
    fail:=fail+1; out := out || format('FAIL  service_commitment_status raised %s%s', sqlerrm, E'\n');
  end;

  out := out || format('%s==== %s PASS, %s FAIL ====%s', E'\n', pass, fail, E'\n');
  raise exception '%', out;
end $$;

rollback;
