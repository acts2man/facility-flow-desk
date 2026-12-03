#!/usr/bin/env python3
"""make_synth.py OUTDIR GUARD_BUILD.py [target_bytes]  -> OUTDIR/synth.sql: a guarded batch that RUNS to its planned final error on an empty database.
s01 creates a marker table + 1 function; s02..sNN create functions (non-ASCII text in some, so byte length != character length); the last file reports and raises.
Built with the repo's own guard_build.py, so the commit guard, whole-file check and per-file check are the real ones."""
import sys, os, subprocess, random
out, gb = sys.argv[1], sys.argv[2]; target = int(sys.argv[3]) if len(sys.argv) > 3 else 400000
os.makedirs(out + "/files", exist_ok=True); rnd = random.Random(7)
files = []
def w(name, text):
    p = f"{out}/files/{name}.sql"; open(p, "w", encoding="utf-8", newline="").write(text); files.append(f"{name}={p}")
SLEEP = os.environ.get("SYNTH_SLEEP")
w("s01_marker", "create table public.zz_marker (id int);\ninsert into public.zz_marker values (1);\ncreate function public.zz_f_marker() returns int language sql as $$ select 1 $$;\n")
if SLEEP: w("s02_sleep", "select pg_sleep(%s);\n" % SLEEP)
size = 0; i = 3 if SLEEP else 2
while size < target - 3000:
    pad = "\n".join("  -- " + " ".join("%08x" % rnd.getrandbits(32) for _ in range(9)) + (" é—✓" if (i + j) % 17 == 0 else "") for j in range(16))
    t = f"-- file {i}\ncreate function public.zz_f{i:04d}() returns text language plpgsql as $f$\nbegin\n{pad}\n  return 'zz_f{i:04d} ok';\nend $f$;\n"
    w(f"s{i:02d}_fn", t); size += len(t.encode()); i += 1
w("s99_report", "do $r$ begin raise exception E'SYNTH REPORT: % functions, % marker rows, role %', (select count(*) from pg_proc where proname like 'zz\\_f%'), (select count(*) from public.zz_marker), current_user; end $r$;\n")
print(subprocess.run([sys.executable, gb, f"{out}/synth.sql"] + files + os.environ.get("GUARD_FLAGS", "").split(), capture_output=True, text=True, check=True).stdout.splitlines()[-1])
