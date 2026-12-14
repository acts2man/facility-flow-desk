# Proof for 20261214194500_ai_dev_close_the_loop.sql

Throwaway PostgreSQL 16 cluster, stub tables shaped like live (only the columns the migration reads or writes).

    psql -f 00_stub.sql; psql -f 01_seed_before_migration.sql
    psql -f ../../migrations/20261214194500_ai_dev_close_the_loop.sql
    psql -f 02_check_after_migration.sql; psql -f 03_behaviour.sql   # ends with ALL PASS

Covers: names to initials (comma, case, possessive, apostrophe names; a longer word is left alone); a name-only block is
lifted and a mixed block is kept; an already-merged PR closes its ticket at migration time; the sweep asks an active
reporter once, notes an inactive one once, waits 10 minutes on a fresh assessment, and asks a second round after a
reassessment; a merge closes the ticket and posts the outcome once even if the flag is set twice; `anon` cannot run the sweep.

Live, read-only (2026-12-14): with this rule, resident-name hits in the three blocked tickets go 5 -> 0, 1 -> 0, 1 -> 0
(counted with the dispatcher's own matching rule); the sweep's selection returns TKT-01080, 01082, 01083, 01086.
