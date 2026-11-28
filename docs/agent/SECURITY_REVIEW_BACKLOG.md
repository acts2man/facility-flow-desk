# Security review backlog — recorded, not fixed

**This document changes nothing.** It is the written-down residue of building the AI Developer's knowledge system: facts
about the live database that nobody set out to find, that are too important to leave in a tool's output, and that are
deliberately **out of scope** for the pull request that created this file. Nothing here is a plan. Each item needs an owner
decision before any change, and several are almost certainly intentional.

Measured on **2026-11-17** from a read-only introspection of the live project (the same read that produced
`docs/agent/context/db-baseline.json`; schema shapes only, no rows, no function bodies). To re-measure, see
[`KNOWLEDGE_SYSTEM.md`](KNOWLEDGE_SYSTEM.md#refreshing-the-live-baseline) — the queries are read-only.

Reproduce the counts below from the committed baseline, without touching live:

```bash
node -e 'const b=require("./docs/agent/context/db-baseline.json");const p=b.policies.filter(x=>x.command==="all"&&x.using==="OPEN");console.log(p.length,"OPEN all-command policies on",new Set(p.map(x=>x.table)).size,"tables of",b.tables.length)'
```

---

## 1. 112 of 245 tables are readable and writable by any signed-in user

112 tables carry a permissive `FOR ALL` policy whose `USING` predicate is literally `true` — in this repository usually
named `authenticated_all`. Every role in every captured policy is `authenticated`, so this is not a service-role artefact:
it means **any account that can sign in can select, insert, update and delete those rows directly through the API**,
whatever the application's own screens allow.

Among them, 20 money-adjacent tables:

> `accounting_customer`, `accounting_invoice`, `accounting_payment`, `bank_account`, `bank_payment_match`,
> `bank_statement_balance`, `bank_transaction`, `billing_audit_log`, `billing_contact`, `billing_entity`, `billing_flag`,
> `billing_flag_group`, `billing_profile`, `facility_lease_payment`, `invoice_line_item`, `invoice_sequence`,
> `payment_allocation`, `resident_billing_flag`, `timecard`, `vendor_rule`

and 27 holding person-level data, health information among it:

> `care_home_file`, `care_note`, `communication_attachment`, `communication_contact`, `communication_draft`,
> `communication_folder`, `communication_message`, `communication_thread`, `communication_thread_folder`,
> `communication_thread_read_state`, `functional_assignment`, `lead`, `note_follow_up`, `resident`, `resident_alert`,
> `resident_billing_flag`, `resident_document`, `resident_health_flag`, `resident_hold_event`, `resident_income_pathway`,
> `resident_income_step`, `resident_note`, `resident_stay`, `staff`, `staff_role_assignment`, `user_facility_access`,
> `user_profile`

**Already known, in writing, for some of these.** CLAUDE.md records it for `communication_thread` /
`communication_message` ("access is an application concern"), for `room` (§ Room type changes), for `care_home_file`
(§ Staff document renewal dates, owner-confirmed), and for `app_config` (the weekly-insurance launch switch "is a
convenience, not a security control"). What is new here is only the **scale**: it is not a handful of tables, it is
roughly half the schema, and it includes `accounting_payment`, `invoice_sequence`, `timecard`, `resident_note` and
`user_profile`.

**What this does NOT mean.** It does not mean the application is wide open in practice: the sensitive *operations* are
behind `SECURITY DEFINER` functions that check a role (item 3), several tables are additionally guarded by BEFORE
triggers that refuse a change regardless of RLS (`guard_user_profile_role_email`, `guard_user_profile_account_fields`,
`guard_duplicate_person`, `legal_stamp_actor`, `audit_log_block_mutation`, `task_recurring_task_guard`, …), and the
screens enforce their own scoping. The exposure is to a signed-in user who goes **around** the screens.

**The one rule this does impose on engineering work, and it is already enforced:** no plan may be justified with "RLS
will stop it". The knowledge store records this as `rls-is-not-the-authorization-layer` and the agent reads it before
reasoning about access.

**Not for this pull request.** Narrowing any of these policies is a behaviour change with a real chance of breaking a
working screen, and some are deliberate (the four above are owner-confirmed). A review would have to go table by table,
starting with the ones where a trigger is *not* already standing in the way.

## 2. 59 tables have no policy captured at all

For 59 of the 245 tables the introspection captured no policy row. **This is ambiguous and must not be read as a
finding**: a table with RLS switched off and no policy, and a table with RLS on and no policy (which denies everything
except the service role and definer functions), look the same in this baseline. CLAUDE.md states both cases exist on
purpose — `weekly_insurance_spot_checkers` has "RLS on, no policies, no grants" by design, and the `bed_lease_*` tables
have "RLS off" by decision.

The list includes `ai_developer_worker_credential`, `ai_developer_session_credential`, `card_holder`,
`cardholder_contact`, `coverage_lapse_event`, `invoice_pay_link`, `autopay_enroll_link` and
`collection_case_backup_20260730`.

**What a review would need first:** `relrowsecurity` per table, which this baseline does not carry. Capturing it is a
one-line change to the refresh query and is the obvious first step of that review, not of this one.

## 3. 376 of 618 functions are SECURITY DEFINER

That is the architecture, not a defect: this codebase deliberately puts authorization in definer functions that check a
role (`is_exec()`, `is_legal_exec()`, `can_run_payout()`, `can_view_birthday_report()`, …) rather than in RLS, which is
exactly why item 1 reads the way it does. It is recorded because the consequence matters for every future change:
**a definer function's `search_path`, its grants, and its own role check are the access control.** One function granted
to `authenticated` without a role check is a hole that no policy will catch.

The baseline deliberately stores **no function bodies** (they have carried secrets — CLAUDE.md §11), so this count is a
shape, not an audit. An audit would read each function granted to `authenticated` and check that it begins with a role
test — mechanical, and worth doing, in its own pass.

## 4. The one concrete inconsistency already documented

CLAUDE.md records it under *Care-home licensing tables*: `reveal_facility_credential` / `save_facility_credential` are
`SECURITY DEFINER` and still gate `'license'` lookups on `_can_access_ssn()` (plus a PIN) rather than on
`is_facility_licensing_access()`. Listed here so it is not lost between documents; the fix is a decision about which
predicate is correct, not a refactor.

## 5. Three repository tables are missing from live

`med_import_batch`, `med_import_line` and `schedule_import_raw` have `CREATE TABLE` statements in committed migrations
but do not exist in the live database. Recorded in the knowledge store as the open question
`three-repo-tables-missing-from-live`. Harmless today, but it means the repository's migration history and live have
diverged in a way nobody has explained, which matters when reading §0A's account of the 239 directly-applied migrations.

## 6. `suggest_billing_rate` is gated now, but the tables under it are still open (2026-11-23)

Found while reconciling `reactivate_resident` with live, and the clearest single example of item 1 in practice.

**What was fixed.** `suggest_billing_rate` is `SECURITY DEFINER` and carried PostgreSQL's default
`GRANT EXECUTE TO PUBLIC`, which `anon` inherits, **and had no authorization check of any kind**. An unauthenticated
caller with a resident id and a payer alias id got that resident's monthly rate and an invoice number back, bypassing
RLS entirely. `20261123011500` revoked the grant; `20261123014500` added `can_suggest_billing_rate()`
(`has_finance_access()` or the seat that may reactivate a resident). Two other functions from the same 2026-07-23
migration carried the same inherited grant and were revoked with it: `reactivate_resident` (gated at its first
statement, so nothing leaked) and `find_possible_duplicate_residents` (SECURITY INVOKER, so RLS already stopped anon).

**What is NOT fixed, and is the item for review.** `billing_profile`, `accounting_invoice` and `payer_alias` each carry
RLS with a single policy `authenticated_all` whose predicate is literally `true`. So **any signed-in login can still
read the same figures straight from the tables**:

```sql
select total, number from accounting_invoice where resident_id = '<any resident>';
```

The gate on the function is therefore correctness and defence in depth - a `SECURITY DEFINER` function should not be
the widest door in the building - and **not** a closure of the exposure. Deciding what `billing_profile` /
`accounting_invoice` / `payer_alias` should return to a caregiver or a placement agent is the owner-level question, and
it is item 1's question with concrete money attached.

**Worth noting for item 1's scope:** the inherited-PUBLIC-grant class has now been found twice, in unrelated places -
eleven AI Developer functions (`20261122042112`) and these three. It is a default, not a mistake anyone made, so the
right fix is probably a check rather than another round of revokes: a test, or a migration guard, that fails when a new
`SECURITY DEFINER` function in `public` is executable by `anon`.

## 7. Billing-table READS are still open to every signed-in login (2026-11-23)

Item 6 said the gate on `suggest_billing_rate` was defence in depth, not a closure. `20261123033000` then closed the
**write** half on the three tables underneath it. This is what is left, and it is a product decision rather than an
engineering one.

**The state.** `billing_profile`, `accounting_invoice` and `payer_alias` now each have one SELECT policy
(`to authenticated using (true)`) and three write policies behind `can_write_billing_data()`. So a caregiver, a home
director or IT can still read every resident's rate and every invoice, including `total` and `balance` - they simply
cannot change them any more.

**Why reads were not restricted in that migration.** Measured: 31 pages read these tables, and **`Dashboard.jsx` and
`Pipeline.jsx` call `BillingProfile.list()` unconditionally for every seat**, including a caregiver whose only route is
`/`. They use `resident_id`, `status`, `billing_type` and the recuperative date fields, and **never `rate_amount`**. So
the narrow answer looks like a column-level revoke - except that PostgREST issues `select *` for `.list()`, so revoking
one column breaks the entire read and the dashboard goes blank.

**The two viable routes, for the owner to choose between:**

1. **Name the columns.** Change those two pages (and any other broad-audience reader) to select only the fields they
   use, then `revoke select (rate_amount, …)` from `authenticated` and grant it back to the finance seats. Server
   enforced, no behaviour change for anyone - but it needs each broad reader audited and changed first.
2. **Gate the query.** Keep `select *` and make the read itself conditional on a finance predicate, with the dashboard
   tiles that need it degrading for seats without access. Simpler, but it changes what a caregiver's dashboard shows -
   the recuperative-alert tile and the "missing billing profile" tile both derive from this read.

Either way the decision is "what may a caregiver's dashboard compute?", which is why a migration did not answer it.

**Also open, from the same audit:** `placement_agent` can write a billing profile today, because its route list
reaches `/residents/:id` and that page's Billing tab has **no role gate**. The write migration deliberately preserved
that rather than remove an ability silently. Whether a placement agent should be able to change a resident's rate is a
one-line decision: if not, drop `'placement_agent'` from `can_write_billing_data()` and add a gate to the tab.

---

## 8. `accounting_invoice` reads, and the placement-agent billing surface (2026-11-23)

Item 7 is **partly answered**. The limited-data interface it asked for exists for `billing_profile` and `payer_alias`
(migration `20261123034500`, documented in CLAUDE.md): the two cross-seat pages read
`public.billing_profile_operational`, a nine-column projection with no rate, contact, exception, LOA or note column,
and the base tables' SELECT is gated on `can_read_billing_data()`. Measured blast radius before the change: the only
reads a non-writing seat performed were `Dashboard.jsx`'s unconditional `BillingProfile.list()` (every seat, because
the hook sits above `return <RoleDashboard/>`) and `SystemHealth.jsx`'s. Verified by walking the import closure of all
20 routes those seats reach plus their three role dashboards.

**What is still open, and why a migration did not answer it:**

**(a) `accounting_invoice` reads. ANSWERED and implemented 2026-11-23** by migration `20261123041500` (owner decision: IT sees processing/delivery diagnostics, not amounts; `total` is gated inside `accounting_invoice_operational`). The original note read: Left open deliberately. `/system-health` is reachable by `it_department`, and
`QueuedInvoiceFlush.jsx` displays `inv.total` there today. The other two invoice widgets on that page
(`AutomationHealthMonitor`, `PayPortalClientErrors`) use only `number` and `scheduled_send_at`, so a view would cover
them -- but gating invoice reads would remove a figure an IT seat sees now. **Owner question:** should an IT seat see
invoice totals in the delivery queue? If no, the same pattern applies (project `id`, `resident_id`, `number`,
`delivery_status`, `scheduled_send_at`, `delivery_email`) and `QueuedInvoiceFlush` drops the total column. If yes,
`it_department` needs adding to the read gate and the table stays open to it.

**(b) The placement-agent billing surface is wider than item 7 recorded.** Item 7 said a placement agent "can write a
billing profile". Tracing the write call sites reachable from `/residents/:id` gives the real list: the Billing tab
(`<TabsTrigger value="billing">`, `ResidentDetail.jsx` line 479, **no role gate**) reaches `BillingProfileSection`,
`BillingStartPanel`, `ChangePayerDialog`, `CoverageLapseDialog`, `InvoiceFormDialog`, `CreateLegacyInvoiceDialog`,
`AdjustInvoiceDialog`, `CreditMemoDialog`, `PostPaymentSplitDialog`, `InvoiceDeliveryActions`, `InvoiceList`,
`PaymentHistory`, `applyDepositAcrossInvoices`, `autoApplyFunds` and `intercompanyTransfer`. So a placement agent can
adjust an invoice, raise a credit memo, split a payment and apply a deposit -- not merely edit a rate.

What the role's own responsibilities need is narrower and is already visible in the code: `Pipeline.jsx` reads
`billing_setup_complete` / `status` to show whether activation is finished, and `/agent-metrics` reads placement
figures. Both are **reads**, and both are satisfied by the operational view.

**Narrowest appropriate permission, for a separate owner-reviewed PR:** drop `'placement_agent'` from
`can_write_billing_data()`, gate the Billing tab on a billing predicate, and leave the pipeline reads alone. This was
**not** done here, because removing an ability a seat exercises today is a product decision and the measurement cannot
say whether Mike Her or Jose Aranda has in fact been editing billing. Confirm with the owner, then it is a
one-migration, one-tab change with the existing proof extended per seat.

---

## 9. Financial tables and SECURITY DEFINER financial RPCs measured 2026-11-23

Found while tracing the placement-agent write surface the owner asked about. **Nothing here is speculative - each line was read from the live catalogue.**

### (a) Four financial tables are still `[ALL] true`, and one has RLS OFF

| Table | State | Live rows |
|---|---|---|
| `accounting_payment` | one policy, `FOR ALL`, predicate `true` | 4,303 |
| `invoice_line_item` | one policy, `FOR ALL`, predicate `true` | 2,628 |
| `collection_case` | one policy, `FOR ALL`, predicate `true` | 484 |
| `collection_effort` | one policy, `FOR ALL`, predicate `true` | - |
| `intercompany_transfer` | **RLS disabled entirely, no policy**, and `authenticated` holds SELECT/INSERT/UPDATE/DELETE | 100 |

`check_register` and `contractor_payment` are correctly gated on `has_finance_access()`. `anon` has no grant on `intercompany_transfer`.

So any signed-in login can today create, alter or delete a payment - the table the "1 AccountingPayment row = 1 invoice" architecture rests on - and can write the intercompany transfer ledger with no policy in the way at all.

### (b) SECURITY DEFINER financial RPCs that are anon-executable with no authorization

`prosecdef = true` means the function runs as its owner and **bypasses RLS**; `anon` inherits PostgreSQL's default PUBLIC grant.

| Function | Definer | anon EXECUTE | Authorization in the body |
|---|---|---|---|
| `edit_payment_amount(uuid, numeric, text)` | yes | **yes** | **none** |
| `claim_invoice_number(uuid, uuid, date, uuid, uuid, uuid, date, date, text)` | yes | **yes** | none |
| `claim_invoice_number(text, integer)` | yes | **yes** | none |
| `get_billing_rate_history(uuid)` | yes | **yes** | none |
| `payment_plan_period_status(uuid, date)` | yes | **yes** | none |
| `stop_bed_lease_payouts(uuid, date)` | yes | **yes** | none |
| `sync_resident_billing_flags(uuid)` | yes | **yes** | none |
| `mark_invoice_delivered(uuid, text, text)` | no (INVOKER) | yes | none, but RLS applies |

**`edit_payment_amount` is the serious one.** Its only identity handling is
`v_user_email := COALESCE(jwt ->> 'email', 'system')` - it **records** an actor but never **authorizes** one. It validates the amount, locks the row and refuses a reconciled-deposit link, then rewrites the payment and the invoice balance. Being SECURITY DEFINER and anon-executable, **an unauthenticated caller holding a payment UUID can change that payment's amount and the invoice's balance.** `claim_invoice_number` likewise lets an unauthenticated caller consume an invoice number and create a draft invoice.

This is the same class #1094's guard now prevents for NEW functions; these predate it and are part of the measured 223-definition backlog, but these specific ones are financial mutators, so they are not backlog - they are a live hole.

**`stop_bed_lease_payouts` needs care:** CLAUDE.md records an explicit owner decision that Bed Lease has no write gate at any layer and "reaching the route is the access", pinned by a test. Revoking `anon` closes the unauthenticated hole **without** overturning that decision; adding a role gate would overturn it and must not be done without the owner.

---

## How to use this document

- It is **evidence for a scoping conversation**, not a task list.
- Do not let an engineering assignment "fix" an item here as a side effect. The protected-path policy already refuses
  migrations and `permissions.js`, so the AI Developer cannot act on items 1–4 at all.
- If an item is reviewed and decided — including decided as *intentional, leave it* — write the decision into CLAUDE.md
  next to the feature it concerns, the way the four owner-confirmed cases above are, and strike the item from here.
