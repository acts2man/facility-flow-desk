#!/usr/bin/env python3
"""Print the full `create or replace function public.NAME(...) ... $$ ... $$;` statement of one function from one migration file."""
import re, sys
path, name = sys.argv[1], sys.argv[2]
s = open(path).read()
m = re.search(r'create or replace function public\.' + re.escape(name) + r'\(.*?\$\$.*?\$\$;', s, re.S)
if not m:
    sys.exit('function %s not found in %s' % (name, path))
print(m.group(0))
