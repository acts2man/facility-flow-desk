#!/usr/bin/env bash
# Checks the exact text that is about to be sent to the live database. Prints PASS / FAIL lines and the sha256. Exit 1 on any FAIL.
#   check_outgoing.sh PROOF.sql
set -uo pipefail
f="${1:?usage: check_outgoing.sh PROOF.sql}"
fail=0
chk() { if eval "$2"; then echo "PASS  $1"; else echo "FAIL  $1"; fail=1; fi; }
chk "ends with the closing of the one DO block"                 "tail -c 40 \"$f\" | grep -q '^\\\$proof\\\$;'"
chk "always ends in RAISE EXCEPTION PROOF_REPORT"                "grep -q \"raise exception E'PROOF_REPORT\" \"$f\""
chk "exactly one DO block"                                       "[ \$(grep -c -E '^do \\\$proof\\\$' \"$f\") -eq 1 ]"
chk "no COMMIT / SAVEPOINT / apply_migration text (the temp tables' 'on commit drop' is the only 'commit')" \
    "! grep -v -i 'on commit drop' \"$f\" | grep -n -i -E '(^|[^a-z_])(commit|savepoint|apply_migration)([^a-z_]|\$)' | grep -v -E '^[0-9]+:\\s*--'"
chk "no email address, password, token, key or secret text"      "! grep -n -i -E '@[a-z0-9-]+\\.[a-z]{2,}|password|secret|api[_-]?key|bearer|token' \"$f\""
chk "no TRUNCATE / DROP SCHEMA / DROP FUNCTION / DROP POLICY / ALTER TABLE" "! grep -n -i -E 'truncate|drop (schema|function|policy|view|column)|alter table' \"$f\""
chk "the only DROP statements are the two temp-table drops inside the function bodies" \
    "[ \$(grep -c -i -E '^\\s*drop ' \"$f\") -eq 2 ] && [ \$(grep -c -i -E '^\\s*drop table if exists _(link_mismatch|missing_links);' \"$f\") -eq 2 ]"
chk "the only functions created are the three, by CREATE OR REPLACE" \
    "[ \$(grep -o -i -E 'create (or replace )?function [a-z_.]+' \"$f\" | wc -l) -eq 3 ] && [ \$(grep -o -E 'create or replace function public\\.(check_mismatched_timesheet_links|check_missing_timesheet_links|check_pay_period_coverage)\\(' \"$f\" | sort -u | wc -l) -eq 3 ]"
chk "every INSERT / UPDATE / DELETE targets only system_alert, timesheet_link_dispatch (the functions' own writes), functional_assignment (role emulation) or the temp table" \
    "! grep -i -E '^\\s*(insert into|update|delete from) ' \"$f\" | grep -v -i -E '(insert into|update|delete from) (public\\.)?(system_alert|timesheet_link_dispatch|functional_assignment)( |\$)'"
chk "the guard blocks are in the file (3 begin, 3 end), twice each (template + inlined migration)" \
    "[ \$(grep -c 'guard begin' \"$f\") -eq 6 ] && [ \$(grep -c 'guard end' \"$f\") -eq 6 ]"
chk "no placeholder left"                                        "! grep -q '@@' \"$f\""
echo "sha256 = $(sha256sum "$f" | cut -d' ' -f1)   bytes = $(wc -c < "$f")   lines = $(wc -l < "$f")"
[ $fail -eq 0 ] && echo "OUTGOING TEXT OK" || echo "OUTGOING TEXT FAILED"
exit $fail
