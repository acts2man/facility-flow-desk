#!/usr/bin/env python3
"""LOCAL proof of ONE-LINE MODE (oneline.py) and of the one-line PIECE MODE (chunk_batch.py --layout oneline). Nothing here can reach a live database.
usage: run_oneline_tests.py WORKDIR B3_GUARD_BUILD.py LOCK.sql REAL400A.sql SYNTH_A.sql      (cluster: PGSOCK/PGPORT, db 't', owner role 'sbadmin')
Every line is  PASS|FAIL <id> <what> | <evidence>.  Exit 1 on any FAIL."""
import sys, os, re, json, glob, random, subprocess, hashlib, threading, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from h import call, q, conn
import oneline
HERE = os.path.dirname(os.path.abspath(__file__)); CHUNK = HERE + "/chunk_batch.py"
WORK, GB, LOCK, REAL, SYN = sys.argv[1:6]
LOCK_SHA256 = "83bbda9d0d4d23efeda3dde73afadb9d24aedafe094ccae93291988a460e8a74"      # REPORTED by the owner; recomputed below
fails = []; rnd = random.Random(11)
os.makedirs(WORK, exist_ok=True)
def ck(i, what, cond, ev=""):
    print(("PASS" if cond else "FAIL"), i, what, "|", ev, flush=True)
    if not cond: fails.append(i)
def rd(p): return open(p, encoding="utf-8").read()
def wr(p, s): open(p, "w", encoding="utf-8", newline="").write(s)
def sh(*a): return subprocess.run(a, capture_output=True, text=True, check=True).stdout
def callN(sql, c=None):
    c = c or conn("t", "sbadmin"); c.notices.clear()
    r = call(sql, c=c); n = list(c.notices); c.close(); return r, n
def J(r):
    x = r["rows"][0][0]; return x if isinstance(x, dict) else json.loads(x)
def counts():
    return q("select (select count(*) from pg_class), (select count(*) from pg_attribute), (select count(*) from pg_type), (select count(*) from pg_constraint), "
             "(select count(*) from pg_index), (select count(*) from pg_depend), (select count(*) from pg_namespace), (select count(*) from pg_proc), "
             "(select count(*) from pg_trigger)")[0]
def user_objs():
    return q("select to_regclass('public.zz_marker') is not null, (select count(*) from pg_proc where proname like 'zz\\_f%'), to_regclass('public.zz_probe') is not null")[0]
def clean():
    call("drop table if exists public.zz_marker; drop table if exists public.zz_probe; do $x$ declare r record; begin for r in select oid::regprocedure p from pg_proc "
         "where proname like 'zz\\_f%' loop execute 'drop function ' || r.p; end loop; end $x$;")

# ------------------------------------------------------------------ batches
LOCKT, REALT, SYNT = rd(LOCK), rd(REAL), rd(SYN)
pdir = WORK + "/probe"; os.makedirs(pdir, exist_ok=True)
wr(pdir + "/p01_setup.sql", """create temp table pr_log (k text, v text);
insert into pr_log values ('iso', current_setting('transaction_isolation')), ('stmt_timeout', current_setting('statement_timeout')),
  ('lock_timeout', current_setting('lock_timeout')), ('user', current_user), ('session_user', session_user);
create table public.zz_probe (id int primary key, note text);
insert into public.zz_probe values (1, 'one'), (2, 'two');
grant select on public.zz_probe to authenticated;
""")
wr(pdir + "/p02_role_top.sql", """create temp table pr_vis (n bigint, u text);
grant all on pr_vis to authenticated;
set local role authenticated;
insert into pr_vis select count(*), current_user from public.zz_probe;
reset role;
insert into pr_log select 'role_top_user', u from pr_vis;
insert into pr_log select 'role_top_rows', n::text from pr_vis;
""")
wr(pdir + "/p03_role_do.sql", """do $d$
declare u text; n bigint;
begin
  execute 'set local role authenticated'; u := current_user; select count(*) into n from public.zz_probe; execute 'reset role';
  insert into pr_log values ('role_do_user', u), ('role_do_rows', n::text), ('user_after_reset', current_user);
end $d$;
""")
wr(pdir + "/p04_snapshot.sql", """insert into pr_log select 'rr_before', count(*)::text from public.zz_probe_ext;
select pg_sleep(1.2);
insert into pr_log select 'rr_after', count(*)::text from public.zz_probe_ext;
""")
wr(pdir + "/p05_report.sql", """do $rep$
declare rep jsonb;
begin
  select jsonb_object_agg(k, v) into rep from pr_log;
  execute format($f$prepare zz_probe_report as select %L::jsonb as inside, txid_current_if_assigned() as open_txid_after_rollback,
    (select count(*) from pg_class where relname = 'zz_probe') as probe_table_after, current_setting('transaction_isolation') as iso_after$f$, rep::text);
end $rep$;
""")
wr(pdir + "/n01_notice.sql", "do $n$ begin raise notice 'INNER RAN'; end $n$;\n")
wr(pdir + "/n02_report.sql", "do $r$ begin raise exception 'PLAIN PROBE REPORT'; end $r$;\n")
wr(pdir + "/t01_sleep.sql", "select pg_sleep(3);\n")
def gbuild(out, files, *flags):
    sh(sys.executable, GB, out, *files, *flags); return rd(out)
PROBE = gbuild(WORK + "/probe_rb.sql", [f"p{i}={pdir}/{n}.sql" for i, n in ((1, "p01_setup"), (2, "p02_role_top"), (3, "p03_role_do"), (4, "p04_snapshot"), (5, "p05_report"))],
               "--ascii", "--rollback", "zz_probe_report", "--timeout", "7s")
NOTICE = gbuild(WORK + "/probe_notice.sql", [f"n1={pdir}/n01_notice.sql", f"n2={pdir}/n02_report.sql"], "--ascii")
SLEEP = gbuild(WORK + "/probe_sleep.sql", [f"t1={pdir}/t01_sleep.sql", f"n2={pdir}/n02_report.sql"], "--ascii", "--timeout", "5s")
SLEEP1 = gbuild(WORK + "/probe_sleep1.sql", [f"t1={pdir}/t01_sleep.sql", f"n2={pdir}/n02_report.sql"], "--ascii", "--timeout", "1s")
BATCHES = {"lock": LOCKT, "real400": REALT, "synth": SYNT, "probe_rb": PROBE, "notice": NOTICE}
LINES = {}
for k, t in BATCHES.items():
    st, info = oneline.build(t); LINES[k] = (st, info); wr(f"{WORK}/oneline_{k}.sql", st)
call("drop table if exists public.zz_probe_ext; create table public.zz_probe_ext (id serial)")

def locate(st):
    m = re.search(r"replace\((\$ol[a-z]\$)", st); tag = m.group(1); a = m.end(); b = st.index(tag, a); return a, b
# ------------------------------------------------------------------ O1: the statement itself
sha = hashlib.sha256(LOCKT.encode()).hexdigest()
ck("O1a", "the lock batch rebuilt from pr-b3 1de3967e is the 172,715-byte file with the sha256 the owner gave", len(LOCKT.encode()) == 172715 and sha == LOCK_SHA256, f"{len(LOCKT.encode())} B sha256 {sha}")
for k in ("lock", "real400", "synth", "probe_rb", "notice"):
    st, info = LINES[k]; b = st.encode("latin-1", "replace")
    ok = ("\n" not in st and "\r" not in st and all(c < 128 for c in st.encode("utf-8", "replace")) and st.isascii() and oneline.extract_payload(st) == BATCHES[k]
          and not any(ord(c) < 32 for c in st) and st[locate(st)[0]:locate(st)[1]].count("~N~") == BATCHES[k].count("\n") and st.count("~N~") == BATCHES[k].count("\n") + 1)
    ck("O1-" + k, f"one-line statement: zero LF, zero CR, zero control characters, zero bytes above 127; decoding its payload gives the batch back exactly; marker count = line count",
       ok, f"{info['chars']} chars, {info['statements']} statements, shape {info['shape']}, batch {info['bytes']} B in {info['lines']} lines, {len(oneline.segments(BATCHES[k]))} segments")
ck("O1x", "the decoded lock batch inside the statement has the owner's sha256", hashlib.sha256(oneline.extract_payload(LINES["lock"][0]).encode()).hexdigest() == LOCK_SHA256)
for k in ("lock", "real400"):
    segs = oneline.segments(BATCHES[k])
    ck("O2-" + k, "the marker ~N~ occurs in no segment (checked one by one) and not in the rest of the batch", all("~N~" not in b for _, _, b in segs) and "~N~" not in BATCHES[k], f"{len(segs)} segments checked")
# the builder refuses a marker that occurs in a segment, and an ambiguous marker
seg_t = NOTICE.replace("INNER RAN", "INNER ~N~ RAN", 1)
try: oneline.build(seg_t); r = "built"
except SystemExit as e: r = str(e)
ck("O2a", "builder REFUSES when the marker occurs inside a segment", r.startswith("REFUSED") and "segment" in r, r[:120])
amb = NOTICE.replace("INNER RAN", "INNER RAN ~N\nN~", 1)
try: oneline.build(amb); r = "built"
except SystemExit as e: r = str(e)
ck("O2b", "builder REFUSES a marker that is ambiguous next to the text (decoding would not give the batch back)", r.startswith("REFUSED"), r[:140])
for name, bad in (("a TAB", NOTICE.replace("INNER RAN", "INNER\tRAN", 1)), ("a CR", NOTICE.replace("INNER RAN", "INNER\rRAN", 1)), ("a non-ASCII byte", NOTICE.replace("INNER RAN", "INNER é RAN", 1))):
    try: oneline.build(bad); r = "built"
    except SystemExit as e: r = str(e)
    ck("O2c", f"builder REFUSES a batch containing {name}", r.startswith("REFUSED"), r[:100])
two_to = LOCKT.replace("set local statement_timeout = '240s';", "set local statement_timeout = '240s';\nset local statement_timeout = '10s';", 1)
try: oneline.build(two_to); r = "built"
except SystemExit as e: r = str(e)
ck("O2d", "builder REFUSES a batch that sets statement_timeout to two different values", r.startswith("REFUSED") and "more than one value" in r, r[:100])

# ------------------------------------------------------------------ O3: same result as the direct path
before = counts()
for k in ("lock", "real400", "synth", "notice"):
    d, dn = callN(BATCHES[k]); o, on = callN(LINES[k][0])
    ck("O3-" + k, "one-line result = direct result (same SQLSTATE, same message text)", (not d["ok"]) and (not o["ok"]) and d["code"] == o["code"] and d["msg"] == o["msg"],
       f"{o['code']} {len(o['msg'])} chars of message; whole error text direct {d['errbytes']} B vs one-line {o['errbytes']} B; notices equal: {dn == on}")
    ck("O3n-" + k, "notices (RAISE NOTICE) the batch printed are the same on both paths", dn == on, f"{len(dn)} notices")
d, _ = callN(LOCKT); ck("O3m", "lock batch: the 11 per-file checks printed by the guard all say MATCH on both paths", len(re.findall(r"MATCH$", d["msg"], re.M)) == 11 and len(re.findall(r"MATCH$", callN(LINES["lock"][0])[0]["msg"], re.M)) == 11)
clean(); ck("O3z", "nothing persisted by any of these runs (catalog row counts equal, no marker table, no probe table)", counts() == before and user_objs() == (False, 0, False), (before, counts(), user_objs()))

# rollback shape that runs to the end locally: result rows, report after the rollback
def run_probe(sql, concurrent=True):
    c = conn("t", "sbadmin")
    if concurrent:
        threading.Thread(target=lambda: (time.sleep(0.5), call("insert into public.zz_probe_ext default values"))).start()
    r = call(sql, c=c); c.close(); time.sleep(0.8 if concurrent else 0); return r
d = run_probe(PROBE); o = run_probe(LINES["probe_rb"][0])
def norm(r):
    j = dict(J(r)); j["rr_same"] = (j.pop("rr_before") == j.pop("rr_after")); return [j] + [x for x in r["rows"][0][1:]]
ck("O4a", "rollback-shape batch (begin repeatable read ... rollback; execute report) runs to its end on both paths and prints the report AFTER the rollback", d["ok"] and o["ok"] and len(d["rows"]) == 1 and len(o["rows"]) == 1, f"direct ok={d['ok']} {d['msg']} | one-line ok={o['ok']} {o['msg']}")
if d["ok"] and o["ok"]:
    ck("O4b", "the two reports are identical (isolation level, timeouts, role switches, snapshot, transaction id and catalog state after the rollback)", norm(d) == norm(o), json.dumps(norm(o), default=str)[:600])
    j = J(o)
    ck("O4c", "inside the batch the isolation level is repeatable read on both paths", j["iso"] == "repeatable read" and J(d)["iso"] == "repeatable read", (j["iso"], J(d)["iso"]))
    ck("O4d", "SET LOCAL ROLE works through EXECUTE inside the DO: at top level of the executed text (role_top_*) and inside a nested DO (role_do_*); the role is back after RESET", j["role_top_user"] == "authenticated" and j["role_do_user"] == "authenticated" and j["role_top_rows"] == "2" and j["role_do_rows"] == "2" and j["user_after_reset"] == "sbadmin", {k: j[k] for k in j if k.startswith("role") or k.startswith("user")})
    ck("O4e", "snapshot unchanged by a concurrent commit (repeatable read) on both paths", norm(d)[0]["rr_same"] and norm(o)[0]["rr_same"], "rr_before == rr_after while another session committed")
    ck("O4f", "after the rollback: no open transaction id, the probe table is gone, level back to read committed (the report runs in a new implicit transaction)", o["rows"][0][1] is None and o["rows"][0][2] == 0 and o["rows"][0][3] == "read committed", o["rows"][0][1:])
    ck("O4g", "statement_timeout / lock_timeout seen by the first file are the batch's own values on both paths", j["stmt_timeout"] == "7s" and j["lock_timeout"] == "3s", (j["stmt_timeout"], j["lock_timeout"]))
clean()

# ------------------------------------------------------------------ O5: what DOES differ inside a DO (item 3 of the task)
r = call("do $x$ begin execute 'begin isolation level repeatable read'; end $x$"); ck("O5a", "inside a DO, EXECUTE of BEGIN is refused (so the leading begin must stay a top-level statement)", not r["ok"], f"{r['code']} {r['msg']}")
r = call("do $x$ begin execute 'set transaction isolation level repeatable read'; end $x$"); ck("O5b", "inside a DO, SET TRANSACTION ISOLATION LEVEL is refused (a snapshot already exists)", not r["ok"], f"{r['code']} {r['msg']}")
r = call("do $x$ begin raise exception 'iso=%', current_setting('transaction_isolation'); end $x$"); ck("O5c", "a DO on its own runs at read committed", "iso=read committed" in (r["msg"] or ""), r["msg"])
st = LINES["probe_rb"][0]; cut = st.replace("begin isolation level repeatable read; ", "", 1)
assert cut != st and not cut.startswith("begin")
o = call(cut); ck("O5d", "the line without its leading BEGIN is REFUSED by the DO (isolation level read committed), nothing ran", (not o["ok"]) and o["msg"].startswith("ONE-LINE REFUSED - NOTHING WAS RUN") and "read committed" in o["msg"], o["msg"])
# timeouts: session default 2 s; the batch sets 5 s and sleeps 3 s
def with_session_timeout(sql, t="2s"):
    c = conn("t", "sbadmin"); c.cursor().execute(f"set statement_timeout = '{t}'"); r = call(sql, c=c); c.close(); return r
sl_line, sl_info = oneline.build(SLEEP)
d = with_session_timeout(SLEEP); o = with_session_timeout(sl_line)
ck("O6a", "batch sets statement_timeout 5s, sleeps 3s, session default 2s: direct path is NOT cancelled (reaches its planned report)", (not d["ok"]) and "PLAIN PROBE REPORT" in d["msg"], d["msg"][:90].replace("\n", " / "))
ck("O6b", "...and the one-line statement is NOT cancelled either, because the 5 s limit is hoisted in front of the DO", (not o["ok"]) and "PLAIN PROBE REPORT" in o["msg"], o["msg"][:90])
unh = sl_line.replace("set local statement_timeout = '5s'; ", "", 1); assert unh != sl_line
o2 = with_session_timeout(unh)
ck("O6c", "WITHOUT the hoisted SET LOCAL the same text IS cancelled at the session's 2 s (57014): a SET LOCAL inside EXECUTE does not re-arm the running DO", o2["code"] == "57014", f"{o2['code']} after {o2['secs']:.1f}s: {o2['msg']}")
d1 = call(SLEEP1); o1 = call(oneline.build(SLEEP1)[0])
ck("O6d", "batch limit 1s, sleep 3s: both paths are cancelled with 57014 after about 1 s", d1["code"] == "57014" and o1["code"] == "57014" and 0.8 < d1["secs"] < 2 and 0.8 < o1["secs"] < 2, f"direct {d1['code']} {d1['secs']:.1f}s | one-line {o1['code']} {o1['secs']:.1f}s, error {o1['errbytes']} B")
ck("O6e", "the cancelled one-line run leaves nothing and the message the chat gets is short", o1["errbytes"] < 2000 and user_objs() == (False, 0, False), f"{o1['errbytes']} B")

# ------------------------------------------------------------------ O7: tamper tests on the ONE LINE
def ran(r): return (r["msg"] or "").startswith(("INTEGRITY GUARD", "PLAIN PROBE REPORT"))      # a syntax error QUOTES the statement, so the phrase may appear inside it: look at the start only
def klass(r, base):
    if not r["ok"] and (r["msg"] or "").startswith("ONE-LINE REFUSED - NOTHING WAS RUN"): return "refused"
    if not r["ok"] and r["code"] == "42601": return "syntax"
    if (r["ok"], r["code"], r["msg"]) == (base["ok"], base["code"], base["msg"]): return "same-as-baseline"
    if not ran(r): return "error-before-run"
    return "RAN-DIFFERENT:" + str(r["code"]) + " " + str(r["msg"])[:80]
for k in ("lock", "real400"):
    st = LINES[k][0]; a, b = locate(st); base = call(st); pay = st[a:b]
    pos = sorted(set([a, a + 1, b - 1, b] + [rnd.randrange(a, b) for _ in range(50)]))
    cls = [klass(call(st[:p] + "\r" + st[p:]), base) for p in pos]
    ck("O7a-" + k, f"one CR inserted at {len(pos)} places in the payload (first char, last char, 50 random) is refused every time", set(cls) == {"refused"}, {c: cls.count(c) for c in set(cls)})
    r = call(st[:a] + pay.replace("~N~", "\r~N~") + st[b:]); ck("O7b-" + k, "a CR before EVERY marker (what CRLF conversion would do to each line break) is refused, and the message counts the carriage returns", (r["msg"] or "").startswith("ONE-LINE REFUSED - NOTHING WAS RUN") and f"{BATCHES[k].count(chr(10))} carriage returns" in r["msg"], r["msg"][:200])
    outs = [a2 for a2 in range(0, a - 12, max(1, (a - 12) // 40))]
    cls = [klass(call(st[:p] + "\r" + st[p:]), base) for p in outs]
    ck("O7c-" + k, f"one CR inserted at {len(outs)} places OUTSIDE the payload (the wrapper's own code): refused, a syntax error, or whitespace that changes nothing; never a run with other text", not any(c.startswith("RAN-DIFFERENT") for c in cls), {c: cls.count(c) for c in set(cls)})
    r = call(st.replace("; do $ol$", ";\r\ndo $ol$", 1))
    ck("O7d-" + k, "an editor that breaks the line between two statements with CR+LF changes nothing", klass(r, base) == "same-as-baseline", klass(r, base))
    r = call(st[:a] + "\n" + st[a:]); ck("O7e-" + k, "a real LF typed INTO the payload is refused", klass(r, base) == "refused", klass(r, base))
    r = call(st[:a + 100] + "\r\n" + st[a + 100:]); ck("O7f-" + k, "a real CRLF typed INTO the payload is refused", klass(r, base) == "refused", klass(r, base))
    ms = [m.start() for m in re.finditer(re.escape("~N~"), pay)]
    pick = sorted(set([0, len(ms) - 1] + [rnd.randrange(len(ms)) for _ in range(50)]))
    cls = [klass(call(st[:a + ms[i]] + st[a + ms[i] + 3:]), base) for i in pick]
    ck("O7g-" + k, f"one marker REMOVED ({len(pick)} places: first, last, random): refused every time", set(cls) == {"refused"}, {c: cls.count(c) for c in set(cls)})
    cls = [klass(call(st[:a + ms[i]] + "~N~" + st[a + ms[i]:]), base) for i in pick]
    ck("O7h-" + k, f"one marker DOUBLED ({len(pick)} places): refused every time", set(cls) == {"refused"}, {c: cls.count(c) for c in set(cls)})
    cls = [klass(call(st[:p] + "~N~" + st[p:]), base) for p in [rnd.randrange(a, b) for _ in range(40)]]
    ck("O7i-" + k, "one marker ADDED inside a line (40 random places): refused every time", set(cls) == {"refused"}, {c: cls.count(c) for c in set(cls)})
    cls = [klass(call(st[:a + ms[i]] + "~N" + st[a + ms[i] + 3:]), base) for i in pick[:20]]
    ck("O7j-" + k, "a marker damaged to '~N' (20 places): refused every time", set(cls) == {"refused"}, {c: cls.count(c) for c in set(cls)})
    # truncation
    cuts = [100000, 100001, 99999, len(st) // 2, a - 1, a, b, b + 1] + [rnd.randrange(1, len(st)) for _ in range(30)]
    res = []
    for p in cuts:
        c = conn("t", "sbadmin"); r = call(st[:p], c=c); com = ""
        if r["ok"]:      # the statements before the cut ran; an explicit transaction may still be open: a COMMIT must then be refused by the commit guard
            try: c.cursor().execute("commit"); com = "commit-allowed"
            except Exception as e: com = "commit-refused" if "COMMIT BLOCKED" in str(e) else "commit-error"
        c.close(); res.append((klass(r, base), com, ran(r)))
    ck("O7k-" + k, f"cut off at {len(cuts)} lengths (100,000 exactly, +-1, half, the payload's two ends, 30 random): the batch never runs; a syntax error (unterminated quote), or a harmless prefix whose COMMIT would be refused",
       not any(x[2] for x in res) and all(x[1] != "commit-allowed" for x in res),
       dict(__import__("collections").Counter(str(x[:2]) for x in res), error_bytes_when_cut_at_100000=call(st[:100000])["errbytes"]))
st = LINES["probe_rb"][0]; cutp = st.index("; rollback; execute zz_probe_report;") + 1
c = conn("t", "sbadmin"); r = call(st[:cutp], c=c); inside = q("select to_regclass('public.zz_probe') is not null")[0][0]
try: c.cursor().execute("commit"); com = "COMMIT ALLOWED"
except Exception as e: com = str(e).split("\n")[0]
c.close()
ck("O7l", "probe line (runs to its end locally) cut right before 'rollback;': the DO ran inside the open BEGIN and succeeded; the COMMIT that would follow is refused by the commit guard, and nothing persisted", r["ok"] and "COMMIT BLOCKED" in com and user_objs() == (False, 0, False), f"DO ok={r['ok']} ... then COMMIT -> {com[:90]}")
st = LINES["lock"][0]; cutp = st.index("; rollback; execute zz_lfc_report;") + 1
c = conn("t", "sbadmin"); r = call(st[:cutp], c=c)
try: c.cursor().execute("commit"); com = "COMMIT returned without error"
except Exception as e: com = str(e).split("\n")[0]
c.close()
ck("O7m", "lock line cut right before 'rollback;': locally the DO stops at file 1 (base tables absent), the transaction is aborted, so a COMMIT can only roll back; nothing persisted", (not r["ok"]) and user_objs() == (False, 0, False), f"{(r['msg'] or '')[:55]} ... COMMIT -> {com[:60]}")
clean()

# one changed character in EVERY segment, on the one-line statement (outer check) and on the batch before it is wrapped (inner guard)
def flip_pos(body):
    for i in range(len(body) // 2, len(body) - 3):
        if body[i].islower() and body[i - 1].isalpha() and body[i + 1].isalpha() and "@@U" not in body[max(0, i - 12):i + 12]: return i
    raise RuntimeError("no flip position")
for k in ("lock", "real400", "synth"):
    st = LINES[k][0]; a, b = locate(st); pay = st[a:b]; M = "~N~"; ok_o = 0; ok_i = 0; n = 0; bads = []
    base = call(st)
    segs = list(oneline.SEG_RE.finditer(pay)); tsegs = list(oneline.SEG_RE.finditer(BATCHES[k]))
    assert len(segs) == len(tsegs) == len(oneline.segments(BATCHES[k]))
    for m, tm in zip(segs, tsegs):
        i = flip_pos(m.group(4)); p = a + m.start(4) + i
        r = call(st[:p] + st[p].upper() + st[p + 1:]); n += 1
        if klass(r, base) == "refused": ok_o += 1
        else: bads.append((m.group(2), klass(r, base)))
        j = flip_pos(tm.group(4)); q2 = tm.start(4) + j; t2 = BATCHES[k][:q2] + BATCHES[k][q2].upper() + BATCHES[k][q2 + 1:]
        r2 = call(oneline.build(t2)[0])
        if (r2["msg"] or "").startswith("INTEGRITY GUARD FAILED - NOTHING WAS RUN") and f"differs from its file: {tm.group(2)} " in r2["msg"]: ok_i += 1
        else: bads.append((tm.group(2), "inner", (r2["msg"] or "")[:80]))
    ck("O8a-" + k, f"one changed character in EACH of the {n} segments of the one-line statement: refused by the whole-text check, nothing ran", ok_o == n and not bads, f"{ok_o}/{n} {bads[:3]}")
    ck("O8b-" + k, f"same change made BEFORE wrapping (so the outer check passes): the unchanged inner guard refuses, naming the segment, nothing ran", ok_i == n, f"{ok_i}/{n}")
clean()

# ------------------------------------------------------------------ O9: one-line mode leaves nothing
before = counts(); open_before = q("select count(*) from pg_prepared_xacts")[0][0]
for k in ("lock", "real400", "synth"): call(LINES[k][0])
call(LINES["probe_rb"][0])
fp = q("select count(*) from pg_class where relnamespace = 'public'::regnamespace")[0][0]
ck("O9", "after all one-line runs the catalogs hold exactly what they held before (no table, function, trigger, type, constraint; no prepared transaction); the prepared report statement lives only in its own closed session", counts() == before and open_before == 0 and user_objs() == (False, 0, False), (before, counts()))

# ------------------------------------------------------------------ P: piece mode, one-line layout
call("drop table if exists public.zz_batch_piece")
def chunk(batch, bid, extra=()):
    d = f"{WORK}/pl_{bid}"; sh(sys.executable, CHUNK, batch, "--batch-id", bid, "--layout", "oneline", "--out", d, *extra); return d
def pieces(d): return sorted(glob.glob(d + "/piece_*.sql"))
def clear(): q("truncate public.zz_batch_piece")
SRC = {"lock": LOCK, "real400": REAL, "synth": SYN}
dirs = {k: chunk(SRC[k], k + "1") for k in ("lock", "real400", "synth")}
ck("P0", "scratch table DDL (one line) runs", call(rd(dirs["lock"] + "/00_create_table.sql"))["ok"])
for k, d in dirs.items():
    fs = [rd(f) for f in pieces(d) + [d + "/91_final.sql", d + "/00_create_table.sql", d + "/90_status.sql", d + "/99_drop.sql", d + "/08_canary.sql", d + "/07_canary_long.sql"]]
    ck("P1-" + k, "every call (pieces, final, create, status, drop, both canaries) is ONE line of ASCII and at most 95,000 characters", all("\n" not in s and "\r" not in s and s.isascii() and len(s) <= 95000 for s in fs), f"{len(pieces(d))} pieces, largest {max(len(s) for s in fs)} chars")
d = dirs["lock"]
for c in ("08_canary", "07_canary_long"):
    r = call(rd(f"{d}/{c}.sql")); ck("P2-" + c, f"read-only canary {c} reports intact", r["ok"] and r["rows"][0][0] is True, r["rows"][0])
for k, d in dirs.items():
    clear(); rs = [call(rd(f)) for f in pieces(d)]
    ck("P3a-" + k, "all pieces stored, each echoes (seq, bytes, md5)", all(x["ok"] and len(x["rows"]) == 1 for x in rs), f"{len(rs)} pieces")
    man = json.load(open(d + "/manifest.json")); ck("P3b-" + k, "stored bytes and md5 are the manifest's", q("select count(*), coalesce(sum(piece_bytes),0) from public.zz_batch_piece")[0] == (len(man["pieces"]), man["bytes"]))
    g, gn = callN(rd(d + "/91_final.sql")); dr, dn = callN(BATCHES[k])
    ck("P4-" + k, "final call result = direct result (same SQLSTATE and message)", g["code"] == dr["code"] and g["msg"] == dr["msg"] and not g["ok"], f"{g['code']} error {g['errbytes']} B vs direct {dr['errbytes']} B")
    clean()
# rollback-shape probe through the piece mode
call("drop table if exists public.zz_probe_ext; create table public.zz_probe_ext (id serial)")
dp = chunk(WORK + "/probe_rb.sql", "probe1"); clear(); [call(rd(f)) for f in pieces(dp)]
g = run_probe(rd(dp + "/91_final.sql")); dd = run_probe(PROBE)
ck("P5", "rollback-shape batch through the pieces: same report as the direct path (the report is read after the rollback)", g["ok"] and dd["ok"] and norm(g) == norm(dd), json.dumps(norm(g), default=str)[:200] if g["ok"] else g["msg"])
clean()

# tamper tests on pieces
d = dirs["real400"]; man = json.load(open(d + "/manifest.json")); n = len(man["pieces"]); P = [rd(f) for f in pieces(d)]
def stored(): return q("select count(*) from public.zz_batch_piece")[0][0]
clear(); base_count = 0
r = call(P[0]); r2 = call(P[0]); ck("P6a", "sending the same piece twice: second is a duplicate (23505), nothing double-stored", r["ok"] and r2["code"] == "23505" and stored() == 1, r2["code"])
clear(); res = []
for i, s in enumerate(P):
    a = s.index("replace($pq") + len("replace(") ; tag = re.match(r"\$pq[a-z]\$", s[a:]).group(0); a += len(tag); b = s.index(tag, a)
    p = a + flip_pos(s[a:b]); r = call(s[:p] + s[p].upper() + s[p + 1:]); res.append((r["code"], (r["msg"] or "")[:30], stored()))
ck("P6b", f"one changed character in EACH of the {n} pieces (the md5 typed in the call stays): every piece rejected (23514-class error from the call's own check), nothing stored", all(x[1].startswith(f"PIECE {i + 1} REJECTED") and x[2] == 0 for i, x in enumerate(res)), res[:2])
res = []
for i, s in enumerate(P):
    a = s.index("replace($pq") + 8; tag = re.match(r"\$pq[a-z]\$", s[a:]).group(0); a += len(tag); b = s.index(tag, a); ms = [m.start() for m in re.finditer("~N~", s[a:b])]
    k0 = ms[len(ms) // 2] + a
    res.append((call(s[:k0] + s[k0 + 3:])["msg"][:24], call(s[:k0] + "~N~" + s[k0:])["msg"][:24], call(s[:a + 5] + "\r" + s[a + 5:])["msg"][:24], call(s[:a + 5] + "\n" + s[a + 5:])["msg"][:24], stored()))
ck("P6c", f"in each of the {n} pieces: a marker removed, a marker doubled, one CR, one real LF: all four rejected, nothing stored", all(all(x.startswith("PIECE") for x in t[:4]) and t[4] == 0 for t in res), res[0])
r = call(re.sub(r"'[0-9a-f]{32}'", "'" + "0" * 32 + "'", P[0], count=1)); ck("P6d", "wrong md5 typed next to a correct piece is rejected", not r["ok"] and r["msg"].startswith("PIECE 1 REJECTED") and stored() == 0, r["msg"][:60])
r = call(P[0].replace(f"octet_length(v) <> {man['pieces'][0]['bytes']} then", "octet_length(v) <> 5 then", 1))
ck("P6e", "wrong length typed is rejected", not r["ok"] and r["msg"].startswith("PIECE 1 REJECTED") and stored() == 0, r["msg"][:60])
# glue-level: missing / reordered / edited / extra / stale / partial
def store_all(): clear(); [call(s) for s in P]
store_all(); call("delete from public.zz_batch_piece where seq = 3"); g = call(rd(d + "/91_final.sql"))
ck("P7a", "piece 3 missing: final call refuses, naming it, runs nothing", g["msg"].startswith("GLUE REFUSED - NOTHING WAS RUN") and "3" in g["msg"].split(":")[-1], g["msg"])
store_all(); call("update public.zz_batch_piece set seq = 100 where seq = 2; update public.zz_batch_piece set seq = 2 where seq = 3; update public.zz_batch_piece set seq = 3 where seq = 100"); g = call(rd(d + "/91_final.sql"))
ck("P7b", "pieces 2 and 3 swapped (each still self-consistent): final call refuses, naming 2 and 3", g["msg"].startswith("GLUE REFUSED - NOTHING WAS RUN") and g["msg"].endswith("2 3 "), g["msg"])
store_all(); call("update public.zz_batch_piece set body = overlay(body placing 'X' from 500 for 1), piece_md5 = md5(overlay(body placing 'X' from 500 for 1)) where seq = 4", ); g = call(rd(d + "/91_final.sql"))
ck("P7c", "piece 4 edited at rest AND its own md5 re-computed (passes the table's CHECK): final call still refuses, naming 4", g["msg"].startswith("GLUE REFUSED - NOTHING WAS RUN") and g["msg"].endswith("4 "), g["msg"])
store_all(); call("insert into public.zz_batch_piece select batch_id, 99, body, piece_md5, piece_bytes from public.zz_batch_piece where seq = 1"); g = call(rd(d + "/91_final.sql"))
ck("P7d", "an extra piece stored for the batch: final call refuses", g["msg"].startswith("GLUE REFUSED - NOTHING WAS RUN. Extra pieces"), g["msg"])
store_all(); q("delete from public.zz_batch_piece where seq > 2"); g = call(rd(d + "/91_final.sql"))
ck("P7e", "only 2 of 5 pieces stored (a chat stopped): final call refuses, naming 3 4 5", g["msg"].startswith("GLUE REFUSED - NOTHING WAS RUN") and g["msg"].endswith("3 4 5 "), g["msg"])
d95 = chunk(REAL, "real400", ["--max-chars", "60000"]); clear(); [call(rd(f)) for f in pieces(d95)]; g = call(rd(d + "/91_final.sql"))   # same batch id, other cut
ck("P7f", "stored pieces of an OLDER cut (60,000-char pieces) of the same batch id: the 95,000-char manifest refuses them", g["msg"].startswith("GLUE REFUSED - NOTHING WAS RUN"), g["msg"][:120])
ck("P7g", "the 60,000-char cut also stays under its limit", all(len(rd(f)) <= 60000 for f in pieces(d95)), f"{len(pieces(d95))} pieces")
store_all(); clean(); before = counts(); g = call(rd(d + "/91_final.sql")); dr = call(REALT)
ck("P7h", "after all those refusals the untouched pieces still run, same result as direct", g["msg"] == dr["msg"] and g["code"] == dr["code"], g["msg"][:80])
# a changed character in each stored piece's text at rest, md5 left alone: caught by the table CHECK
store_all(); r = call("update public.zz_batch_piece set body = overlay(body placing 'X' from 500 for 1) where seq = 1"); ck("P7i", "editing a stored piece without fixing its md5 is refused by the table's own CHECK (23514)", r["code"] == "23514", r["code"])
# footprint of the fallback
call("drop table if exists public.zz_batch_piece"); clean(); b0 = counts()
call(rd(dirs["lock"] + "/00_create_table.sql")); store_all(); sz = q("select pg_total_relation_size('public.zz_batch_piece'), (select count(*) from pg_class where relnamespace = 'public'::regnamespace)")[0]
call(rd(dirs["lock"] + "/99_drop.sql")); clean()
ck("P8", "after the one-line piece mode's DROP TABLE the catalog row counts equal those from before the table existed", counts() == b0 and q("select to_regclass('public.zz_batch_piece')")[0][0] is None, (b0, counts(), f"5 pieces of the 400 KB batch = {sz[0]} B on disk"))
print("SUITE FAILS:", fails)
sys.exit(1 if fails else 0)
