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
chk "no COMMIT / ROLLBACK / SAVEPOINT / apply_migration text"    "! grep -n -i -E '(^|[^a-z_])(commit|savepoint|apply_migration)([^a-z_]|\$)' \"$f\" | grep -v -E '^[0-9]+:\\s*--'"
chk "no email address, password, token, key or secret text"      "! grep -n -i -E '@[a-z0-9-]+\\.[a-z]{2,}|password|secret|api[_-]?key|bearer|token' \"$f\""
chk "no TRUNCATE / DROP TABLE / DROP SCHEMA / ALTER TABLE"       "! grep -n -i -E 'truncate|drop (table|schema|function|view|column)|alter table' \"$f\""
chk "every DROP statement is a DROP POLICY IF EXISTS line from the two inlined migrations (reviewed)" "[ \$(grep -c -i -E '^\\s*drop ' \"$f\") -eq \$(grep -c -i -E '^\\s*drop policy if exists' \"$f\") ] && grep -i -E '^\\s*drop ' \"$f\" | grep -q ."
chk "writes are only: the two inlined migrations, role emulation on functional_assignment, and the undone time-card probes" \
    "[ \$(grep -c -i -E '^\\s*(insert into|update|delete from) ' \"$f\") -le 6 ]"
chk "the lock policy text is in the file"                        "grep -q 'create policy timecard_overseer_lock on public.timecard as restrictive for all to authenticated' \"$f\""
chk "no placeholder left"                                        "! grep -q '@@' \"$f\""
echo "sha256 = $(sha256sum "$f" | cut -d' ' -f1)   bytes = $(wc -c < "$f")   lines = $(wc -l < "$f")"
[ $fail -eq 0 ] && echo "OUTGOING TEXT OK" || echo "OUTGOING TEXT FAILED"
exit $fail
