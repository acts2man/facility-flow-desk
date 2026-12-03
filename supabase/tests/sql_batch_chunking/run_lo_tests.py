#!/usr/bin/env python3
"""Local proof of the NO-DDL variant (pieces kept as PostgreSQL large objects, `chunk_batch.py --store lo`). Nothing here can reach a live database.
usage: run_lo_tests.py WORKDIR GUARD_BUILD.py REAL400.sql SYNTH.sql [pg_ctl restart command...]"""
import sys, os, glob, re, json, subprocess, threading, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from h import call, q, conn
HERE = os.path.dirname(os.path.abspath(__file__)); CHUNK = HERE + "/chunk_batch.py"
WORK, GB, REAL, SYN = sys.argv[1:5]; RESTART = sys.argv[5:]
BASE = 880000000; fails = []
def ck(i, what, cond, ev=""):
    print(("PASS" if cond else "FAIL"), i, what, "|", ev, flush=True)
    if not cond: fails.append(i)
def sh(*a): return subprocess.run(a, capture_output=True, text=True, check=True).stdout
def chunk(batch, bid, size, extra=(), dirname=None):
    d = f"{WORK}/{dirname or bid}"; sh(sys.executable, CHUNK, batch, "--batch-id", bid, "--max-bytes", str(size), "--out", d, "--store", "lo", *extra); return d
def rd(p): return open(p, encoding="utf-8").read()
def pcs(d): return sorted(glob.glob(d + "/piece_*.sql"))
def send(d, only=None): return [call(rd(f)) for f in pcs(d) if only is None or int(re.search(r"piece_(\d+)", f).group(1)) in only]
def wipe(): call(rd(f"{WORK}/lo1/99_drop.sql"))
def nlo(): return q(f"select count(*) from pg_largeobject_metadata where oid between {BASE+1} and {BASE+999}")[0][0]
def persisted(): return q("select to_regclass('public.zz_marker') is not null, (select count(*) from pg_proc where proname like 'zz\\_f%')")[0]
def nothing_left(): a, b = persisted(); return (not a) and b == 0
def final(d): return call(rd(d + "/91_final.sql"))
CAT = "select (select count(*) from pg_class), (select count(*) from pg_attribute), (select count(*) from pg_type), (select count(*) from pg_constraint), (select count(*) from pg_index), (select count(*) from pg_depend)"

call("drop table if exists public.zz_batch_piece"); wipe() if False else None
d = chunk(SYN, "lo1", 40000); cat0 = q(CAT)[0]; rel0 = q("select count(*) from pg_class where relnamespace='public'::regnamespace")[0][0]
c = conn(); l0 = q("select pg_current_wal_insert_lsn()", c=c)[0][0]
rs = send(d); l1 = q("select pg_current_wal_insert_lsn()", c=c)[0][0]
ck("LO1", "all 11 pieces stored with NO table and NO DDL (no relation added to public, catalog counts unchanged)", all(x["ok"] for x in rs) and nlo() == 11 and q(CAT)[0] == cat0 and q("select count(*) from pg_class where relnamespace='public'::regnamespace")[0][0] == rel0, f"{nlo()} large objects; catalog counts {cat0} unchanged")
sz = q("select pg_total_relation_size('pg_largeobject'), pg_total_relation_size('pg_largeobject_metadata')")[0]
ck("LO2", "footprint of 420 KB of pieces: pg_largeobject pages and WAL (large objects are always WAL-logged)", True, f"pg_largeobject {sz[0]} B total (2 KB pages, NOT compressed; a non-superuser owner cannot even count its rows), metadata {sz[1]} B; WAL {int(q(f'select pg_wal_lsn_diff(%s,%s)' % (repr(l1), repr(l0)))[0][0])} B")
g = final(d); dr = call(rd(SYN))
ck("LO3", "glue (large-object store) runs the 420 KB batch: same SQLSTATE and message as one direct call; nothing persisted", g["msg"] == dr["msg"] and g["code"] == dr["code"] == "P0001" and "SYNTH REPORT: 265 functions" in g["msg"] and nothing_left(), f"{g['code']} {g['secs']:.2f}s, error {g['errbytes']} B")
wipe(); dr_real = chunk(REAL, "lo1", 40000); send(dr_real); g = final(dr_real); dd = call(rd(REAL))
ck("LO4", "REAL overseer batch via the large-object glue == direct call (35 segments MATCH, stops at file 1 locally)", g["msg"] == dd["msg"] and len(re.findall(r"MATCH$", g["msg"], re.M)) == 35, g["code"])
wipe(); d = chunk(SYN, "lo1", 40000); man = json.load(open(d + "/manifest.json")); P = rd(d + "/piece_03.sql")
tag = "$pc03$"; a = P.index(tag) + len(tag); b = P.index(tag, a); body = P[a:b]; lines = body.split("\n"); i0 = len(lines) // 2
def mk(nb): return P[:a] + nb + P[b:]
var = {"one character changed": body[:500] + ("X" if body[500] != "X" else "Y") + body[501:], "one line dropped": "\n".join(lines[:i0] + lines[i0 + 1:]), "final newline lost": body.rstrip("\n"),
       "last 100 bytes cut": body.encode()[:-100].decode("utf-8", "ignore"), "multibyte -> ASCII": body.replace("é", "e", 1).replace("—", "-", 1).replace("✓", "v", 1), "two characters swapped": body[:700] + body[701] + body[700] + body[702:]}
for name, nb in var.items():
    assert nb != body; r = call(mk(nb)); ck("LO5", f"typed text differs ({name}) -> rejected, no large object created", (not r["ok"]) and "PIECE 3 REJECTED" in r["msg"] and nlo() == 0, r["msg"][:48])
r = call(mk(body)); ck("LO6", "the exact text is accepted", r["ok"] and nlo() == 1, "stored")
r = call(mk(body)); ck("LO7", "sending the same piece again is refused (large object already exists)", not r["ok"] and nlo() == 1, r["msg"][:60])
wipe(); send(d); n = len(pcs(d))
call(f"select lo_unlink({BASE+4})"); r = final(d); ck("LO8", "missing piece 4 -> refused naming 4, nothing ran", "manifest: 4" in r["msg"] and nothing_left(), r["msg"][:100])
wipe(); send(d); call(f"select lo_unlink({BASE+2}), lo_unlink({BASE+3})"); call(f"select lo_from_bytea({BASE+2}, '\\x'::bytea || 'x'::bytea)") ; wipe(); send(d)
# swap 2 <-> 3 (each stays internally consistent)
call(f"select lo_from_bytea({BASE+902}, lo_get({BASE+2})), lo_from_bytea({BASE+903}, lo_get({BASE+3})), lo_unlink({BASE+2}), lo_unlink({BASE+3})"); call(f"select lo_from_bytea({BASE+2}, lo_get({BASE+903})), lo_from_bytea({BASE+3}, lo_get({BASE+902})), lo_unlink({BASE+902}), lo_unlink({BASE+903})")
r = final(d); ck("LO9", "pieces 2 and 3 swapped -> refused naming 2 3, nothing ran", "manifest: 2 3" in r["msg"] and nothing_left(), r["msg"][:100])
wipe(); send(d); call(f"select lo_from_bytea({BASE+n+1}, 'extra'::bytea)"); r = final(d); ck("LO10", "an extra piece in the range -> refused, nothing ran", "Extra pieces" in r["msg"] and nothing_left(), r["msg"][:90])
wipe(); send(d); call(f"select lo_put({BASE+5}, 100, '\\x58'::bytea)"); r = final(d); ck("LO11", "one byte changed inside stored piece 5 -> refused naming 5 (md5 re-checked at run time)", "manifest: 5" in r["msg"] and nothing_left(), r["msg"][:90])
wipe(); send(d); r = final(d); ck("LO12", "after all those refusals the clean pieces still run", "SYNTH REPORT" in r["msg"], r["code"])
# guards through the LO glue
BARE = f"{WORK}/bare.sql"; os.makedirs(f"{WORK}/bf", exist_ok=True); open(f"{WORK}/bf/a.sql", "w").write("create table public.zz_marker(id int);\ninsert into public.zz_marker values (1);\n")
sh(sys.executable, GB, BARE, f"a={WORK}/bf/a.sql"); txt = rd(BARE); open(BARE, "w").write(txt[:txt.index("do $run$")])
wipe(); db = chunk(BARE, "lo1", 40000, ["--no-final-raise"]); send(db); r = final(db)
ck("LO13", "commit guard through the large-object glue: cut text + no glue final raise -> COMMIT BLOCKED, nothing persisted", "COMMIT BLOCKED" in r["msg"] and nothing_left(), r["msg"][:70])
tam = rd(SYN); k = tam.index("create function public.zz_f_marker() returns int language sql as $$ select 1 $$;"); open(f"{WORK}/tam.sql", "w").write(tam[:k] + tam[k:].replace("select 1 $$", "select 2 $$", 1))
wipe(); dt = chunk(f"{WORK}/tam.sql", "lo1", 40000); send(dt); r = final(dt)
ck("LO14", "integrity guard through the large-object glue: altered file refused, NOTHING ran", "INTEGRITY GUARD FAILED - NOTHING WAS RUN" in r["msg"] and nothing_left(), r["msg"][:80])
# access
wipe(); d = chunk(SYN, "lo1", 40000); send(d); res = {}
for role in ("anon", "authenticated", "service_role"):
    res[role] = [call(f"set role {role}; {s}", user="postgres")["code"] for s in (f"select lo_get({BASE+1})", f"select lo_unlink({BASE+1})", f"select lo_put({BASE+1}, 0, 'x')")]
ck("LO15", "anon / authenticated / service_role cannot READ, DELETE or OVERWRITE a stored piece (42501)", all(x == "42501" for v in res.values() for x in v), res)
junk = call(f"set role anon; select lo_from_bytea({BASE+500}, 'x')", user="postgres")
ck("LO15b", "FINDING: any role CAN create a large object (PUBLIC may execute lo_from_bytea): it can only squat on a number in our range (our store then refuses with duplicate key), it cannot read or change ours", junk["ok"], "anon created one: " + str(junk["ok"]))
call("select lo_unlink(oid) from pg_largeobject_metadata where oid = %d" % (BASE + 500), user="postgres")
# kill / timeout / crash with a 420 KB sleeping batch
SLOW = WORK + "/../synth_slow/synth.sql"; wipe(); ds = chunk(SLOW, "lo1", 40000); send(ds); c2 = conn(); res = {}
th = threading.Thread(target=lambda: res.__setitem__("r", call(rd(ds + "/91_final.sql"), c=c2))); th.start(); time.sleep(1.5)
call("select pg_terminate_backend(pid) from pg_stat_activity where query like '%glue%' and pid <> pg_backend_pid() and datname='t'", user="postgres"); th.join(); time.sleep(0.3)
ck("LO16", "backend killed mid-run: nothing persisted, all pieces still stored", (not res["r"]["ok"]) and nothing_left() and nlo() == len(pcs(ds)), f"{nlo()} pieces")
r = call(rd(ds + "/91_final.sql").replace("statement_timeout = '50s'", "statement_timeout = '2s'")); ck("LO17", "statement timeout stops the run; error text stays small", r["code"] == "57014" and nothing_left() and r["errbytes"] < 20000, f"{r['code']}, error {r['errbytes']} B")
if RESTART:
    subprocess.run(RESTART, check=True, capture_output=True); time.sleep(1.5)
    r = final(chunk(SLOW, "lo1", 40000)) if False else None
    ck("LO18", "after a crash (immediate stop) the large-object pieces are STILL stored (logged), unlike the unlogged table", nlo() == len(pcs(ds)), f"{nlo()} pieces")
st = q(rd(d + "/90_status.sql")); ck("LO19", "read-only status query lists stored pieces with their md5 for resuming", len(st) == nlo() and st[0][0] == 1, f"{len(st)} rows")
r = call(rd(d + "/99_drop.sql")); ck("LO20", "cleanup: lo_unlink removes every piece; no large object left and catalog counts equal 'before'", nlo() == 0 and q(CAT)[0] == cat0, f"pg_largeobject still {q('select pg_total_relation_size($$pg_largeobject$$)')[0][0]} B on disk until vacuum")
print("SUITE FAILS:", fails); sys.exit(1 if fails else 0)
