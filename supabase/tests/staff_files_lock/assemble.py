#!/usr/bin/env python3
"""Builds the live proof for 20261212190400_staff_files_lock.sql as SHORT batches, one login group each.

Every batch is
    begin;
      <measure every login as itself: what it can read and write>
      <the migration's own statements, comment lines removed>
      <measure every login again>
      <a DO block that RAISEs the before / after report>
    rollback;
The report is raised as an exception, so the transaction aborts and nothing persists even if the rollback line is never
reached. Every write probe runs inside its own sub-transaction that is rolled back on purpose (SQLSTATE PR001), so no probe
changes the count the next probe sees. Nothing is inserted, updated or deleted for good, no PIN is read or set (the PIN-locked
probes ask the gate function only), and the only DDL is the migration itself and one temp table, both inside the aborted
transaction.

Logins are named by ROLE and the first 8 characters of their user id only. No names, no e-mail addresses.

Usage:  python3 assemble.py <outdir>   ->   <outdir>/group_{keepers,others}.sql   (+ <outdir>/roles.sql, the role-level table)
"""
import glob
import os
import re
import sys

here = os.path.dirname(os.path.abspath(__file__))
mig_path = glob.glob(os.path.join(here, "..", "..", "migrations", "*_staff_files_lock.sql"))[0]
out = sys.argv[1]
os.makedirs(out, exist_ok=True)

# The migration with comment lines and the notify line removed (what actually runs).
body = "\n".join(
    ln for ln in open(mig_path, encoding="utf-8").read().splitlines()
    if not re.match(r"^\s*--", ln) and not re.match(r"^\s*notify\b", ln)
)

# (label, user id). Read from live user_profile + functional_assignment on 2026-12-12 (role names only).
KEEPERS = [
    ("app_manager", "41e48971-5109-4b7f-b81c-02177f6cf06a"),
    ("executive_director A", "1648296e-5654-48ce-b713-6ebe983aa84a"),
    ("executive_director B (operations token)", "7c46209b-2489-4f63-a2eb-8dacb8e0f1a0"),
    ("executive_director C", "d3010beb-6d93-410c-a540-d596848d8e50"),
    ("office_manager", "4e2c7f9b-da59-41a4-80e8-711fcaf3c0de"),
    ("compliance_manager (Team Lead) A", "00e331ef-95d2-4d7a-bed9-96900b569ccf"),
    ("compliance_manager (Team Lead) B", "89ee67c1-c54a-499b-856b-17b54e37dea9"),
    ("home_director", "56e8c703-491b-4d22-98b5-cb982d92dd1a"),
    ("accounting_manager", "115f6bc1-ba33-400d-9dc2-c4a0e1c842e0"),
    ("resident_services_coordinator", "2d118e7e-a3c5-43d1-930e-699a13c570e0"),
]
OTHERS = [
    ("placement_agent A", "56359539-a9af-4918-92ba-e794e1e776f8"),
    ("placement_agent B", "cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b"),
    ("home_overseer (test login)", "9951dc70-566d-4dca-af54-24f110540de3"),
    ("home_overseer A", "afda7cd9-f4ac-4a54-9bdd-754637a61da6"),
    ("home_overseer B", "bfbe687a-fc4e-4089-a85c-ed788e33f0f2"),
    ("home_overseer C", "ee98cddc-9d87-403a-8aca-85ce4a9064f1"),
    ("home_overseer D", "fb7c36ca-93b7-4be0-b627-b5499df59b7f"),
    ("INACTIVE caregiver", "0591e9bb-18d4-41e9-857d-5457b8c0260f"),
    ("INACTIVE home_admin", "06e47972-6378-461c-8706-4d1204a95267"),
    ("INACTIVE it_department", "5a778935-69e0-4545-b5bb-112dea730ab9"),
    ("INACTIVE no functional role A", "1a004f34-f3ce-4dc6-b578-250056e40624"),
    ("INACTIVE no functional role B", "9e7213a0-728c-446f-bcc6-9d6c06170b7d"),
]

# One probe block, emitted twice (BEFORE / AFTER). {phase} is replaced.
PROBE = r"""
create function pg_temp.proof_probe(p_phase text) returns void language plpgsql as $probe$
declare
  r record;
  v_row   uuid;     -- one real staff row of care_home_file
  v_sid   text;     -- its staff id
  v_sobj  text;     -- one real object in a staff folder
  v_oobj  text;     -- one real object in a NON-staff folder
  v_staff_objs text[];
  v_other_objs text[];
  n_rows int; n_sobj int; n_oobj int; n int;
  gate text; w_upd text; w_ins_staff text; w_ins_other text; w_del text;
  s_upd text; s_ins_staff text; s_ins_other text; s_del text; s_upd_other text;
  ssn text; docs text; sens text;
begin
  select id, primary_entity_id into v_row, v_sid from public.care_home_file where primary_entity_type = 'staff' order by id limit 1;
  select array_agg(o.name order by o.name) into v_staff_objs from storage.objects o
   where o.bucket_id = 'care-home-files'
     and (exists (select 1 from public.staff s where s.id::text = split_part(o.name, '/', 1))
          or exists (select 1 from public.care_home_file f where f.primary_entity_type = 'staff' and f.primary_entity_id = split_part(o.name, '/', 1)));
  select array_agg(o.name order by o.name) into v_other_objs from storage.objects o
   where o.bucket_id = 'care-home-files' and not (o.name = any (v_staff_objs));
  v_sobj := v_staff_objs[1];
  v_oobj := v_other_objs[1];

  for r in select * from proof_seat order by label loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.uid, 'role', 'authenticated')::text, true);
    perform set_config('storage.allow_delete_query', 'true', true);
    execute 'set local role authenticated';

    -- the gate itself (does not exist before the migration)
    begin gate := case when public.can_use_staff_files() then 'YES' else 'no' end;
      exception when others then gate := 'n/a'; end;

    -- READS
    begin select count(*) into n_rows from public.care_home_file where primary_entity_type = 'staff'; exception when others then n_rows := -1; end;
    begin execute 'select count(*) from storage.objects where bucket_id = ''care-home-files'' and name = any($1)' into n_sobj using v_staff_objs; exception when others then n_sobj := -1; end;
    begin execute 'select count(*) from storage.objects where bucket_id = ''care-home-files'' and name = any($1)' into n_oobj using v_other_objs; exception when others then n_oobj := -1; end;

    -- WRITES to care_home_file (each in a sub-transaction rolled back on purpose)
    begin begin
      update public.care_home_file set file_name = file_name where id = v_row; get diagnostics n = row_count;
      w_upd := n || ' row(s)'; raise exception 'rollback probe' using errcode = 'PR001';
    exception when others then if sqlstate <> 'PR001' then w_upd := 'refused ' || sqlstate; end if; end; end;
    begin begin
      insert into public.care_home_file (file_name, primary_entity_type, primary_entity_id) values ('proof.pdf', 'staff', v_sid);
      w_ins_staff := 'allowed'; raise exception 'rollback probe' using errcode = 'PR001';
    exception when others then if sqlstate <> 'PR001' then w_ins_staff := 'refused ' || sqlstate; end if; end; end;
    begin begin
      insert into public.care_home_file (file_name, primary_entity_type, primary_entity_id) values ('proof.pdf', 'daily-ops-proof', v_sid);
      w_ins_other := 'allowed'; raise exception 'rollback probe' using errcode = 'PR001';
    exception when others then if sqlstate <> 'PR001' then w_ins_other := 'refused ' || sqlstate; end if; end; end;
    begin begin
      delete from public.care_home_file where id = v_row; get diagnostics n = row_count;
      w_del := n || ' row(s)'; raise exception 'rollback probe' using errcode = 'PR001';
    exception when others then if sqlstate <> 'PR001' then w_del := 'refused ' || sqlstate; end if; end; end;

    -- WRITES to the bucket's object table
    begin begin
      update storage.objects set name = name where bucket_id = 'care-home-files' and name = v_sobj; get diagnostics n = row_count;
      s_upd := n || ' row(s)'; raise exception 'rollback probe' using errcode = 'PR001';
    exception when others then if sqlstate <> 'PR001' then s_upd := 'refused ' || sqlstate; end if; end; end;
    begin begin
      insert into storage.objects (bucket_id, name) values ('care-home-files', v_sid || '/proof-upload.pdf');
      s_ins_staff := 'allowed'; raise exception 'rollback probe' using errcode = 'PR001';
    exception when others then if sqlstate <> 'PR001' then s_ins_staff := 'refused ' || sqlstate; end if; end; end;
    begin begin
      insert into storage.objects (bucket_id, name) values ('care-home-files', gen_random_uuid()::text || '/proof-upload.pdf');
      s_ins_other := 'allowed'; raise exception 'rollback probe' using errcode = 'PR001';
    exception when others then if sqlstate <> 'PR001' then s_ins_other := 'refused ' || sqlstate; end if; end; end;
    begin begin
      delete from storage.objects where bucket_id = 'care-home-files' and name = v_sobj; get diagnostics n = row_count;
      s_del := n || ' row(s)'; raise exception 'rollback probe' using errcode = 'PR001';
    exception when others then if sqlstate <> 'PR001' then s_del := 'refused ' || sqlstate; end if; end; end;
    begin begin
      update storage.objects set name = name where bucket_id = 'care-home-files' and name = v_oobj; get diagnostics n = row_count;
      s_upd_other := n || ' row(s)'; raise exception 'rollback probe' using errcode = 'PR001';
    exception when others then if sqlstate <> 'PR001' then s_upd_other := 'refused ' || sqlstate; end if; end; end;

    -- merged-decision gates (#1454 / #1455 / #1457): asked, never changed by this migration
    begin ssn := case when public._can_access_ssn() then 'YES' else 'no' end; exception when others then ssn := 'EXC ' || sqlstate; end;
    begin docs := (select string_agg(t || '=' || case when public.can_open_pin_locked_doc(t) then 'YES' else 'no' end, ' ')
                     from unnest(array['social_security_card','cheema_packet','w9','ach']) t);
      exception when others then docs := 'EXC ' || sqlstate; end;
    begin sens := coalesce((public.staff_sensitive_docs_list(v_sid::uuid))->>'success', 'null') || '/' ||
                  coalesce((public.staff_sensitive_docs_list(v_sid::uuid))->'doc_types'::text, '"-"'::jsonb)::text || '/' ||
                  coalesce((public.staff_sensitive_docs_list(v_sid::uuid))->>'error', '-');
      exception when others then sens := 'EXC ' || sqlstate; end;

    execute 'reset role';
    insert into proof_obs values (p_phase, r.label, jsonb_build_object(
      'gate', gate, 'rows', n_rows, 'obj_staff', n_sobj, 'obj_other', n_oobj,
      'tbl_upd', w_upd, 'tbl_ins_staff', w_ins_staff, 'tbl_ins_nonstaff', w_ins_other, 'tbl_del', w_del,
      'obj_upd', s_upd, 'obj_ins_staff', s_ins_staff, 'obj_ins_nonstaff', s_ins_other, 'obj_del', s_del, 'obj_upd_nonstaff', s_upd_other,
      'ssn_gate', ssn, 'pin_docs', docs, 'staff_docs_list', sens));
  end loop;
end $probe$;
"""

REPORT = r"""
do $report$
declare
  r record; rep text := E'\n'; tot_rows int; tot_sobj int; tot_oobj int;
  b jsonb; a jsonb; keys text[] := array['rows','obj_staff','obj_other','tbl_upd','tbl_ins_staff','tbl_ins_nonstaff','tbl_del','obj_upd','obj_ins_staff','obj_ins_nonstaff','obj_del','obj_upd_nonstaff','ssn_gate','pin_docs','staff_docs_list'];
  k text; diffs text;
begin
  select count(*) into tot_rows from public.care_home_file where primary_entity_type = 'staff';
  rep := rep || 'STAFF ROWS IN care_home_file: ' || tot_rows || E'\n';
  for r in select label from proof_seat order by label loop
    select vals into b from proof_obs where phase = 'BEFORE' and label = r.label;
    select vals into a from proof_obs where phase = 'AFTER'  and label = r.label;
    b := (select jsonb_object_agg(e.key, coalesce(e.value #>> '{}', '-')) from jsonb_each(b) e);  -- a missing value prints as -
    a := (select jsonb_object_agg(e.key, coalesce(e.value #>> '{}', '-')) from jsonb_each(a) e);
    diffs := '';
    foreach k in array keys loop
      if b->>k is distinct from a->>k then diffs := diffs || ' ' || k || ': ' || coalesce(b->>k,'-') || ' -> ' || coalesce(a->>k,'-') || ';'; end if;
    end loop;
    rep := rep || E'\n== ' || r.label || '  gate=' || (a->>'gate') || '  ' || case when diffs = '' then 'NOTHING CHANGED' else 'CHANGED:' || diffs end
               || E'\n   BEFORE rows=' || (b->>'rows') || ' staff-objs=' || (b->>'obj_staff') || ' other-objs=' || (b->>'obj_other')
               || ' | tbl upd=' || (b->>'tbl_upd') || ' ins(staff)=' || (b->>'tbl_ins_staff') || ' ins(other)=' || (b->>'tbl_ins_nonstaff') || ' del=' || (b->>'tbl_del')
               || ' | obj upd=' || (b->>'obj_upd') || ' ins(staff)=' || (b->>'obj_ins_staff') || ' ins(other)=' || (b->>'obj_ins_nonstaff') || ' del=' || (b->>'obj_del') || ' upd(other)=' || (b->>'obj_upd_nonstaff')
               || E'\n   AFTER  rows=' || (a->>'rows') || ' staff-objs=' || (a->>'obj_staff') || ' other-objs=' || (a->>'obj_other')
               || ' | tbl upd=' || (a->>'tbl_upd') || ' ins(staff)=' || (a->>'tbl_ins_staff') || ' ins(other)=' || (a->>'tbl_ins_nonstaff') || ' del=' || (a->>'tbl_del')
               || ' | obj upd=' || (a->>'obj_upd') || ' ins(staff)=' || (a->>'obj_ins_staff') || ' ins(other)=' || (a->>'obj_ins_nonstaff') || ' del=' || (a->>'obj_del') || ' upd(other)=' || (a->>'obj_upd_nonstaff')
               || E'\n   merged-decision gates: ssn=' || (a->>'ssn_gate') || ' | ' || (a->>'pin_docs') || ' | staff_sensitive_docs_list=' || (a->>'staff_docs_list');
  end loop;
  raise exception 'PROOF REPORT (rolled back, nothing kept):%', rep;
end $report$;
"""

STRUCT = r"""
-- STRUCTURE: policies and the overseer functions, before and after (run only in the FIRST group; compared in the report below)
"""


def emit(name, seats):
    vals = ",\n  ".join("('%s', '%s'::uuid)" % (lab.replace("'", "''"), uid) for lab, uid in seats)
    sql = f"""begin;

create temp table proof_seat (label text, uid uuid);  -- rolled back with the transaction
insert into proof_seat (label, uid) values
  {vals};
create temp table proof_obs (phase text, label text, vals jsonb);  -- rolled back with the transaction

{PROBE}
-- ---------------------------------------------------------------- BEFORE ----
select pg_temp.proof_probe('BEFORE');

-- ------------------------------------------ the migration under test (rolled back) --
{body}

-- ----------------------------------------------------------------- AFTER ----
select pg_temp.proof_probe('AFTER');

{REPORT}
rollback;
"""
    with open(os.path.join(out, f"group_{name}.sql"), "w", encoding="utf-8") as f:
        f.write(sql)


emit("keepers", KEEPERS)
emit("others", OTHERS)

# ------------------------------------------------------------------ structure + role-level table (single batch)
structure = f"""begin;

create temp table proof_fp (phase text, item text, val text);  -- rolled back with the transaction

do $snap$ begin
  insert into proof_fp
  select 'BEFORE', 'fn ' || p.proname, md5(pg_get_functiondef(p.oid)) || ' / prosrc ' || md5(p.prosrc)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('overseer_can_read_object','overseer_can_add_object','overseer_can_change_object','overseer_lock_applies','overseer_visible_doc_types','overseer_url_decode','_can_access_ssn','_can_access_sensitive_docs','can_open_pin_locked_doc','can_view_staff_pay');
  insert into proof_fp
  select 'BEFORE', 'policy ' || schemaname || '.' || tablename || '.' || policyname,
         permissive || '/' || cmd || '/' || roles::text || '/' || md5(coalesce(qual,'') || '|' || coalesce(with_check,''))
    from pg_policies where (schemaname = 'public' and tablename = 'care_home_file') or (schemaname = 'storage' and tablename = 'objects');
  insert into proof_fp select 'BEFORE', 'bucket care-home-files public flag', public::text from storage.buckets where id = 'care-home-files';
  insert into proof_fp select 'BEFORE', 'count care_home_file rows', count(*)::text from public.care_home_file;
  insert into proof_fp select 'BEFORE', 'count care-home-files objects', count(*)::text from storage.objects where bucket_id = 'care-home-files';
end $snap$;

{body}

do $snap$ begin
  insert into proof_fp
  select 'AFTER', 'fn ' || p.proname, md5(pg_get_functiondef(p.oid)) || ' / prosrc ' || md5(p.prosrc)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('overseer_can_read_object','overseer_can_add_object','overseer_can_change_object','overseer_lock_applies','overseer_visible_doc_types','overseer_url_decode','_can_access_ssn','_can_access_sensitive_docs','can_open_pin_locked_doc','can_view_staff_pay');
  insert into proof_fp
  select 'AFTER', 'policy ' || schemaname || '.' || tablename || '.' || policyname,
         permissive || '/' || cmd || '/' || roles::text || '/' || md5(coalesce(qual,'') || '|' || coalesce(with_check,''))
    from pg_policies where (schemaname = 'public' and tablename = 'care_home_file') or (schemaname = 'storage' and tablename = 'objects');
  insert into proof_fp select 'AFTER', 'bucket care-home-files public flag', public::text from storage.buckets where id = 'care-home-files';
  insert into proof_fp select 'AFTER', 'count care_home_file rows', count(*)::text from public.care_home_file;
  insert into proof_fp select 'AFTER', 'count care-home-files objects', count(*)::text from storage.objects where bucket_id = 'care-home-files';
end $snap$;

do $report$
declare r record; rep text := E'\\n';
begin
  rep := rep || E'-- every item below existed BEFORE; SAME = byte-identical after the migration\\n';
  for r in select b.item, b.val bv, a.val av from proof_fp b left join proof_fp a on a.phase = 'AFTER' and a.item = b.item
           where b.phase = 'BEFORE' order by 1 loop
    rep := rep || case when r.bv = r.av then 'SAME     ' else 'CHANGED  ' end || r.item || case when r.bv = r.av then '' else '   before=' || r.bv || '   after=' || coalesce(r.av, '(gone)') end || E'\\n';
  end loop;
  rep := rep || E'-- items that exist only AFTER (the migration\\'s additions)\\n';
  for r in select a.item, a.val from proof_fp a where a.phase = 'AFTER' and not exists (select 1 from proof_fp b where b.phase = 'BEFORE' and b.item = a.item) order by 1 loop
    rep := rep || 'NEW      ' || r.item || E'\\n';
  end loop;
  rep := rep || E'-- the open policy the finding rests on (BEFORE and still AFTER, because nothing is dropped)\\n';
  for r in select policyname, cmd, qual, with_check from pg_policies where schemaname = 'public' and tablename = 'care_home_file' and policyname = 'authenticated_all' loop
    rep := rep || 'care_home_file.' || r.policyname || ' cmd=' || r.cmd || ' using=' || r.qual || ' check=' || r.with_check || E'\\n';
  end loop;
  rep := rep || E'-- ROLE-LEVEL TABLE: who the list lets in (pure logic; any role string, platform role user, no tab grant)\\n';
  for r in select x.role_name,
                  public.staff_files_role_allowed(public.normalize_role(x.role_name), 'user', '[]'::jsonb) plain,
                  public.staff_files_role_allowed(public.normalize_role(x.role_name), 'user', '["Workforce"]'::jsonb) with_workforce_grant
             from unnest(array['app_manager','executive_director','office_manager','compliance_manager','home_director','care_home_director','accounting_manager','resident_services_coordinator','it_department','placement_agent','home_admin','care_home_admin','care_home_staff','caregiver','home_overseer','not-a-role','']) x(role_name) order by 1 loop
    rep := rep || rpad(coalesce(nullif(r.role_name, ''), '(no functional role)'), 32) || ' keeps access: ' || r.plain || '   (with Workforce tab grant: ' || r.with_workforce_grant || E')\\n';
  end loop;
  rep := rep || 'platform admin, no functional role: ' || public.staff_files_role_allowed(null, 'admin', null) || E'\\n';
  rep := rep || 'Workforce:staff-directory grant only:  ' || public.staff_files_role_allowed('placement_agent', 'user', '["Workforce:staff-directory"]'::jsonb) || E'\\n';
  rep := rep || 'Workforce:scheduling grant only:       ' || public.staff_files_role_allowed('placement_agent', 'user', '["Workforce:scheduling"]'::jsonb) || E'\\n';
  raise exception 'STRUCTURE REPORT (rolled back, nothing kept):%', rep;
end $report$;
rollback;
"""
with open(os.path.join(out, "structure_and_roles.sql"), "w", encoding="utf-8") as f:
    f.write(structure)
print("wrote", os.listdir(out))
