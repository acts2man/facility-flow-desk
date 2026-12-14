#!/usr/bin/env python3
"""Builds the rolled-back live proof for 20261212190500_document_requirements.sql as ONE batch.

    begin;  <snapshot of the overseer + staff-file functions>  <the migration's own statements, comments removed>
            <one DO block: measure every login as itself>  <RAISE EXCEPTION report>  rollback;

The report is an exception, so the transaction aborts and nothing persists. Every write probe runs in its own sub-transaction that is
rolled back on purpose (SQLSTATE PR001). The switch and the requirement rows are turned ON only inside that aborted transaction, to
measure the function with real data. No PIN is read, no document row is written. Logins are named by ROLE and first 8 id characters.

Usage: python3 assemble.py <outdir>   ->   <outdir>/batch.sql
"""
import glob, os, re, sys

here = os.path.dirname(os.path.abspath(__file__))
mig = glob.glob(os.path.join(here, "..", "..", "migrations", "*_document_requirements.sql"))[0]
out = sys.argv[1]
os.makedirs(out, exist_ok=True)
mig2 = glob.glob(os.path.join(here, "..", "..", "migrations", "*_staff_files_lock.sql"))[0]
part2 = "\n".join(l for l in open(mig2, encoding="utf-8").read().splitlines()
                  if not re.match(r"^\s*--", l) and not re.match(r"^\s*notify\b", l))
body = "\n".join(l for l in open(mig, encoding="utf-8").read().splitlines()
                 if not re.match(r"^\s*--", l) and not re.match(r"^\s*notify\b", l))

SEATS = [
    ("app_manager", "41e48971-5109-4b7f-b81c-02177f6cf06a"),
    ("executive_director A", "1648296e-5654-48ce-b713-6ebe983aa84a"),
    ("office_manager", "4e2c7f9b-da59-41a4-80e8-711fcaf3c0de"),
    ("compliance_manager (Team Lead) A", "00e331ef-95d2-4d7a-bed9-96900b569ccf"),
    ("home_director", "56e8c703-491b-4d22-98b5-cb982d92dd1a"),
    ("accounting_manager", "115f6bc1-ba33-400d-9dc2-c4a0e1c842e0"),
    ("resident_services_coordinator", "2d118e7e-a3c5-43d1-930e-699a13c570e0"),
    ("placement_agent A", "56359539-a9af-4918-92ba-e794e1e776f8"),
    ("home_overseer A", "afda7cd9-f4ac-4a54-9bdd-754637a61da6"),
    ("INACTIVE caregiver", "0591e9bb-18d4-41e9-857d-5457b8c0260f"),
]
vals = ",\n    ".join("('%s', '%s'::uuid)" % (l, u) for l, u in SEATS)
FNS = "('overseer_can_read_object','overseer_can_add_object','overseer_can_change_object','overseer_lock_applies','can_use_staff_files','staff_files_role_allowed','is_staff_file_object','_can_access_ssn','_can_access_sensitive_docs')"

sql = f"""begin;
-- Part 2 migration first (Part 3's staff check calls can_use_staff_files(), which is not live until Part 2 merges)
{part2}

create temp table proof_fp (phase text, item text, val text);
create temp table proof_seat (label text, uid uuid);
insert into proof_seat values
    {vals};

insert into proof_fp
select 'BEFORE', 'fn ' || p.proname, md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in {FNS};
insert into proof_fp select 'BEFORE', 'policy count on care_home_file', count(*)::text from pg_policies where schemaname='public' and tablename='care_home_file';
insert into proof_fp select 'BEFORE', 'overseer_rule rows', count(*)::text from public.overseer_rule;

{body}

insert into proof_fp
select 'AFTER', 'fn ' || p.proname, md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in {FNS};
insert into proof_fp select 'AFTER', 'policy count on care_home_file', count(*)::text from pg_policies where schemaname='public' and tablename='care_home_file';
insert into proof_fp select 'AFTER', 'overseer_rule rows', count(*)::text from public.overseer_rule;

do $proof$
declare
  rep text := E'\\n'; r record; seat record;
  v_staff uuid; v_res uuid; exp_s int; exp_r int; n_staff_req int; n_res_req int;
  o_off text; o_on text; o_tbl text; t text; n int; chg int;
  anon_sel text; anon_fn text;
begin
  -- ---- seed facts (as the table owner) ----
  select count(*) filter (where kind='resident'), count(*) filter (where kind='staff') into n_res_req, n_staff_req from public.document_requirement;
  rep := rep || 'SEED rows: resident=' || n_res_req || ' staff=' || n_staff_req || ' | active rows=' || (select count(*) from public.document_requirement where active)
         || ' | switch value=' || coalesce((select value::text from public.overseer_rule where key='document_requirements_enabled'),'MISSING')
         || ' | document_requirements_enabled()=' || public.document_requirements_enabled() || E'\\n';
  rep := rep || 'RLS on=' || (select relrowsecurity from pg_class where oid='public.document_requirement'::regclass)
         || ' | policies=' || (select string_agg(cmd, ',' order by cmd) from pg_policies where tablename='document_requirement')
         || ' | anon/PUBLIC table privileges=' || (select count(*) from information_schema.role_table_grants where table_name='document_requirement' and table_schema='public' and grantee in ('anon','PUBLIC'))
         || ' | authenticated privileges=' || (select string_agg(privilege_type, ',' order by privilege_type) from information_schema.role_table_grants where table_name='document_requirement' and table_schema='public' and grantee='authenticated') || E'\\n';
  rep := rep || 'FUNCTION EXECUTE for anon: ' || (select string_agg(p.proname || '=' || has_function_privilege('anon', p.oid, 'execute'), ', ' order by p.proname)
         from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('missing_resident_documents','missing_staff_documents','document_requirements_enabled','can_manage_document_requirements')) || E'\\n';

  select s.id into v_staff from public.staff s where s.status='active' and exists (select 1 from public.care_home_file f where f.primary_entity_id = s.id::text) order by s.id limit 1;
  select r2.id into v_res from public.resident r2 where r2.status='active' and coalesce(r2.is_soft_deleted,false)=false order by r2.id limit 1;

  -- ---- switch OFF, every requirement inactive: each login asks both functions ----
  rep := rep || E'\\n-- STATE 1: shipped state (switch off, all rows inactive)\\n';
  for seat in select * from proof_seat order by label loop
    perform set_config('request.jwt.claims', json_build_object('sub', seat.uid, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    o_off := '';
    begin select count(*) into n from public.missing_staff_documents(v_staff); o_off := o_off || 'staff=rows' || n; exception when others then o_off := o_off || 'staff=' || sqlstate; end;
    begin select count(*) into n from public.missing_resident_documents(v_res); o_off := o_off || ' res=rows' || n; exception when others then o_off := o_off || ' res=' || sqlstate; end;
    begin select count(*) into n from public.document_requirement; o_tbl := 'table_rows=' || n; exception when others then o_tbl := 'table_rows=' || sqlstate; end;
    execute 'reset role';
    rep := rep || rpad(seat.label, 36) || o_off || ' | ' || o_tbl || E'\\n';
  end loop;

  -- ---- turn everything ON inside the aborted transaction, measure real answers ----
  update public.overseer_rule set value = 'true'::jsonb where key = 'document_requirements_enabled';
  update public.document_requirement set active = true;
  select count(*) into exp_s from public.document_requirement dr where dr.kind='staff' and dr.active
     and not exists (select 1 from public.care_home_file f where f.primary_entity_type='staff' and f.primary_entity_id=v_staff::text and f.card_title_or_source_group=dr.doc_type and nullif(btrim(coalesce(f.file_url,'')),'') is not null);
  select count(*) into exp_r from public.document_requirement dr where dr.kind='resident' and dr.active
     and not exists (select 1 from public.resident_document d where d.resident_id=v_res and d.document_type=dr.doc_type and nullif(btrim(coalesce(d.file_url,'')),'') is not null);
  rep := rep || E'\\n-- STATE 2: switch ON + all rows ACTIVE (temporary, rolled back). Expected by independent count: staff=' || exp_s || ' resident=' || exp_r || E'\\n';
  for seat in select * from proof_seat order by label loop
    perform set_config('request.jwt.claims', json_build_object('sub', seat.uid, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    o_on := '';
    begin select count(*) into n from public.missing_staff_documents(v_staff); o_on := o_on || 'staff=' || n || case when n = exp_s then '(=expected)' else '(DIFFERS)' end; exception when others then o_on := o_on || 'staff=' || sqlstate; end;
    begin select count(*) into n from public.missing_resident_documents(v_res); o_on := o_on || ' res=' || n || case when n = exp_r then '(=expected)' else '(DIFFERS)' end; exception when others then o_on := o_on || ' res=' || sqlstate; end;
    begin select count(*) into n from public.document_requirement; o_tbl := 'table_rows=' || n; exception when others then o_tbl := 'table_rows=' || sqlstate; end;
    -- write probes, each rolled back
    t := '';
    begin insert into public.document_requirement (kind, doc_type, label) values ('staff', 'proof-' || seat.label, 'x'); raise exception 'rb' using errcode = 'PR001'; exception when sqlstate 'PR001' then t := t || ' ins=ok'; when others then t := t || ' ins=' || sqlstate; end;
    begin update public.document_requirement set active = false where kind='staff'; get diagnostics chg = row_count; raise exception 'rb' using errcode = 'PR001'; exception when sqlstate 'PR001' then t := t || ' upd=rows' || chg; when others then t := t || ' upd=' || sqlstate; end;
    begin delete from public.document_requirement; raise exception 'rb' using errcode = 'PR001'; exception when sqlstate 'PR001' then t := t || ' del=ok'; when others then t := t || ' del=' || sqlstate; end;
    execute 'reset role';
    rep := rep || rpad(seat.label, 36) || o_on || ' | ' || o_tbl || ' |' || t || E'\\n';
  end loop;

  -- ---- signed-out caller ----
  execute 'set local role anon';
  begin select count(*) into n from public.document_requirement; anon_sel := 'rows' || n; exception when others then anon_sel := sqlstate; end;
  begin select count(*) into n from public.missing_staff_documents(v_staff); anon_fn := 'rows' || n; exception when others then anon_fn := sqlstate; end;
  execute 'reset role';
  rep := rep || E'\\nSIGNED-OUT (anon): table select=' || anon_sel || ' | missing_staff_documents=' || anon_fn || E'\\n';

  -- ---- byte-identical functions / unchanged policies ----
  select count(*) into chg from proof_fp b join proof_fp a on a.item = b.item and a.phase='AFTER' where b.phase='BEFORE' and b.item <> 'overseer_rule rows' and a.val is distinct from b.val;
  rep := rep || E'\\nFUNCTIONS CHECKED BEFORE vs AFTER (md5 of definition): ' || (select count(*) from proof_fp where phase='BEFORE' and item like 'fn %')
         || ' | DIFFERENT=' || chg || ' | overseer_can_read_object/add/change/overseer_lock_applies included | care_home_file policy count ' || (select val from proof_fp where phase='BEFORE' and item='policy count on care_home_file') || '->' || (select val from proof_fp where phase='AFTER' and item='policy count on care_home_file') || ' | overseer_rule rows ' || (select val from proof_fp where phase='BEFORE' and item='overseer_rule rows') || '->' || (select val from proof_fp where phase='AFTER' and item='overseer_rule rows') || ' (+1 is the new switch row)' || E'\\n';
  raise exception 'PROOF REPORT (rolled back, nothing kept):%', rep;
end $proof$;
rollback;
"""
open(os.path.join(out, "batch.sql"), "w", encoding="utf-8").write(sql)
print("wrote", os.path.join(out, "batch.sql"), len(sql))
