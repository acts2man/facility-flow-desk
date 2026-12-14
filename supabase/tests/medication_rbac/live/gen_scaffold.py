#!/usr/bin/env python3
"""Builds live/20_scaffold.sql = scaffold_head.sql + the SHARED functions copied from the local proof files + scaffold_tail.sql.
   python3 supabase/tests/medication_rbac/live/gen_scaffold.py
The shared functions are written once (in 20_battery.sql, 30_audit_and_report.sql, 40_extra_checks.sql); the live batch copies them, so the local proof and the
live dry run run the SAME case list, expectations and audit check. rehearse_local.sh compares the copies again and fails on any drift."""
import re, pathlib
here = pathlib.Path(__file__).resolve().parent; T = here.parent
def grab(path, name):
    s = path.read_text(); m = re.search(r'create or replace function rbac_t\.' + name + r'\(', s)
    assert m, (path, name)
    i = m.start(); o = s.index('$$', i); c = s.index('$$', o + 2); return s[i:s.index(';', c) + 1]
names = [(T / '20_battery.sql', n) for n in ['m', 'try', 'cases', 'abbr', 'expected_tokens', 'token_string', 'check_expected']] + \
        [(T / '40_extra_checks.sql', n) for n in ['try_msg', 'as_seat']] + [(T / '30_audit_and_report.sql', 'audit_check')]
shared = "\n\n".join(grab(p, n) for p, n in names).replace("create or replace function rbac_t.", "create function rbac_t.")
out = (here / 'scaffold_head.sql').read_text() + shared + "\n\n" + (here / 'scaffold_tail.sql').read_text()
(here / '20_scaffold.sql').write_text(out)
print("wrote", here / '20_scaffold.sql', len(out), "bytes")
