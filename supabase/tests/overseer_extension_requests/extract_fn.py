#!/usr/bin/env python3
"""Print one `create or replace function` statement, verbatim, out of a migration file.

usage: extract_fn.py <migration file> <function name, e.g. public.overseer_lock_applies>
The proof reuses the REAL committed definitions of the functions it depends on instead of retyping them, so a change to any of them
is tested, not assumed. Exits 2 if the function is not found."""
import re
import sys

path, name = sys.argv[1], sys.argv[2]
text = open(path, encoding="utf-8").read()
bare = name.split(".")[-1]
start = re.search(r"create\s+or\s+replace\s+function\s+(?:public\.)?" + re.escape(bare) + r"\s*\(", text, re.I)
if not start:
    sys.exit(2)
tag = re.compile(r"\bas\s+(\$[A-Za-z_]*\$)", re.I).search(text, start.end())
if not tag:
    sys.exit(2)
close = text.index(tag.group(1), tag.end())
end = text.index(";", close + len(tag.group(1)))
print(text[start.start():end + 1])
