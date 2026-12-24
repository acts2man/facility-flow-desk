#!/usr/bin/env python3
"""Build the rolled-back proof batch from the COMMITTED migration text (so what is proven is the file as committed).
   python3 -I supabase/tests/admin_cert_docs_checklist/assemble.py [--from "=== (e)"] [--to "=== (f)"] [--compact] > /path/to/batch.sql
   The migration is applied in its numbered sections; the sections joined back together are byte-for-byte the committed file.
   The batch hashes (sha256) the exact text it then executes and prints it beside the sha256 of the committed file.
   The expected checklist (what the database seed must equal) is read from PACKET_LISTS in src/lib/adminCertificates.js,
   NOT typed here. The batch is BEGIN; DO block; ROLLBACK, and the DO block always ends in RAISE EXCEPTION. It is not a migration.
   ADMIN_CERT_DOCS_MIG points the batch at another copy of the migration (used ONLY by mutate_local.sh, on a throwaway cluster)."""
import argparse, glob, hashlib, os, pathlib, re, sys
ap = argparse.ArgumentParser()
ap.add_argument("--from", dest="frm", default="")
ap.add_argument("--to", dest="to", default="")
ap.add_argument("--compact", action="store_true", help="drop full-line comments from the TEMPLATE (never from the migration text)")
ap.add_argument("--minify", action="store_true", help="also drop blank lines and leading spaces of the TEMPLATE (never of the migration text) to shorten a pasted batch")
args = ap.parse_args()
root = pathlib.Path(__file__).resolve().parents[3]
files = [os.environ["ADMIN_CERT_DOCS_MIG"]] if os.environ.get("ADMIN_CERT_DOCS_MIG") else glob.glob(str(root / "supabase/migrations/*_admin_cert_docs_and_checklist.sql"))
assert len(files) == 1, files
raw = pathlib.Path(files[0]).read_bytes()
mig = raw.decode("utf-8")
assert mig.encode("utf-8") == raw
tpl = (pathlib.Path(__file__).parent / "01_live_rolled_back_proof.sql.in").read_text()
marker = "-- @@MIGRATION@@"
assert tpl.count(marker) == 1
if args.compact:
    tpl = "\n".join(l for l in tpl.split("\n") if l.strip() == marker or not l.lstrip().startswith("--")) + "\n"
if args.minify:
    tpl = "\n".join(l.strip() if l.strip() != marker else l for l in tpl.split("\n") if l.strip()) + "\n"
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
# the expected list, from the app's own constant
js = (root / "src/lib/adminCertificates.js").read_text()
body = re.search(r"export const PACKET_LISTS = \{(.*?)\n\};", js, re.S).group(1)
kinds = {"new": "new_certificate", "renewal": "renewal"}
exp = []
for lst in ("new", "renewal"):
    sect = re.search(r"\b%s: \{(.*?)\n    \],\n  \}" % lst, body, re.S).group(1)
    for i, m in enumerate(re.finditer(r'\{ key: "([^"]+)", label: "([^"]+)" \}', sect)):
        exp.append("%s|%s|%s|%d" % (kinds[lst], m.group(1), m.group(2), (i + 1) * 10))
assert len(exp) == 12, exp
expected = "array[" + ", ".join("'" + e.replace("'", "''") + "'" for e in exp) + "]::text[]"
out = tpl.replace(marker, block).replace("@@EXPECTED@@", expected).replace("@@FROM@@", args.frm).replace("@@TO@@", args.to).replace("@@SHA256@@", sha)
assert "@@" not in out.replace("@@" + "MIGRATION" + "@@", "")
sys.stdout.write(out)
