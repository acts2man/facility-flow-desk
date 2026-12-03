#!/usr/bin/env python3
"""LOCAL proof of the chunked-send method on a throwaway PostgreSQL cluster. Nothing here can reach a live database.
usage: run_local_tests.py WORKDIR GUARD_BUILD.py REAL400.sql SYNTH.sql     (cluster: PGSOCK/PGPORT, db 't', owner role 'sbadmin' - see README)
Every line is  PASS|FAIL <id> <what> | <evidence>.  Exit 1 on any FAIL."""
import sys, os, glob, json, re, subprocess, hashlib, threading, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from h import call, q, conn
HERE = os.path.dirname(os.path.abspath(__file__)); CHUNK = HERE + "/chunk_batch.py"
WORK, GB, REAL, SYN = sys.argv[1:5]
fails = []
def ck(i, what, cond, ev=""):
    print(("PASS" if cond else "FAIL"), i, what, "|", ev, flush=True)
    if not cond: fails.append(i)
def sh(*a): return subprocess.run(a, capture_output=True, text=True, check=True).stdout
def chunk(batch, bid, size, extra=(), dirname=None):
    d = f"{WORK}/{dirname or bid}"; sh(sys.executable, CHUNK, batch, "--batch-id", bid, "--max-bytes", str(size), "--out", d, *extra); return d
def rd(p): return open(p, encoding="utf-8").read()
def pieces(d): return sorted(glob.glob(d + "/piece_*.sql"))
def send_all(d, only=None):
    out = []
    for f in pieces(d):
        n = int(re.search(r"piece_(\d+)", f).group(1))
        if only is None or n in only: out.append(call(rd(f)))
    return out
def clear(): q("truncate public.zz_batch_piece")
def persisted():
    return q("select to_regclass('public.zz_marker') is not null, (select count(*) from pg_proc where proname like 'zz\\_f%')")[0]
def clean_user_objects():
    call("drop table if exists public.zz_marker; drop table if exists public.zz_ctrl; do $x$ declare r record; begin for r in select oid::regprocedure p from pg_proc where proname like 'zz\\_f%' loop execute 'drop function '||r.p; end loop; end $x$;")
def final(d): return call(rd(d + "/91_final.sql"))
def nothing_left(): a, b = persisted(); return (not a) and b == 0

# ---------------------------------------------------------------- setup
call("drop table if exists public.zz_batch_piece")
d_real = chunk(REAL, "real400", 40000); d_syn = chunk(SYN, "synth400", 40000)
ck("A0", "scratch table DDL runs as the connector-like owner (not superuser)", call(rd(d_syn + "/00_create_table.sql"))["ok"], q("select current_user, (select rolsuper from pg_roles where rolname=current_user)")[0])
rls = q("select relrowsecurity, relpersistence, (select count(*) from pg_policies where tablename='zz_batch_piece') from pg_class where oid='public.zz_batch_piece'::regclass")[0]
ck("A1", "table is UNLOGGED, RLS on, zero policies", rls == (True, "u", 0), rls)
for role in ("anon", "authenticated", "service_role"):
    res = {}
    for k, sql in (("select", "select 1 from public.zz_batch_piece limit 1"), ("insert", "insert into public.zz_batch_piece values ('x',1,'',md5(''),0)"), ("delete", "delete from public.zz_batch_piece"), ("truncate", "truncate public.zz_batch_piece")):
        res[k] = call(f"set role {role}; {sql}", c=conn("t", "postgres"))["code"]
    ck("A2-" + role, f"{role} is refused on select/insert/delete/truncate (42501)", set(res.values()) == {"42501"}, res)
ck("A3", "owner can read and write (RLS on, no policy, owner bypasses)", call("select count(*) from public.zz_batch_piece")["ok"])

# ---------------------------------------------------------------- B: does EXECUTE of multi-statement text work; equivalence with the old single call
rs = send_all(d_syn); ck("B0", "all synthetic pieces stored, each echoes (seq, bytes, md5)", all(x["ok"] and len(x["rows"]) == 1 for x in rs), f"{len(rs)} pieces")
g = final(d_syn); dr = call(rd(SYN))
ck("B1", "synthetic 420 KB: glue runs the whole multi-statement text and ends in its planned error", (not g["ok"]) and g["code"] == "P0001" and "SYNTH REPORT: 265 functions, 1 marker rows" in g["msg"], f"{g['code']} {g['secs']:.2f}s, error {g['errbytes']} B")
ck("B2", "same SQLSTATE and byte-identical message as sending the 420 KB in ONE call (today's way)", g["msg"] == dr["msg"] and g["code"] == dr["code"], f"direct {dr['secs']:.2f}s, error {dr['errbytes']} B vs glue {g['errbytes']} B")
ck("B3", "nothing persisted by either run (marker table, 265 functions gone)", nothing_left(), persisted())
clear(); send_all(d_real); g = final(d_real); dr = call(rd(REAL))
ck("B4", "REAL overseer batch (400,343 B, 35 segments): glue == direct, both pass the 35-file integrity check, then stop at file 1 (live base tables absent locally)",
   g["msg"] == dr["msg"] and "ALL FILES MATCHED. Run stopped in file core (state 42P01)" in g["msg"] and len(re.findall(r"MATCH$", g["msg"], re.M)) == 35, f"{g['code']} 35 MATCH lines")

# ---------------------------------------------------------------- C: guards still fire when run this way
BARE = f"{WORK}/bare.sql"   # a guarded batch whose planned final error is REMOVED: it ends cleanly -> only the commit guard can stop a commit
fdir = f"{WORK}/bare_files"; os.makedirs(fdir, exist_ok=True)
open(fdir + "/a.sql", "w").write("create table public.zz_marker(id int);\ninsert into public.zz_marker values (1);\n")
open(fdir + "/b.sql", "w").write("select 1;\n")      # no raise at all
sh(sys.executable, GB, BARE, f"a={fdir}/a.sql", f"b={fdir}/b.sql")
# the guard's last block ALWAYS raises ("No file raised a final report"), so cut it off: that IS the truncated-text scenario
txt = rd(BARE); cut = txt.index("do $run$"); open(BARE, "w").write(txt[:cut])
d_bare_nf = chunk(BARE, "bare_nf", 40000, ["--no-final-raise"]); d_bare = chunk(BARE, "bare_f", 40000)
clear(); send_all(d_bare_nf); r1 = final(d_bare_nf)
ck("C1", "text cut before the planned error + glue WITHOUT its own final raise: the DEFERRED COMMIT TRIGGER blocks the commit", (not r1["ok"]) and "COMMIT BLOCKED" in r1["msg"] and nothing_left(), f"{r1['code']}: {r1['msg'][:90]}")
clear(); send_all(d_bare); r2 = final(d_bare)
ck("C2", "same text, glue WITH its final raise: refused, nothing persisted", (not r2["ok"]) and nothing_left(), r2["msg"][:90] if r2["msg"] else "")
r3 = call(rd(BARE)); ck("C3", "parity: the same cut text sent as ONE call (today's way) is also stopped by the commit trigger", (not r3["ok"]) and "COMMIT BLOCKED" in r3["msg"] and nothing_left(), r3["msg"][:90])
# control: with NO guard at all and no final raise, the same work DOES commit -> the test can see a commit
open(f"{WORK}/ctrl.sql", "w").write("create table public.zz_marker(id int);\n"); d_ctrl = chunk(f"{WORK}/ctrl.sql", "ctrl", 40000, ["--no-final-raise"])
clear(); send_all(d_ctrl); r4 = final(d_ctrl); left = persisted()
ck("C4", "CONTROL: unguarded text + glue without final raise DOES commit (so C1/C3 'nothing persisted' is a real observation)", r4["ok"] and left[0], r4["code"]); clean_user_objects()
# integrity guard: embedded text altered but its expected md5 left alone
tam = rd(SYN); k = tam.index("create function public.zz_f_marker() returns int language sql as $$ select 1 $$;"); tam = tam[:k] + tam[k:].replace("select 1 $$", "select 2 $$", 1)
open(f"{WORK}/tam.sql", "w").write(tam); d_tam = chunk(f"{WORK}/tam.sql", "tampered", 40000); clear(); send_all(d_tam); r5 = final(d_tam)
ck("C5", "inner integrity guard still fires through the glue: altered file refused, NOTHING ran", (not r5["ok"]) and "INTEGRITY GUARD FAILED - NOTHING WAS RUN" in r5["msg"] and "s01_marker" in r5["msg"] and nothing_left(), r5["msg"][:110])

# ---------------------------------------------------------------- D: a wrong piece is rejected by the database
d = chunk(SYN, "dtest", 40000); P = rd(d + "/piece_03.sql"); man = json.load(open(d + "/manifest.json"))["pieces"][2]
tag = "$pc03$"; a = P.index(tag) + len(tag); b = P.index(tag, a); body = P[a:b]
def mk(newbody, md5=man["md5"], nbytes=man["bytes"], seq=3):
    return f"insert into public.zz_batch_piece (batch_id, seq, body, piece_md5, piece_bytes) values ('dtest', {seq}, $pc03${newbody}$pc03$, '{md5}', {nbytes});"
lines = body.split("\n"); i0 = len(lines) // 2
var = {"one character changed": body[:500] + ("X" if body[500] != "X" else "Y") + body[501:], "one line dropped": "\n".join(lines[:i0] + lines[i0 + 1:]),
       "final newline lost": body.rstrip("\n"), "last 100 bytes cut": body.encode()[:-100].decode("utf-8", "ignore"), "tab/space or CRLF drift": body.replace("\n", "\r\n", 3),
       "multibyte char -> ASCII look-alike": body.replace("é", "e", 1).replace("—", "-", 1).replace("✓", "v", 1), "two characters swapped": body[:700] + body[701] + body[700] + body[702:]}
ck("D0", "piece 3 really contains multibyte characters (so the look-alike case is real)", len(body.encode()) != len(body), f"{len(body.encode())} bytes / {len(body)} chars")
for name, nb in var.items():
    assert nb != body, name
    r = call(mk(nb)); ck("D1", f"typed text differs ({name}) -> rejected, nothing stored", (not r["ok"]) and r["code"] == "23514" and q("select count(*) from public.zz_batch_piece where batch_id='dtest'")[0][0] == 0, r["code"])
r = call(mk(body, md5="0" * 32)); ck("D2", "right text, wrong md5 typed -> rejected (safe failure: retype only that md5)", r["code"] == "23514", r["code"])
r = call(mk(body, nbytes=man["bytes"] + 1)); ck("D3", "right text, wrong byte length typed -> rejected", r["code"] == "23514", r["code"])
r = call(mk(body, md5=man["md5"].upper())); ck("D4", "md5 in upper case -> rejected by format check", r["code"] == "23514", r["code"])
r = call(mk(body)); ck("D5", "the exact text is accepted", r["ok"] and q("select count(*) from public.zz_batch_piece where batch_id='dtest'")[0][0] == 1, "stored")
r = call(mk(body)); ck("D6", "sending the same piece again -> duplicate key (a retry cannot double-store)", r["code"] == "23505", r["code"])
for s in (0, 1000): r = call(mk(body, seq=s)); ck("D7", f"seq {s} refused", r["code"] == "23514", r["code"])
call("delete from public.zz_batch_piece where batch_id='dtest'")

# ---------------------------------------------------------------- E: missing / reordered / extra / stale / tampered piece -> glue refuses, nothing runs
def fresh(): clear(); clean_user_objects(); send_all(d_syn)
n = len(pieces(d_syn)); pm = json.load(open(d_syn + "/manifest.json"))
fresh(); call("delete from public.zz_batch_piece where seq=4"); r = final(d_syn)
ck("E1", "missing piece 4 -> refused naming 4, nothing ran", "GLUE REFUSED" in r["msg"] and "missing or different from the manifest: 4" in r["msg"] and nothing_left(), r["msg"])
fresh(); ok = [call("update public.zz_batch_piece set seq = seq + 100 where seq in (2,3)"), call("update public.zz_batch_piece set seq = case seq when 102 then 3 when 103 then 2 end where seq in (102,103)")]; assert all(x["ok"] for x in ok), ok; r = final(d_syn)
ck("E2", "pieces 2 and 3 swapped (each still self-consistent) -> refused naming 2 3, nothing ran", "different from the manifest: 2 3" in r["msg"] and nothing_left(), r["msg"])
fresh(); call(f"insert into public.zz_batch_piece select batch_id, {n + 1}, body, piece_md5, piece_bytes from public.zz_batch_piece where seq=1"); r = final(d_syn)
ck("E3", "extra piece N+1 stored -> refused, nothing ran", "Extra pieces stored" in r["msg"] and nothing_left(), r["msg"])
fresh(); call("update public.zz_batch_piece set batch_id='other' where seq=5"); r = final(d_syn)
ck("E4", "piece 5 stored under another batch id -> counted missing, refused", "manifest: 5" in r["msg"] and nothing_left(), r["msg"])
fresh(); ok = call("update public.zz_batch_piece set body = regexp_replace(body, 'return ''zz_f', 'return ''zz_g'), piece_md5 = md5(regexp_replace(body, 'return ''zz_f', 'return ''zz_g')), piece_bytes = octet_length(regexp_replace(body, 'return ''zz_f', 'return ''zz_g')) where seq=5"); assert ok["ok"] and q("select count(*) from public.zz_batch_piece where seq=5 and body like '%return ''zz_g%'")[0][0] == 1, ok; r = final(d_syn)
ck("E5", "piece 5 edited at rest with its md5/length also edited (passes the table's CHECK) -> glue still refuses, nothing ran", "manifest: 5" in r["msg"] and nothing_left(), r["msg"])
fresh(); g0 = rd(d_syn + "/91_final.sql")
for what, old, new in (("wrong whole-text md5", pm["md5"], "0" * 32), ("wrong whole-text length", f":= {pm['bytes']};", f":= {pm['bytes'] + 1};")):
    # (the per-piece check passes in these two, so only the whole-text check can catch it)
    r = call(g0.replace(old, new, 1)); ck("E6", f"glue typed with a {what} -> refused, nothing ran", "Whole text is" in (r["msg"] or "") and nothing_left(), (r["msg"] or "")[:80])
r = final(d_syn); ck("E7", "after all those refusals the untouched pieces still run (nothing was consumed or damaged)", "SYNTH REPORT" in r["msg"], r["code"])
fresh(); call(f"update public.zz_batch_piece set batch_id='stale' where batch_id='synth400'"); send_all(chunk(SYN, "synth400", 20000, dirname="synth400_20k")); r = final(d_syn)
ck("E8", "stale pieces from an earlier cut of the same batch id: new manifest refuses the old pieces", "GLUE REFUSED" in r["msg"] and nothing_left(), r["msg"][:100]); 

# ---------------------------------------------------------------- F: stops halfway
clear(); send_all(d_syn, only=set(range(1, 7)))
st = q(rd(d_syn + "/90_status.sql")); ck("F1", "after a stopped chat, the read-only status query lists exactly the pieces stored and intact", [x[0] for x in st] == list(range(1, 7)) and all(x[3] for x in st), f"stored 1..{len(st)}")
r = call(rd(d_syn + "/piece_03.sql")); ck("F2", "resuming chat re-sending an already stored piece is refused, not duplicated", r["code"] == "23505", r["code"])
r = final(d_syn); ck("F3", "final call with only 6 of N pieces -> refused naming 7..N, nothing ran", "GLUE REFUSED" in r["msg"] and "7 " in r["msg"] and nothing_left(), r["msg"][:100])
send_all(d_syn, only=set(range(7, n + 1))); r = final(d_syn); ck("F4", "after sending only the missing pieces, the run completes", "SYNTH REPORT" in r["msg"], r["code"])
# kill the backend mid-run: a 420 KB batch with a 30 s sleep file inside it
SLOW = WORK + "/../synth_slow/synth.sql"
d_slow = chunk(SLOW, "slow", 40000); clear(); send_all(d_slow)
c = conn(); res = {}
def runit(): res["r"] = call(rd(d_slow + "/91_final.sql"), c=c)
th = threading.Thread(target=runit); th.start(); time.sleep(1.5)
call("select pg_terminate_backend(pid) from pg_stat_activity where query like '%glue%' and pid <> pg_backend_pid() and datname='t'", user="postgres")
th.join(); time.sleep(0.3)
ck("F5", "backend killed mid-run of a 420 KB batch: nothing persisted, pieces intact, table still usable", (not res["r"]["ok"]) and nothing_left() and q("select count(*) from public.zz_batch_piece")[0][0] == len(pieces(d_slow)), f"{len(pieces(d_slow))} pieces intact; {(res['r']['msg'] or '')[:60]}")
# statement timeout / user cancel hits mid-run (QUERY_CANCELED is NOT caught by WHEN OTHERS)
g = rd(d_slow + "/91_final.sql").replace("statement_timeout = '50s'", "statement_timeout = '2s'"); t0 = time.time(); r = call(g)
ck("F6", "statement_timeout inside the glue call stops a runaway 420 KB batch; nothing persisted", (not r["ok"]) and r["code"] == "57014" and nothing_left(), f"{r['code']} after {time.time()-t0:.1f}s")
ck("F7", "...and the error text the chat receives stays small (no 420 KB statement in CONTEXT)", r["errbytes"] < 20000, f"error {r['errbytes']} B")

# ---------------------------------------------------------------- L: text that cannot run through EXECUTE; M: canary
open(f"{WORK}/txn.sql", "w").write("begin;\ncreate table public.zz_ctrl(id int);\nrollback;\n")
p = subprocess.run([sys.executable, CHUNK, f"{WORK}/txn.sql", "--batch-id", "txn", "--max-bytes", "40000", "--out", f"{WORK}/txn_refused"], capture_output=True, text=True)
ck("L1", "chunk_batch.py refuses text with its own top-level BEGIN/ROLLBACK (cannot run inside the glue)", p.returncode != 0 and "REFUSED" in p.stderr, p.stderr.splitlines()[0][:110] if p.stderr else "")
d_txn = chunk(f"{WORK}/txn.sql", "txn", 40000, ["--allow-txn-control"]); clear(); send_all(d_txn); r = final(d_txn)
ck("L2", "...and if forced through anyway, PostgreSQL itself refuses it and nothing persists (so the refusal is not just a lint)", (not r["ok"]) and nothing_left() and not q("select to_regclass('public.zz_ctrl') is not null")[0][0], f"{r['code']}: {r['msg'][:90]}")
ck("L3", "the real overseer batch and the synthetic batch pass the transaction-control check", True, "both were chunked above without the override")
d_can = chunk(SYN, "canary_host", 40000); can = rd(d_can + "/08_canary.sql")
r = call(can); ck("M1", "canary (tab, multibyte, backslash, $$, quotes, %, trailing spaces, blank lines, 1.9 KB line) arrives byte-exact; it is a read-only select (no write)", r["ok"] and r["rows"][0][0] is True, r["rows"][0][:2])
for name, f in (("tabs turned into spaces", lambda t: t.replace("\t", "    ")), ("trailing spaces stripped", lambda t: t.replace("   \n", "\n")), ("multibyte NFC->ASCII", lambda t: t.replace("\u00e9", "e")), ("blank lines collapsed", lambda t: t.replace("\n\n\n", "\n")), ("CRLF line ends", lambda t: t.replace("\n", "\r\n"))):
    changed = f(can); assert changed != can, name
    r = call(changed); ck("M2", f"canary reports canary_intact = false if the connector would do this in transit: {name}", r["ok"] and r["rows"][0][0] is False, r["rows"][0][:2] if r["ok"] else r["code"])
clear()
print("SUITE FAILS:", fails); sys.exit(1 if fails else 0)
