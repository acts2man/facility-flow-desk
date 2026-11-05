#!/usr/bin/env python3
"""Print one `create or replace function public.<name>(...)` statement from a
migration file, from its first line through the closing `$tag$;`. Used by
verify-collections-system-efforts-sql.sh to install the PRE-change live text of
a function from the migration that last defined it (the suite then checks the
md5 of pg_get_functiondef against the live value recorded in the fixture)."""
import re, sys
path, name = sys.argv[1], sys.argv[2]
src = open(path, encoding="utf-8").read()
m = None
for mm in re.finditer(r"create\s+or\s+replace\s+function\s+(?:public\.)?" + re.escape(name) + r"\s*\(", src, re.I):
    m = mm  # last definition in the file wins, as it would when applied
if not m:
    sys.exit(f"{name} not found in {path}")
rest = src[m.start():]
tag = re.search(r"as\s+(\$[A-Za-z_]*\$)", rest, re.I).group(1)
first = rest.index(tag)
end = rest.index(tag, first + len(tag)) + len(tag)
semi = rest.index(";", end)
print(rest[:semi + 1])
