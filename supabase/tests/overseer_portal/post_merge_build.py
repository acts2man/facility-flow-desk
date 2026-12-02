#!/usr/bin/env python3
"""Builds the READ-ONLY post-merge check for PR A or PR B (nothing here talks to a database).
usage: post_merge_build.py a|b|b2|b3 OUT.sql
Run the generated file in the Supabase SQL editor / MCP AFTER the merge's deploy has finished. It changes nothing (transaction_read_only is ON, 3 s lock timeout,
20 s statement cap) and returns ONE row: how many checks passed, every failing check by name, and a per-category count.
Expected values come from the migration FILES in this tree (function-body md5s are computed from the files, the same way guard_build.py does), so the
file you run is the file that was merged. Run the A script right after A deploys (before B), and the B script after B deploys."""
import importlib.util, os, re, sys
here = os.path.dirname(os.path.abspath(__file__)); mig = os.path.join(here, "..", "..", "migrations")
spec = importlib.util.spec_from_file_location("gb", os.path.join(here, "guard_build.py")); gb = importlib.util.module_from_spec(spec); spec.loader.exec_module(gb)
part = sys.argv[1].lower(); out = sys.argv[2]
F = {"core": "20261203040000_overseer_portal_core.sql", "m2": "20261203040100_overseer_portal_resident_access.sql",
     "m3": "20261203120000_overseer_portal_database_locks.sql", "m4": "20261203120100_overseer_portal_storage_locks.sql"}
F["b2"] = "20261203150000_overseer_resident_document_readonly.sql"
F["b3"] = "20261203155000_overseer_home_scope_facility_tables.sql"
files = {"a": [F["core"], F["m2"]], "b": [F["m3"], F["m4"]], "b2": [F["b2"]], "b3": [F["b3"]]}[part]
paths = [os.path.join(mig, f) for f in files]
bodies = gb.function_bodies(paths)
core = open(os.path.join(mig, F["core"])).read()
client = set(re.findall(r"'(\w+)'", re.search(r"v_client text\[\] := array\[(.*?)\];", core, re.S).group(1)))
internal = set(re.findall(r"'(\w+)'", re.search(r"v_internal text\[\] := array\[(.*?)\];", core, re.S).group(1)))
def authed(name):
    if part == "a":
        if name in client: return "t"
        if name in internal: return "f"
        return {"overseer_can_access_resident": "t", "medication_audit_write": "f", "medication_audit_append_only": "?"}[name]
    return "t"   # PR B functions are all granted to authenticated (the policies call them)
q = lambda s: "'" + s.replace("'", "''") + "'"
rows = []   # (category, item, boolean sql expression)
def add(cat, item, expr): rows.append((cat, item, expr))
# ---- functions ----
for n, h in sorted(bodies.items()):
    add("function body md5", n, f"exists (select 1 from pg_proc p where p.pronamespace='public'::regnamespace and p.proname={q(n)} and md5(p.prosrc)={q(h)}) and (select count(*) from pg_proc p where p.pronamespace='public'::regnamespace and p.proname={q(n)})=1")
    add("function grants: anon cannot run it", n, f"not exists (select 1 from pg_proc p where p.pronamespace='public'::regnamespace and p.proname={q(n)} and has_function_privilege('anon', p.oid, 'execute'))")
    a = authed(n)
    if a != "?":
        want = "true" if a == "t" else "false"
        add("function grants: signed-in login " + ("can" if a == "t" else "cannot") + " run it", n, f"exists (select 1 from pg_proc p where p.pronamespace='public'::regnamespace and p.proname={q(n)} and has_function_privilege('authenticated', p.oid, 'execute') = {want})")
# ---- tables, policies, triggers, bucket, settings (PR A) ----
pol = []   # (schema, table, name, permissive, cmd)
if part == "a":
    core_t = ["overseer_portal_settings", "maintenance_group_member", "overseer_practice_access", "task_type_setting", "walkthrough_item", "walkthrough", "walkthrough_answer", "overseer_repair_state", "overseer_urgent_outbox"]
    for t in core_t:
        add("table locked (RLS on, no client privilege)", t, f"(select relrowsecurity from pg_class where oid='public.{t}'::regclass) and not has_table_privilege('anon','public.{t}','select,insert,update,delete,truncate,references,trigger') and not has_table_privilege('authenticated','public.{t}','select,insert,update,delete,truncate,references,trigger')")
        add("table is empty (nothing seeded or written yet)", t, f"(select count(*) from public.{t}) = " + ("5" if t == "overseer_portal_settings" else ("1" if t == "task_type_setting" else "0")))
    for t in ["medication_audit", "medication_audit_failure"]:
        add("table locked (RLS on; signed-in login may only read)", t, f"(select relrowsecurity from pg_class where oid='public.{t}'::regclass) and has_table_privilege('authenticated','public.{t}','select') and not has_table_privilege('authenticated','public.{t}','insert,update,delete,truncate,references,trigger') and not has_table_privilege('anon','public.{t}','select,insert,update,delete,truncate,references,trigger')")
    pol += [("storage", "objects", "walkthrough_photos_select", "PERMISSIVE", "SELECT"), ("storage", "objects", "walkthrough_photos_insert", "PERMISSIVE", "INSERT"),
            ("public", "medication_audit", "medication_audit_select", "PERMISSIVE", "SELECT"), ("public", "medication_audit_failure", "medication_audit_failure_select", "PERMISSIVE", "SELECT")]
    for t in ["resident_contact", "resident_transportation", "resident_transportation_profile", "lic602_record", "lic603_record", "lic625_record"]:
        for c in ["select", "insert", "update"]: pol.append(("public", t, f"{t}_overseer_{c}", "PERMISSIVE", c.upper()))
    trig = [("task", "trg_task_walkthrough_item_guard"), ("medication", "trg_medication_audit_write"), ("medication_log", "trg_medication_log_audit_write"), ("medication_audit", "trg_medication_audit_append_only")]
    for t, g in trig: add("trigger", f"{g} on {t}", f"exists (select 1 from pg_trigger where tgname={q(g)} and tgrelid='public.{t}'::regclass and not tgisinternal and tgenabled='O')")
    add("bucket", "walkthrough-photos is private, 1 MB, 3 image types", "exists (select 1 from storage.buckets where id='walkthrough-photos' and public=false and file_size_limit=1048576 and allowed_mime_types @> array['image/jpeg','image/png','image/webp'] and cardinality(allowed_mime_types)=3)")
    for k, v in [("portal_opens_on", "2026-12-07"), ("holding_message", "Your portal opens Monday Dec 7."), ("route_to_home_admin_enabled", "false"), ("urgent_email_enabled", "false"), ("resident_pages_open", "false")]:
        add("shipped setting still at its default", k, f"(select value from public.overseer_portal_settings where key={q(k)}) = {q(v)}")
    add("no repair or walkthrough work exists yet", "walkthrough/answers/repairs/outbox/maintenance/practice", "(select count(*) from public.walkthrough)+(select count(*) from public.walkthrough_answer)+(select count(*) from public.overseer_repair_state)+(select count(*) from public.overseer_urgent_outbox)+(select count(*) from public.maintenance_group_member)+(select count(*) from public.overseer_practice_access)=0")
    add("no walkthrough task exists yet", "task_type walkthrough_item", "(select count(*) from public.task where task_type='walkthrough_item')=0")
    add("no overseer role is assigned to anyone yet (go-live rule)", "functional_assignment home_overseer", "(select count(*) from public.functional_assignment where assigned_role='home_overseer')=0")
    add("no scheduled job was added", "cron jobs naming overseer/walkthrough", "(select count(*) from cron.job where command ilike '%overseer%' or command ilike '%walkthrough%' or jobname ilike '%overseer%' or jobname ilike '%walkthrough%')=0")
    add("policy count", "permissive policies named *overseer* = 18", "(select count(*) from pg_policies where schemaname='public' and permissive='PERMISSIVE' and policyname ilike '%overseer%')=18")
    ledger = ["20261203040000", "20261203040100"]
elif part == "b2":
    for c, cmd in [("visible_types", "select"), ("no_insert", "insert"), ("no_update", "update"), ("no_delete", "delete")]:
        pol.append(("public", "resident_document", "resident_document_overseer_" + c, "RESTRICTIVE", cmd.upper()))
    add("policy count", "B2 restrictive policies on resident_document (the four by name) = 4", "(select count(*) from pg_policies where tablename='resident_document' and permissive='RESTRICTIVE' and policyname in ('resident_document_overseer_visible_types','resident_document_overseer_no_insert','resident_document_overseer_no_update','resident_document_overseer_no_delete'))=4")
    add("PR B is in place", "overseer_lock_applies and overseer_visible_doc_types exist", "(select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in ('overseer_lock_applies','overseer_visible_doc_types'))=2")
    add("PIN-locked guard untouched", "trigger guard_pin_locked_resident_document still on resident_document", "exists (select 1 from pg_trigger where tgname='guard_pin_locked_resident_document' and tgrelid='public.resident_document'::regclass and not tgisinternal and tgenabled='O')")
    ledger = ["20261203150000"]
elif part == "b3":
    b3sql = "\n".join(l for l in open(os.path.join(mig, F["b3"])).read().split("\n") if not l.strip().startswith("--"))
    names = []
    for n_, sch, tb, cmd in re.findall(r"create policy (\w+) on (public|storage)\.(\w+) as restrictive for (\w+) to authenticated", b3sql):
        pol.append((sch, tb, n_, "RESTRICTIVE", cmd.upper())); names.append(n_)
    for tb in ["resident_contact", "resident_transportation", "resident_transportation_profile", "lic602_record", "lic603_record", "lic625_record", "resident_stay", "move_history"]:
        pol.append(("public", tb, f"{tb}_overseer_home_lock", "RESTRICTIVE", "ALL")); names.append(f"{tb}_overseer_home_lock")
    add("policy count", f"B3 restrictive policies by name = {len(names)}", "(select count(*) from pg_policies where permissive='RESTRICTIVE' and policyname in (" + ",".join(q(x) for x in names) + f"))={len(names)}")
    add("PR A, B and B2 are in place", "overseer_lock_applies, overseer_can_access_resident, overseer_visible_doc_types exist", "(select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in ('overseer_lock_applies','overseer_can_access_resident','overseer_visible_doc_types'))=3")
    add("B3 leaves user_facility_access reads alone", "no restrictive SELECT/ALL policy named *overseer* on user_facility_access", "not exists (select 1 from pg_policies where tablename='user_facility_access' and permissive='RESTRICTIVE' and cmd in ('SELECT','ALL') and policyname ilike '%overseer%')")
    ledger = ["20261203155000"]
else:
    locked = ["resident_note", "assignment", "medication", "medication_log", "resident_document", "resident_alert", "resident_health_flag", "resident_hold_event", "resident_billing_flag", "insurance_policy", "resident", "room", "bed"]
    for t in locked: pol.append(("public", t, f"{t}_overseer_home_lock", "RESTRICTIVE", "ALL"))
    pol += [("public", "care_home_file", "care_home_file_overseer_lock", "RESTRICTIVE", "ALL"), ("public", "accounting_invoice", "accounting_invoice_overseer_lock", "RESTRICTIVE", "ALL")]
    for c in ["select", "insert", "update", "delete"]: pol.append(("storage", "objects", f"overseer_files_lock_{c}", "RESTRICTIVE", c.upper()))
    add("view", "billing_profile_operational has exactly the nine columns, in order", "(select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns where table_schema='public' and table_name='billing_profile_operational') = 'id,resident_id,status,billing_active,billing_type,start_date,recoup_start_date,recoup_override,is_soft_deleted'")
    add("view", "billing_profile_operational definition uses overseer_lock_applies", "pg_get_viewdef('public.billing_profile_operational'::regclass) ilike '%overseer_lock_applies%'")
    add("policy count", "restrictive policies named *overseer* (PR B's own, B2's four not counted) = 19", "(select count(*) from pg_policies where permissive='RESTRICTIVE' and policyname ilike '%overseer%' and policyname not in ('resident_document_overseer_visible_types','resident_document_overseer_no_insert','resident_document_overseer_no_update','resident_document_overseer_no_delete'))=19")
    add("PR A is in place", "overseer_can_access_resident exists (B depends on it)", "exists (select 1 from pg_proc where pronamespace='public'::regnamespace and proname='overseer_can_access_resident')")
    ledger = ["20261203120000", "20261203120100"]
for s, t, n, perm, cmd in pol:
    add("policy", f"{s}.{t}.{n} ({perm.lower()}, {cmd})", f"exists (select 1 from pg_policies where schemaname={q(s)} and tablename={q(t)} and policyname={q(n)} and permissive={q(perm)} and cmd={q(cmd)})")
for v in ledger:
    add("ledger row (deployed by the automated deploy, created_by null, statements not empty)", v, f"exists (select 1 from supabase_migrations.schema_migrations where version={q(v)} and created_by is null and coalesce(cardinality(statements),0)>0)")
sql = ["-- POST-MERGE CHECK, PR " + part.upper() + ". READ-ONLY. Generated by post_merge_build.py from the migration files in this tree; do not hand edit.",
       "set local transaction_read_only = on;", "set local lock_timeout = '3s';", "set local statement_timeout = '20s';",
       "with checks(category, item, ok) as (", "  " + "\n  union all ".join(f"select {q(c)}, {q(i)}, coalesce(({e}), false)" for c, i, e in rows), "),",
       "cat as (select category, count(*) total, count(*) filter (where ok) passed from checks group by category)",
       "select jsonb_build_object('part', " + q(part.upper()) + ", 'checked', (select count(*) from checks), 'passed', (select count(*) filter (where ok) from checks), 'failed', (select count(*) filter (where not ok) from checks),",
       "  'failures', (select coalesce(jsonb_agg(category || ': ' || item), '[]'::jsonb) from checks where not ok),",
       "  'by_category', (select jsonb_object_agg(category, passed || '/' || total) from cat),",
       "  'ledger_max', (select max(version) from supabase_migrations.schema_migrations)) as post_merge_check;"]
open(out, "w", encoding="utf-8").write("\n".join(sql) + "\n")
print(part.upper(), "checks:", len(rows), "functions:", len(bodies), "policies:", len(pol))
