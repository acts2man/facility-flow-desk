#!/usr/bin/env bash
# Local PostgreSQL 16 practice run of migration 20261227220500_payouts_1099_payq4_q7.sql.
#
# Usage: bash run_proof.sh <proof_setup.sql> [psql connection args...]
#   proof_setup.sql = the fixture: the live columns, CHECKs, trigger functions
#   and trigger definitions of the touched tables plus the live rows the
#   migration reads (read from live with plain SELECTs). It holds names, so
#   it is kept OUT of the repository (project files only).
#
# What it does, each on a fresh copy of the fixture:
#   1. counts and totals per step before the migration;
#   2. run 1: expects exactly 7 NOTICEs (one per step) and no WARNING;
#   3. counts and totals after run 1;
#   4. run 2: every step's guard must skip, and the counts must not move;
#   5. one broken precondition per step: that step must skip with a WARNING
#      and change nothing, while the other six still apply.
set -u
SETUP="${1:?give the path of proof_setup.sql}"; shift || true
HERE="$(cd "$(dirname "$0")" && pwd)"
MIG="$HERE/../../migrations/20261227220500_payouts_1099_payq4_q7.sql"
PSQL=(psql -X -q -v ON_ERROR_STOP=1 "$@")
fail=0
say() { printf '%s\n' "$*"; }
check() { if [ "$2" = "$3" ]; then say "PASS  $1"; else say "FAIL  $1 (expected [$3], got [$2])"; fail=1; fi; }

STATS="
select 's1 Q4 lines coded 900 (count, total, bank lines coded)',
  (select count(*)||' / '||coalesce(sum(a.amount),0) from public.transaction_allocation a
    where a.notes like '%payouts 1099 batch Q4' and a.expense_category_id='bc404ba0-2dc5-4941-a231-2679440c3d9f' and a.facility_id is null)
  ||' / '||(select count(*) from public.bank_transaction b where b.status='coded'
    and exists (select 1 from public.transaction_allocation a where a.bank_transaction_id=b.id and a.notes like '%payouts 1099 batch Q4'))
union all select 's2 Q5 Zelle payments vendor J (count, total)',
  (select count(*)||' / '||coalesce(sum(net_amount),0) from public.contractor_payment where notes like '%(payouts 1099 batch Q5) - bank line %' and vendor_id='a9f1e78f-77e0-46c5-b17b-957a7cdfd38e' and taxable_1099)
union all select 's2 Q5 Zelle payments vendor N (count, total)',
  (select count(*)||' / '||coalesce(sum(net_amount),0) from public.contractor_payment where notes like '%(payouts 1099 batch Q5) - bank line %' and vendor_id='6b0f2a5e-5c1e-4d7a-9a11-2a6f0c1e7005' and taxable_1099)
union all select 's2 Q5 bank lines with the payee set / lines still on 320',
  (select count(*) from public.bank_transaction b where exists (select 1 from public.contractor_payment c where c.notes like '%(payouts 1099 batch Q5) - bank line '||b.id::text||'%') and b.payee_vendor_id in ('a9f1e78f-77e0-46c5-b17b-957a7cdfd38e','6b0f2a5e-5c1e-4d7a-9a11-2a6f0c1e7005'))
  ||' / '||(select count(*) from public.transaction_allocation a where a.expense_category_id='5913f091-1612-4dd0-ba88-05e26c54a7da'
    and exists (select 1 from public.contractor_payment c where c.notes like '%(payouts 1099 batch Q5) - bank line '||a.bank_transaction_id::text||'%'))
union all select 's3 staff line \$250 (status, category, amount, payee)',
  (select b.status||' / '||coalesce((select string_agg(e.code||' '||a.amount,',') from public.transaction_allocation a join public.expense_category e on e.id=a.expense_category_id where a.bank_transaction_id=b.id),'-')||' / '||coalesce(b.payee_vendor_id::text,'-')
    from public.bank_transaction b where b.id='f962c202-6ad8-4429-9ed0-8e3b4f49fd32')
union all select 's4 Q7 payments stamped (count, total, moves, with bank account)',
  (select count(*)||' / '||coalesce(sum(net_amount),0)||' / '||count(*) filter (where notes like '%company moved from%')||' / '||count(*) filter (where bank_account_id is not null)
    from public.contractor_payment where notes like '%(payouts 1099 batch Q7)')
union all select 's5 check 1361 (amount, status, matched, alloc total)',
  (select amount||' / '||status||' / '||coalesce(matched_bank_transaction_id::text,'-')||' / '||coalesce((select sum((x->>'amount')::numeric) from jsonb_array_elements(allocations) x)::text,'-')
    from public.check_register where id='82ea3772-f147-416f-b462-fb8073a26488')
union all select 's6 payment soft-deleted / invoice paid, balance, status',
  (select coalesce(p.is_soft_deleted,false)::text from public.accounting_payment p where p.id='e0c93c97-8ee4-4da9-a527-f81d7ae03a2a')
  ||' / '||(select amount_paid||', '||balance||', '||status from public.accounting_invoice where id='03eb2bb5-789e-43dc-a3b4-3c1acffd1e2b')
union all select 's6 returned_payment_event / bank_returned_item / audit rows',
  (select count(*) from public.returned_payment_event where payment_id='e0c93c97-8ee4-4da9-a527-f81d7ae03a2a')
  ||' / '||(select count(*) from public.bank_returned_item where return_txn_id='e5e79529-dfd6-425d-a87b-a4bac56b5f4a')
  ||' / '||(select count(*) from public.billing_audit_log where entity_id='e0c93c97-8ee4-4da9-a527-f81d7ae03a2a' and action='payment_returned')
union all select 's6 return line (status, category, amount, home = invoice home)',
  (select b.status||' / '||coalesce((select string_agg(e.code||' '||a.amount||' '||(a.facility_id=(select facility_id from public.accounting_invoice where id='03eb2bb5-789e-43dc-a3b4-3c1acffd1e2b'))::text,',') from public.transaction_allocation a join public.expense_category e on e.id=a.expense_category_id where a.bank_transaction_id=b.id),'-')
    from public.bank_transaction b where b.id='e5e79529-dfd6-425d-a87b-a4bac56b5f4a')
union all select 's7 reimbursement lines coded 950 (count, total)',
  (select count(*)||' / '||coalesce(sum(a.amount),0) from public.transaction_allocation a join public.bank_transaction b on b.id=a.bank_transaction_id
    where a.bank_transaction_id in ('7044b6c7-f0a6-4b6f-af50-25ab9c94838d','a1a97e6b-272d-437f-8c39-579efcd2b1c6')
      and a.expense_category_id='0ad05551-2657-4bd9-9d77-a93123ed813a' and b.status='coded' and b.payee_vendor_id='0ed87bc1-1165-46cb-9dc0-580c1b4f42f6')
union all select 'z whole tables (bank lines coded, allocations, payments, contractor payments)',
  (select count(*) from public.bank_transaction where status='coded')||' / '||(select count(*) from public.transaction_allocation)
  ||' / '||(select count(*) from public.accounting_payment where not coalesce(is_soft_deleted,false))||' / '||(select count(*) from public.contractor_payment)
order by 1;"

fresh() { "${PSQL[@]}" -d postgres -c "set client_min_messages=warning" -c "drop database if exists $1" -c "create database $1 template payq_base" >/dev/null; }
stats() { "${PSQL[@]}" -d "$1" -tA -F ' | ' -c "$STATS"; }
run_mig() { "${PSQL[@]}" -d "$1" -f "$MIG" 2>&1 | sed -E 's/^psql:[^ ]+ //'; }

say "== fixture"
"${PSQL[@]}" -d postgres -c "set client_min_messages=warning" -c "drop database if exists payq_base" -c "create database payq_base" >/dev/null
"${PSQL[@]}" -d payq_base -f "$SETUP" >/dev/null || { say "FAIL  fixture did not load"; exit 1; }
"${PSQL[@]}" -d payq_base -tA -c "select 'rows: bank lines '||(select count(*) from bank_transaction)||', allocations '||(select count(*) from transaction_allocation)||', contractor payments '||(select count(*) from contractor_payment)||', triggers '||(select count(*) from pg_trigger where not tgisinternal)"
"${PSQL[@]}" -d payq_base -tA -c "select 'server: '||version()"

fresh payq_r1
say; say "== before"; stats payq_r1 | tee /tmp/payq_before.txt
say; say "== run 1"; OUT1="$(run_mig payq_r1)"; say "$OUT1"
check "run 1: seven step NOTICEs" "$(grep -c 'NOTICE:  payq batch step' <<<"$OUT1")" 7
check "run 1: no WARNING" "$(grep -c 'WARNING' <<<"$OUT1")" 0
for e in 'step 1: 26 coded, 0 skipped' 'step 2: 56 payments recorded, 0 skipped' 'step 3: coded' 'step 4: 129 stamped (19 company moves), 0 skipped' 'step 5: check 1361 corrected' 'step 6: returned check recorded' 'step 7: 2 of 2 reimbursement lines coded'; do
  check "run 1: $e" "$(grep -cF "payq batch $e" <<<"$OUT1")" 1
done
say; say "== after run 1"; AFTER="$(stats payq_r1)"; say "$AFTER"
exp() { grep -F "$1" <<<"$AFTER" | sed 's/.* | //'; }
check "s1 26 lines \$121,214.32 coded 900"            "$(exp 's1 Q4')" "26 / 121214.32 / 26"
check "s2 vendor J 37 lines \$26,521.50"             "$(exp 'vendor J')" "37 / 26521.50"
check "s2 vendor N 19 lines \$10,210"                "$(exp 'vendor N')" "19 / 10210.00"
check "s2 56 lines carry the payee, none left on 320" "$(exp 'payee set')" "56 / 0"
check "s3 \$250 line coded 320, payee set"           "$(exp 's3 staff')" "coded / 320 250 / 0ed87bc1-1165-46cb-9dc0-580c1b4f42f6"
check "s4 129 rows \$117,802.75, 19 moves, all with a bank account" "$(exp 's4 Q7')" "129 / 117802.75 / 19 / 129"
check "s5 check 1361 \$90,000 cleared + matched"     "$(exp 's5 check')" "90000 / cleared / f3b4e303-a713-4b4c-b74d-cafcab334a88 / 90000.00"
check "s6 payment soft-deleted, invoice 0 / 1444.07 overdue" "$(exp 's6 payment')" "true / 0.00, 1444.07, overdue"
check "s6 one return event, one returned item, one audit row" "$(exp 's6 returned_payment')" "1 / 1 / 1"
check "s6 return line coded 985 at the invoice's home" "$(exp 's6 return line')" "coded / 985 1444.07 true"
check "s7 two lines \$59.82 coded 950"               "$(exp 's7 reimb')" "2 / 59.82"

say; say "== run 2 (must change nothing)"; OUT2="$(run_mig payq_r1)"
say "$(grep -oE 'payq batch step [0-9]: [^(]*' <<<"$OUT2" | sed 's/skipped [0-9a-f-]* $/skipped <row> /' | sort | uniq -c)"
check "run 2: no line applied" "$(grep -cE 'NOTICE:  payq batch step (1: [1-9]|2: [1-9]|3: coded|4: [1-9]|5: check|6: returned|7: [1-9])' <<<"$OUT2")" 0
check "run 2: no step stopped with an error" "$(grep -c 'stopped' <<<"$OUT2")" 0
check "run 2: counts unchanged" "$(stats payq_r1)" "$AFTER"

say; say "== guards: one broken precondition per step (fresh copy each)"
guard() { # step, setup sql, expected warning, stats line that must stay as before, step NOTICEs expected (7 when only a line is skipped, 6 when the whole step skips)
  local db=payq_g$1; fresh "$db"
  "${PSQL[@]}" -d "$db" -c "set session_replication_role = replica; $2" >/dev/null
  local before; before="$(stats "$db" | grep -F "$4")"
  local out; out="$(run_mig "$db")"
  check "guard s$1: warns '$3'" "$(grep -cF "$3" <<<"$out")" 1
  check "guard s$1: its row unchanged" "$(stats "$db" | grep -F "$4")" "$before"
  check "guard s$1: no step stopped" "$(grep -c 'stopped' <<<"$out")" 0
  check "guard s$1: the other steps still applied" "$(grep -cE 'NOTICE:  payq batch step [0-9]' <<<"$out")" "$5"
}
guard 1 "update bank_transaction set status='coded' where id='e827f1b2-620c-4d86-ac82-a08928ee96fe';" \
  "step 1: skipped e827f1b2-620c-4d86-ac82-a08928ee96fe (no longer an uncoded debit" "zzz-none" 7
guard 2 "update vendor set is_1099=false where id='6b0f2a5e-5c1e-4d7a-9a11-2a6f0c1e7005';" \
  "step 2: vendor check failed, nothing changed" "s2 Q5 Zelle payments vendor J" 6
guard 3 "update contractor_payment set status='voided' where id='c5278622-75e6-42d6-aef4-1af2da675609';" \
  "step 3: skipped (payment c5278622 not as planned)" "s3 staff" 6
guard 4 "update contractor_payment set bank_account_id=gen_random_uuid() where id='29cbe94c-955f-4718-ae26-b3bbe536d366';" \
  "step 4: skipped 29cbe94c-955f-4718-ae26-b3bbe536d366 (payment not as planned)" "zzz-none" 7
guard 5 "update check_register set amount=9001 where id='82ea3772-f147-416f-b462-fb8073a26488';" \
  "step 5: skipped (register row not as planned)" "s5 check" 6
guard 6 "update accounting_invoice set balance=1 where id='03eb2bb5-789e-43dc-a3b4-3c1acffd1e2b';" \
  "step 6: skipped (invoice changed since the plan)" "s6 payment" 6
guard 7 "insert into transaction_allocation (bank_transaction_id, amount, notes) values ('7044b6c7-f0a6-4b6f-af50-25ab9c94838d', 41.73, 'fixture');" \
  "step 7: line 7044b6c7-f0a6-4b6f-af50-25ab9c94838d skipped (line changed since the plan)" "zzz-none" 7
say "  (s1, s4, s7 skip one line; the counts for those are checked below)"
check "guard s1: 25 of 26 coded" "$("${PSQL[@]}" -d payq_g1 -tA -c "select count(*) from transaction_allocation where notes like '%payouts 1099 batch Q4'")" 25
check "guard s4: 128 of 129 stamped" "$("${PSQL[@]}" -d payq_g4 -tA -c "select count(*) from contractor_payment where notes like '%(payouts 1099 batch Q7)'")" 128
check "guard s7: 1 of 2 coded 950" "$("${PSQL[@]}" -d payq_g7 -tA -c "select count(*) from transaction_allocation where expense_category_id='0ad05551-2657-4bd9-9d77-a93123ed813a' and notes like '%payouts 1099 batch Q5'")" 1

say; if [ $fail = 0 ]; then say "RESULT: ALL PASS"; else say "RESULT: FAILURES ABOVE"; fi
exit $fail
