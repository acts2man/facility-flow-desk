#!/usr/bin/env python3
"""Build the live rolled-back proof batch from the COMMITTED migration text (so what is proven is the file as committed).
   python3 -I supabase/tests/admin_certificates/assemble.py [--from "=== (a3)"] [--to "=== (b) per seat"] [--strip-comments] > /path/to/batch.sql
   --from/--to print only a compact slice of the report; --strip-comments drops full-line SQL comments from the migration text
   (the statements are unchanged) to shorten a pasted batch.
   The migration is applied in its numbered sections (so a lock timeout names the section); the sections joined back together are
   byte-for-byte the committed file. The batch always ends in RAISE EXCEPTION, so it rolls back whatever client runs it.
   It is not a migration."""
import argparse, glob, pathlib, re, sys
ap = argparse.ArgumentParser()
ap.add_argument("--from", dest="frm", default="")
ap.add_argument("--to", dest="to", default="")
ap.add_argument("--strip-comments", action="store_true")
args = ap.parse_args()
root = pathlib.Path(__file__).resolve().parents[3]
mig = pathlib.Path(glob.glob(str(root / "supabase/migrations/*_admin_certificates_tables.sql"))[0]).read_text()
tpl = (pathlib.Path(__file__).parent / "01_live_rolled_back_proof.sql.in").read_text()
marker = "-- @@MIGRATION@@"
assert tpl.count(marker) == 1
assert "$m" not in mig and "$dry$" not in mig
cuts = [m.start() for m in re.finditer(r"^-- ── (\d)\. ", mig, re.M)]
assert len(cuts) == 5, cuts
parts = [mig[: cuts[1]]] + [mig[a:b] for a, b in zip(cuts[1:], cuts[2:] + [len(mig)])]
assert "".join(parts) == mig
block = "".join("  v_stage := '%d'; execute $m%d$\n%s\n$m%d$;\n" % (i + 1, i + 1, part, i + 1) for i, part in enumerate(parts))
if args.strip_comments:
    block = "\n".join(l for l in block.split("\n") if not l.lstrip().startswith("--"))
out = tpl.replace(marker, block).replace("@@FROM@@", args.frm).replace("@@TO@@", args.to)
sys.stdout.write(out)
