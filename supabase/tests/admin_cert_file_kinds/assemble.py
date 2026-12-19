#!/usr/bin/env python3
"""Build the rolled-back proof batch from the COMMITTED migration text (so what is proven is the file as committed).
   python3 -I supabase/tests/admin_cert_file_kinds/assemble.py [--from "=== (c)"] [--to "=== (d)"] > /path/to/batch.sql
   --from/--to print only a slice of the report (the batch does the same work and still rolls back).
   --compact drops full-line comments from the template to shorten a pasted batch; the migration text is never shortened.
   The migration is applied in its numbered sections (so a lock timeout names the section); the sections joined back
   together are byte-for-byte the committed file. The batch hashes (sha256) the exact text it then executes and prints
   it beside the sha256 of the committed file, so a pasted copy that differs by even one byte shows identical=false.
   The batch is BEGIN; DO block; ROLLBACK, and the DO block always ends in RAISE EXCEPTION. It is not a migration."""
import argparse, glob, hashlib, pathlib, re, sys
ap = argparse.ArgumentParser()
ap.add_argument("--from", dest="frm", default="")
ap.add_argument("--to", dest="to", default="")
ap.add_argument("--compact", action="store_true", help="drop full-line comments from the TEMPLATE (never from the migration text)")
args = ap.parse_args()
root = pathlib.Path(__file__).resolve().parents[3]
import os
# ADMIN_CERT_KINDS_MIG points the batch at another copy of the migration. Used ONLY by mutate_local.sh, on a throwaway cluster,
# to show the checks fail on a deliberately broken migration. The live proof never sets it.
files = [os.environ["ADMIN_CERT_KINDS_MIG"]] if os.environ.get("ADMIN_CERT_KINDS_MIG") else glob.glob(str(root / "supabase/migrations/*_admin_cert_file_kinds_and_remove.sql"))
assert len(files) == 1, files
raw = pathlib.Path(files[0]).read_bytes()
mig = raw.decode("utf-8")
assert mig.encode("utf-8") == raw
tpl = (pathlib.Path(__file__).parent / "01_live_rolled_back_proof.sql.in").read_text()
marker = "-- @@MIGRATION@@"
assert tpl.count(marker) == 1
if args.compact:
    tpl = "\n".join(l for l in tpl.split("\n") if l.strip() == marker or not l.lstrip().startswith("--")) + "\n"
assert "$m" not in mig and "$dry$" not in mig and "\r" not in mig
cuts = [m.start() for m in re.finditer(r"^-- ── (\d)\. ", mig, re.M)]
assert len(cuts) == 6, cuts
parts = [mig[: cuts[1]]] + [mig[a:b] for a, b in zip(cuts[1:], cuts[2:] + [len(mig)])]
assert "".join(parts) == mig
sha = hashlib.sha256(raw).hexdigest()
n = len(parts)
block = "".join("  v_s%d := $m%d$%s$m%d$;\n" % (i + 1, i + 1, part, i + 1) for i, part in enumerate(parts))
block += "  v_mig_sha := encode(sha256(convert_to(%s, 'UTF8')), 'hex');\n" % " || ".join("v_s%d" % (i + 1) for i in range(n))
block += "".join("  v_stage := '%d'; execute v_s%d;\n" % (i + 1, i + 1) for i in range(n))
out = tpl.replace(marker, block).replace("@@FROM@@", args.frm).replace("@@TO@@", args.to).replace("@@SHA256@@", sha)
assert "@@" not in out.replace("@@" + "MIGRATION" + "@@", "")
sys.stdout.write(out)
