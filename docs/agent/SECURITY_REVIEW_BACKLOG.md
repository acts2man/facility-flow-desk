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

**(a) `accounting_invoice` reads.** Left open deliberately. `/system-health` is reachable by `it_department`, and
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

## 9. Money-moving RPCs that any signed-in login can call (2026-11-28)

Read from live 2026-11-28. The following are SECURITY DEFINER, `EXECUTE` granted to `authenticated`, **no** execute for `anon`
(closed since 2026-11-23), and their bodies reference none of `has_finance_access`, `can_write_billing_data`,
`can_use_billing_money_tables`, `_has_functional_role` or `can_run_payout`. The caller is at most recorded, never
checked (`edit_payment_amount` reads the JWT `email` claim; `stop_bed_lease_payouts` reads `auth.uid()` to stamp an actor):

| Function | Note |
|---|---|
| `edit_payment_amount(uuid, numeric, text)` | records the actor from the JWT `email` claim, never authorizes one; changes a payment's amount and the invoice balance |
| `claim_invoice_number(...)` (both overloads) | consumes an invoice number; the long overload creates a draft invoice |
| `get_billing_rate_history(uuid)` | reads a billing profile's rate history |
| `payment_plan_period_status(uuid, date)` | reads |
| `sync_resident_billing_flags(uuid)` | writes billing flags |
| `stop_bed_lease_payouts(uuid, date)` | **Bed Lease is an owner decision: no write gate, reaching the route is the access (CLAUDE.md).** Do not add a role gate without overturning it. |

They bypass RLS by design, so neither the placement-agent migration (`20261128024500`) nor #1240 affects them. **Until they are
gated, a placement agent can still change a payment's amount through `edit_payment_amount`.** Fixing each means reproducing the
live body verbatim with a gate prepended and md5-verifying it (the `suggest_billing_rate` pattern); that needs its own review and
the owner's choice of gate per function. Not done here.

**Update 2026-12-12 (security audit; draft PR, not live until merged).** Migration `20261212180000_money_rpc_caller_gate.sql` closes
the money-ledger part of this list and widens it: the audit found the same defect on `unreconcile_deposit`,
`reconcile_deposit_to_payment(s)`, `match_mastercare_remittance`, `run_collections_automation`, `apply_cash_allocation(_pni)`,
`cascade_payment_to_oldest`, `record_portal_payment` and seven more. Ten server-only functions lose `authenticated` EXECUTE
(cron, definer triggers and the two service-key edge functions keep working); eight client-called ones are renamed to
`<name>__impl` and wrapped by a gate (`money_rpc_caller_ok`: `can_use_billing_money_tables()` for payments, deposits and
collections; `can_write_billing_data()` for `claim_invoice_number`). No body is edited, so this does NOT need the md5 reproduction
this item asked for. **Still open from this item:** `get_billing_rate_history`, `payment_plan_period_status`,
`sync_resident_billing_flags`, `ensure_mc_lt_billing_on_wrap` and the Bed Lease RPCs (owner decisions), plus the read-only
report functions (`get_pni_outstanding`, `get_mastercare_*`, `get_collections_performance`, `get_remittance_match_candidates`).
Proof: `runuser -u postgres -- bash scripts/verify-money-rpc-gate-sql.sh` (191 checks, four deliberately broken migrations each fail it).

## 10. `transfer_resident` / `discharge_resident` have no gate of their own, and a refusal inside them is silent or partial (2026-11-28)

Read from live 2026-11-28 and shown by a rolled-back dry run (`supabase/tests/placement_agent_writes/05_live_dry_run_states_and_rpcs.sql`).
Both are SECURITY INVOKER, executable by `authenticated` **and `anon`** [V grants] (anon should then fail on table privileges [I]), and
reference no gate helper. Their writes run as the caller. With a caller who cannot write `accounting_invoice` / `billing_profile` (a placement agent, after
migration `20261128024500`): a cross-home transfer completes with no final invoice (`transfer_resident` catches the refusal in
`exception when others` and returns `final_invoice.success=false`); a MasterCare discharge raises 42501 (loud, nothing written); a
private-pay discharge returns success and leaves the billing profile active, because the `UPDATE billing_profile ... status='active'`
matches zero rows under row security and raises nothing. The client now hides the controls for placement agents (owner decision
2026-11-28); a direct API call still behaves as above.

**Can the private-pay case be made to raise?** Yes, two ways, neither done:
1. *Gate at the top of both functions* (recommended): `if not public.can_write_billing_data() then raise exception ... using errcode =
   '42501'; end if;` as the first statement of `discharge_resident` and `transfer_resident`, plus `revoke execute ... from public, anon`.
   Nothing partial can happen, for any caller, whatever the table policies say. It changes who can discharge or transfer only if some role
   can today but is outside `can_write_billing_data()`: the audit log shows executive, office manager, accounting manager and resident
   services logins did these in the last 60 days, all inside the gate [V]; one inactive login with no current role also did some, and its
   role at the time is unknown; the full-view resident page is otherwise reachable only by placement agents [I]. Cost: a new migration that reproduces both live bodies verbatim with the gate prepended (md5-checked
   against live, the `suggest_billing_rate` pattern), a throwaway-cluster proof per seat, a rolled-back live dry run per seat, and the
   owner's approval, because these are live billing functions on a protected path.
2. *Row-count check inside `discharge_resident`*: `get diagnostics v_n = row_count` after the `update billing_profile` and raise when
   fewer rows than were active at the start changed. Weaker: a caller who cannot even read the profiles sees zero expected and zero
   changed and still passes silently, and `transfer_resident` would additionally need its swallowed invoice error re-raised.

---

## How to use this document

- It is **evidence for a scoping conversation**, not a task list.
- Do not let an engineering assignment "fix" an item here as a side effect. The protected-path policy already refuses
  migrations and `permissions.js`, so the AI Developer cannot act on items 1–4 at all.
- If an item is reviewed and decided — including decided as *intentional, leave it* — write the decision into CLAUDE.md
  next to the feature it concerns, the way the four owner-confirmed cases above are, and strike the item from here.
