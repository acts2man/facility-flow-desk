# bank_transaction: Phase 2 design (DRAFT, not built; role list received 2026-11-20)

Phase 1 (separate PR) removes browser deletes/TRUNCATE, strips `anon`, and revokes
EXECUTE from `anon`/`PUBLIC` on six SECURITY DEFINER functions. Phase 2 makes the
functions check WHO the signed-in caller is, so a signed-in caregiver cannot call them.

## The six functions
`unreconcile_deposit(uuid)`, `reconcile_deposit_to_payment(uuid,uuid)`,
`reconcile_deposit_to_payments(uuid,uuid[],uuid[])`, `apply_vendor_rules(uuid[],boolean)`,
`recompute_has_matched_payments(uuid)`, `edit_payment_amount(uuid,numeric,text)`.
None has a caller check today (verified 2026-11-20: no `auth.uid()` / role helper in any body).

## Proposed change
1. New `public.can_write_bank_transactions()` (SECURITY DEFINER, STABLE, `search_path` pinned,
   EXECUTE to `authenticated` + `service_role` only). Returns true when the caller's PRIMARY
   functional role is in the owner-approved list, same style as `can_run_payout()`
   (`_has_functional_role(array[...])`). **Owner's role list (2026-11-20):** WRITE = executive_director, app_manager, office_manager,
   accounting_manager, resident_services_coordinator. READ-ONLY = Team Lead (`compliance_manager`).
   NO ACCESS = home_director, caregiver, placement_agent, it_department.
2. The gate always allows `service_role` and the database owner (cron, edge functions, Plaid sync).
   Inside a SECURITY DEFINER body `current_user` is the owner, so detect the caller with
   `current_setting('request.jwt.claims', true)::jsonb ->> 'role' = 'service_role'`, never `current_user`.
3. Each of the six functions starts with
   `if not public.can_write_bank_transactions() then raise exception 'not allowed' using errcode = '42501'; end if;`
   (they return `{ok:false,...}` JSON today for rule failures; a permission failure should raise, so the
   client shows a real error, not a silent "not found").

## Trap: recompute_has_matched_payments is called by a trigger
`trg_sync_has_matched_payments` (on `accounting_payment`) calls `recompute_has_matched_payments`.
Gating that function would make any payment write by a seat outside the list fail, including portal and
billing flows. Fix: move the body into an internal `_recompute_has_matched_payments(uuid)` with no client
grants, have the trigger call the internal one, and keep the public name as a thin gated wrapper.

## Which seats would lose what
Any seat not on the list could no longer: match or unmatch a deposit, change a payment amount, or run vendor
rules. Today Payment History and Deposit Matching (reached from resident billing and finance screens) call these.
**Fix before enabling:** confirm every seat that records or edits payments is on the list.

## Table for the owner to fill in
| Function | What it does | Roles allowed (owner to choose) |
|---|---|---|
| reconcile_deposit_to_payment(s) | Match a bank deposit to payment(s) | write list |
| unreconcile_deposit | Undo a match | write list |
| apply_vendor_rules | Auto-code transactions by vendor rule (NULL ids = all) | write list |
| edit_payment_amount | Void + re-create a payment at a new amount; recompute invoice | write list |
| recompute_has_matched_payments | Internal flag refresh (trigger-driven) | internal only |

## Tests required (real roles)
A real caregiver login (and a Home Director, placement agent) must get 42501 from each function; each
approved seat must still match a deposit and edit a payment; the `accounting_payment` trigger path must still
work for every seat that can write payments; `service_role` unaffected. Rolled-back dry run on live and an
independent reviewer before merge.

## Two consequences of the owner's role list (decisions still needed)
1. **Function checks alone do not enforce the list.** The six functions are not the only write path: under the
   Phase 1 policies every signed-in user can still INSERT/UPDATE `bank_transaction` directly. To make "Home Director,
   caregiver, placement agent, IT = no access" and "Team Lead = read-only" true, the RLS policies must call the same
   gate: INSERT/UPDATE `using/with check (can_write_bank_transactions())`, SELECT `using (can_read_bank_transactions())`
   (write list + `compliance_manager`). Without this, a Home Director can still read and edit rows from a browser.
2. **Screens that read this table for other roles** (finance alerts, dashboards, Alert Center, Daily Operations, mobile
   home) would go blank or error for seats outside the read list. Needs a per-screen check before any SELECT restriction.

## Who reads bank_transaction today (per screen), for the owner's later read-policy decision
Compiled 2026-11-23 from the repo (client reads) and live catalog (database readers). **No read policy is changed by
Phase 1 or by this document**: every signed-in user can read all rows today and still can after Phase 1.
Route access is from `src/lib/permissions.js` (primary functional role). "Reach" = who can open the route.

| Screen / component | Route | What it reads | Who can reach it today |
|---|---|---|---|
| Bank Activity hub | `/bank-activity` | all rows, status in (pending_coding, coded, reconciled) | exec director, office mgr, app mgr, Team Lead (full nav), accounting mgr, resident services coord |
| Bank Activity health check | `/bank-activity/health-check` | all rows (reconciliation checks) | same |
| Expense Coding | `/expense-coding` (also mobile bottom tab, "Snap Receipt" FAB) | queue + counts (pending_coding) | same |
| Coded Transactions | `/coded-transactions` | coded rows | same |
| Transaction Reconciliation | `/transaction-reconciliation` | rows for one bank account | same |
| Deposit Matching | `/deposit-matching` | credit rows, counts, rows by id | same |
| Bank Import | `/bank-import` | rows by import batch (post-import matching) | exec director, office mgr, app mgr, accounting mgr, resident services coord (Team Lead NOT in the import list) |
| Receipts Review | `/receipts-review` | rows by id | finance seats above |
| Finance Dashboard | `/finance-dashboard` | id+amount of pending_coding and of receipt_url null rows | finance seats above (also exec mobile home) |
| Profitability report | `/profitability` | all rows | accounting mgr, resident services coord, exec/full-nav seats |
| Custom Reports | `/custom-reports` | rows (report builder) | per route ACL, full-nav seats at least |
| Daily Operations | `/daily-operations` | all rows | accounting mgr, resident services coord, exec/full-nav seats |
| PNI unlinked matches report | `/reports/pni-unlinked-matches` | all rows | per route ACL |
| Health Check (data audit) | `/bank-activity/health-check` | all rows | same as Bank Activity |
| Resident billing: Payment History, PNI tab | resident detail billing tab | one row by id (the deposit a payment is matched to) | any seat that can open resident billing |
| **Alert Center** | `/alerts` | ALL rows (to derive finance alerts) | **every seat that opens alerts, not only finance seats** (category hiding applies to Home Director / Team Lead for billing categories only) |
| **Header alert badge** | every page (Layout) | COUNT of pending_coding, and of coded rows with no receipt | **every logged-in seat that shows the badge** |
| Accounting Manager dashboard, mobile Accounting home | dashboards | counts / id+amount of pending and no-receipt rows | accounting mgr (and exec views) |
| **Receipt Submission (public)** | `/submit-receipt/:token` | one row by id: description, vendor_name, card_last_four | **unauthenticated cardholders with a link** |

Database readers (functions): `find_payee_matches`, `get_payee_match_suggestion`, `suggest_payment_matches`,
`get_reserve_targets` (finance-gated), `accounting_exceptions_scan` (leadership-only), trigger `guard_payment_not_income_coded`.
No view reads the table. No edge function reads it (43 scanned).

### Seats outside the owner's read list that read this table today, through no finance screen
- **Header alert badge and Alert Center**: run for every seat, so a Home Director, caregiver, placement agent or IT login
  makes COUNT/SELECT calls on `bank_transaction`. A SELECT restriction would make these error or return 0 for those seats.
- **Public receipt page**: see the Phase 1 note below.

### Phase 1 interaction to test before merge (not yet tested)
`/submit-receipt/:token` is public and reads one `bank_transaction` row as `anon`. Today `anon` has no RLS policy, so that
read already returns zero rows (the page falls back to showing no bank description). Phase 1 removes `anon`'s table
privileges, which turns "zero rows" into a permission error (42501) on that query (`retry: false`). The page must be
checked in a browser as an unauthenticated visitor to confirm it still renders. If it breaks, the fix is on the page
(treat a failed lookup as "no description") or a narrow SECURITY DEFINER lookup by token, not re-granting `anon`.
