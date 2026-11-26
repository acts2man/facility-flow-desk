# Proposals only: role checks INSIDE the group A functions (NOT built, NOT in this pull request)

Status: for a second, independent reviewer. Owner decision 2026-11-26: write up only; do not build this week.
Any future check MUST let `postgres` and `service_role` through (they have no `auth.uid()`; cron and other owner-rights
functions call several of these), for example by returning early when `current_user in ('postgres','service_role')` or
`auth.role() = 'service_role'` before the seat test.

After this change a signed-in login of ANY role can still run these 14 functions, exactly as today.
Seats below come from `src/lib/permissions.js` and the existing database predicates; the screen-level gates of each
caller were not all verified.

| function | what any signed-in login can do today | money / delete / invoice | proposed check |
|---|---|---|---|
| edit_payment_amount | change a payment amount and the invoice balance | money, invoice | `has_finance_access()` OR `can_run_payout()` (app_manager, executive_director, office_manager) |
| reconcile_deposit_to_payment | link a bank deposit to a payment | money | same |
| apply_vendor_rules | re-code bank transactions | money (books) | `has_finance_access()` (matches its siblings split_transaction_by_census, run_payee_auto_match) |
| claim_invoice_number (2 versions) | create a draft invoice / use invoice numbers | invoice | `can_write_billing_data()` plus the service/postgres pass-through (invoice generators call it) |
| ensure_mc_lt_billing_on_wrap | end/create billing profiles, bill catch-up invoices | money, invoice | none unless the owner overturns the recorded Bed Lease decision in CLAUDE.md (no write gate by design) |
| bulk_delete_threads_permanent | permanently delete threads by id | deletes (already errors today: text = uuid) | per-thread access check (SQL twin of threadAccess.js) and/or supervisors only (executive_director, app_manager, platform admin) |
| bulk_set_thread_deleted, bulk_set_thread_junk | hide / flag any thread by id | changes data | per-thread access check |
| complete_income_step, start_income_pathway | change a resident income pathway | changes data | `can_write_billing_data()` |
| sync_resident_billing_flags | recompute a resident's billing flags | changes data | `can_write_billing_data()` plus service/postgres pass-through (a hold trigger calls it) |
| save_insurance_mailing_address | change a policy address, clear alerts | changes data | same seats as canVerifyInsuranceAddress: resident_services_coordinator, accounting_manager, home_admin, platform admin |
| fire_pcp_alert | create PCP alerts | changes data | the canEditPCP seats in permissions.js |

Money logic needs a second independent reviewer before any of this merges.
