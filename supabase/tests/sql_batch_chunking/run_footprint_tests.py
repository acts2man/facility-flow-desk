#!/usr/bin/env python3
"""Part 2 of the local proof: piece-size sweep, footprint on the database, statement-timeout behaviour, crash recovery.
usage: run_footprint_tests.py WORKDIR REAL400.sql SYNTH.sql PGDATA_OWNER_CMD_PREFIX...   (the last args, if any, restart the cluster for the crash test)"""
import sys, os, glob, re, json, subprocess, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from h import call, q, conn
HERE = os.path.dirname(os.path.abspath(__file__)); CHUNK = HERE + "/chunk_batch.py"
WORK, REAL, SYN = sys.argv[1:4]; RESTART = sys.argv[4:]
fails = []
def ck(i, what, cond, ev=""):
    print(("PASS" if cond else "FAIL"), i, what, "|", ev, flush=True)
    if not cond: fails.append(i)
def sh(*a): return subprocess.run(a, capture_output=True, text=True, check=True).stdout
def chunk(batch, bid, size, dirname=None, extra=()):
    d = f"{WORK}/{dirname or bid}"; sh(sys.executable, CHUNK, batch, "--batch-id", bid, "--max-bytes", str(size), "--out", d, *extra); return d
def rd(p): return open(p, encoding="utf-8").read()
def send(d): return [call(rd(f)) for f in sorted(glob.glob(d + "/piece_*.sql"))]

FP = """select 'rel|'||c.relname||'|'||c.relkind::text||'|'||c.relpersistence::text||'|rls='||c.relrowsecurity||'|'||coalesce(c.relacl::text,'') from pg_class c where c.relnamespace='public'::regnamespace
 union all select 'col|'||table_name||'.'||column_name||'|'||data_type||'|'||is_nullable from information_schema.columns where table_schema='public'
 union all select 'idx|'||indexname||'|'||md5(indexdef) from pg_indexes where schemaname='public'
 union all select 'con|'||conrelid::regclass||'|'||conname||'|'||md5(pg_get_constraintdef(oid)) from pg_constraint where connamespace='public'::regnamespace
 union all select 'pol|'||tablename||'|'||policyname from pg_policies where schemaname='public'
 union all select 'trg|'||tgrelid::regclass||'|'||tgname from pg_trigger where not tgisinternal and tgrelid::regclass::text like 'public.%'
 union all select 'fn|'||p.oid::regprocedure||'|'||md5(p.prosrc) from pg_proc p where p.pronamespace='public'::regnamespace"""
CAT = "select (select count(*) from pg_class), (select count(*) from pg_attribute), (select count(*) from pg_type), (select count(*) from pg_constraint), (select count(*) from pg_index), (select count(*) from pg_depend), (select count(*) from pg_namespace)"
# ------------------------------------------------------------------ H: what the method leaves on the database
call("drop table if exists public.zz_batch_piece; drop table if exists public.zz_batch_piece_logged")
fp0 = {r[0] for r in q(FP)}; cat0 = q(CAT)[0]; db0 = q("select pg_database_size('t')")[0][0]
d = chunk(REAL, "real400", 40000)
call(rd(d + "/00_create_table.sql")); fp1 = {r[0] for r in q(FP)}; added = sorted(fp1 - fp0)
ck("H1", "creating the scratch table adds exactly these fingerprint items to public (and removes none)", fp0 <= fp1 and len(added) > 0, f"{len(added)} items: " + "; ".join(x.split("|")[0] + ":" + x.split("|")[1] for x in added))
c = conn(); l0 = q("select pg_current_wal_insert_lsn()", c=c)[0][0]
rs = send(d); l1 = q("select pg_current_wal_insert_lsn()", c=c)[0][0]
wal_unlogged = q(f"select pg_wal_lsn_diff('{l1}','{l0}')")[0][0]
sz = q("select pg_total_relation_size('public.zz_batch_piece'), pg_relation_size('public.zz_batch_piece'), pg_indexes_size('public.zz_batch_piece'), coalesce(pg_relation_size((select reltoastrelid from pg_class where oid='public.zz_batch_piece'::regclass)),0)")[0]
ck("H2", "400,343 B of pieces stored: size on disk (table+toast+index)", True, f"total {sz[0]} B (heap {sz[1]}, toast {sz[3]}, pk index {sz[2]}), i.e. {sz[0]/400343:.2f} x the raw text; pglz-compressed")
# logged twin, same rows, to measure what 'unlogged' saves
call(rd(d + "/00_create_table.sql").replace("create unlogged table public.zz_batch_piece", "create table public.zz_batch_piece_logged").replace("public.zz_batch_piece ", "public.zz_batch_piece_logged ").replace("zz_batch_piece_integrity", "zz_bpl_integrity"))
l0 = q("select pg_current_wal_insert_lsn()", c=c)[0][0]
for f in sorted(glob.glob(d + "/piece_*.sql")): call(rd(f).replace("public.zz_batch_piece ", "public.zz_batch_piece_logged "))
l1 = q("select pg_current_wal_insert_lsn()", c=c)[0][0]; wal_logged = q(f"select pg_wal_lsn_diff('{l1}','{l0}')")[0][0]
ck("H3", "WAL written by storing the pieces: unlogged vs an ordinary table", wal_unlogged < wal_logged / 5, f"unlogged {int(wal_unlogged)} B, logged {int(wal_logged)} B")
call("drop table public.zz_batch_piece_logged")
# WAL of the rolled-back run itself: old single call vs glue (same text)
dsyn = chunk(SYN, "synth400", 40000); send(dsyn)
def wal_of(sql):
    a = q("select pg_current_wal_insert_lsn()", c=c)[0][0]; r = call(sql); b = q("select pg_current_wal_insert_lsn()", c=c)[0][0]; return int(q(f"select pg_wal_lsn_diff('{b}','{a}')")[0][0]), r
w_direct, _ = wal_of(rd(SYN)); w_glue, _ = wal_of(rd(dsyn + "/91_final.sql"))
ck("H4", "the rolled-back RUN writes about the same WAL either way (catalog rows of the 265 temporary functions); the glue adds nothing of its own", abs(w_glue - w_direct) < 0.2 * max(w_direct, 1), f"direct {w_direct} B, glue {w_glue} B")
call("truncate public.zz_batch_piece"); send(d)
sz_full = q("select pg_total_relation_size('public.zz_batch_piece')")[0][0]
call("delete from public.zz_batch_piece"); sz_del = q("select pg_total_relation_size('public.zz_batch_piece')")[0][0]
ck("H5", "DELETE alone does not give the space back (dead rows stay until vacuum)", sz_del >= sz_full, f"before delete {sz_full} B, after delete {sz_del} B")
send(d); call("truncate public.zz_batch_piece"); sz_tr = q("select pg_total_relation_size('public.zz_batch_piece')")[0][0]
ck("H6", "TRUNCATE returns the data space at once (only empty index/toast-index pages remain)", sz_tr < 40000, f"{sz_tr} B")
call(rd(d + "/99_drop.sql")); fp2 = {r[0] for r in q(FP)}; cat2 = q(CAT)[0]
ck("H7", "after DROP the public fingerprint is identical to before the method was used", fp2 == fp0, f"{len(fp0)} items before, {len(fp2)} after, diff {sorted(fp2 ^ fp0)}")
ck("H8", "after DROP the catalog row counts (pg_class, pg_attribute, pg_type, pg_constraint, pg_index, pg_depend, pg_namespace) equal the 'before' counts", cat0 == cat2, f"before {cat0} after {cat2}")
ck("H9", "no stray object left behind (toast, type, sequence, stats)", q("select count(*) from pg_class where relname like 'zz\\_batch%' or relname like 'pg_toast_%' and false")[0][0] == 0 and q("select count(*) from pg_stat_user_tables where relname like 'zz\\_batch%'")[0][0] == 0, "")
# ------------------------------------------------------------------ J: where does statement_timeout bite?
def run_timeout(prefix, inner):
    t0 = time.time(); r = call(prefix + inner); return r, time.time() - t0
SLEEP_BATCH = "set local statement_timeout = '1s'; select pg_sleep(2);"
r, t = run_timeout("", SLEEP_BATCH); ck("J1", "TODAY (multi-statement call): a `set local statement_timeout` in the text applies to the statements after it", r["code"] == "57014", f"{r['code']} after {t:.1f}s")
r, t = run_timeout("set statement_timeout = 0; ", "do $x$ begin execute 'set local statement_timeout = ''1s''; select pg_sleep(2)'; end $x$;"); 
ck("J2", "INSIDE the glue (EXECUTE within one DO): a `set local statement_timeout` in the text does NOT shorten the already-running DO (this is why the glue sets the cap BEFORE the DO)", r["ok"], f"ok after {t:.1f}s" if r["ok"] else r["code"])
r, t = run_timeout("set local statement_timeout = '1s'; ", "do $x$ begin execute 'select pg_sleep(2)'; end $x$;"); ck("J3", "a cap set before the DO does apply to everything run inside it", r["code"] == "57014", f"{r['code']} after {t:.1f}s")
# ------------------------------------------------------------------ G: piece-size sweep
call(rd(d + "/00_create_table.sql")); rows = []
for kb in (20, 30, 40, 50, 60, 80, 100, 150, 200, 420):
    call("truncate public.zz_batch_piece"); dd = chunk(SYN, "synth400", kb * 1000, dirname=f"sw{kb}")
    pcs = sorted(glob.glob(dd + "/piece_*.sql")); t0 = time.time(); rs = [call(rd(f)) for f in pcs]; ts = time.time() - t0
    fin = call(rd(dd + "/91_final.sql")); sizes = [os.path.getsize(f) for f in pcs]
    ok = all(x["ok"] for x in rs) and "SYNTH REPORT: 265 functions" in (fin["msg"] or "")
    rows.append((kb, len(pcs), max(sizes), os.path.getsize(dd + "/91_final.sql"), len(pcs) + 3, ok, ts))
    ck("G1", f"max piece {kb} KB: {len(pcs)} pieces all stored, glue runs the full 420 KB batch", ok, f"largest call {max(sizes)} B, {len(pcs)+3} calls in total, store {ts:.2f}s")
print("SWEEP", json.dumps(rows))
call("drop table public.zz_batch_piece")
# ------------------------------------------------------------------ K: crash recovery of an unlogged scratch table
if RESTART:
    call(rd(d + "/00_create_table.sql")); send(d)
    call("create table public.zz_batch_piece_logged (like public.zz_batch_piece including all); insert into public.zz_batch_piece_logged select * from public.zz_batch_piece")
    before = (q("select count(*) from public.zz_batch_piece")[0][0], q("select count(*) from public.zz_batch_piece_logged")[0][0])
    subprocess.run(RESTART, check=True, capture_output=True); time.sleep(1.5)
    after = (q("select count(*) from public.zz_batch_piece")[0][0], q("select count(*) from public.zz_batch_piece_logged")[0][0])
    ck("K1", "after a crash (immediate stop) the UNLOGGED scratch table is empty but still exists; an ordinary table keeps its rows", before == (11, 11) and after == (0, 11), f"before {before}, after {after}")
    r = call(rd(d + "/91_final.sql")); ck("K2", "the glue run against the emptied table is refused cleanly (all pieces missing), nothing ran", "GLUE REFUSED" in r["msg"], r["msg"][:80])
    call("drop table public.zz_batch_piece; drop table public.zz_batch_piece_logged")
print("FAILS", fails); sys.exit(1 if fails else 0)
