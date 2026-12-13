# Area G: six SECURITY DEFINER writers that any signed-in login could call

Draft, pending owner approval and an independent review. Migration `20261212191350_ungated_writers_gate.sql`, rollback
`supabase/rollbacks/20261212191350_rollback_ungated_writers_gate.sql`, proof `bash scripts/verify-ungated-writers-gate-sql.sh`
(`runuser -u postgres -- ...`, throwaway PostgreSQL with real `anon` / `authenticated` / `service_role` roles: 74 checks), test
`src/lib/__tests__/ungatedWritersGate.test.js`. **This is the one area that deploys by merging** (a migration, applied by the Supabase
integration): read the ordering note and the billing note below before merging. Nothing was applied to live; live was only read.

## What was read on live (2026-12-12)
All six: SECURITY DEFINER, owner `postgres`, `search_path=public`, EXECUTE for `postgres` / `authenticated` / `service_role` only (anon and
PUBLIC were already revoked), and **no caller check in any body**, so row security did not apply to any of them.

| Function | What any signed-in login could do |
|---|---|
| `sync_resident_billing_flags(uuid)` | recompute the derived billing flags of one resident, or of **every** resident with a NULL id |
| `ensure_mc_lt_billing_on_wrap(uuid,date,numeric)` | end a resident's active MC Recuperative profile, **insert an MC Long-Term billing profile at a caller-chosen rate and generate the catch-up invoices** (a billing write that skipped the billing write policies) |
| `save_insurance_mailing_address(...)` | overwrite a policy's mailing address and resolve its alerts, under a caller-supplied "saved by" name |
| `list_internal_chat_users()` | name, e-mail, department and inbox address of every active login |
| `ensure_pay_periods(integer)` | insert (idempotent) and back-fill pay periods |
| `record_email_delivery_event(...)` | write a delivery event and mark a staff member's address as bounced |

## What changes
1. **Guard block at the top of four bodies**, applied only when `auth.uid()` is set (pg_cron, `service_role`, trigger / definer chains with
   no login are exactly as before). A refused call raises `42501 not authorized` before the body reads or writes anything.
   - `sync_resident_billing_flags`: active login, not overseer-locked; the ALL-residents form (NULL id) only for `can_write_billing_data()`.
   - `ensure_mc_lt_billing_on_wrap`: not overseer-locked AND `can_write_billing_data()` (the predicate behind the billing table write
     policies, so the function can no longer do what the policies refuse).
   - `save_insurance_mailing_address`: **active login; an overseer keeps it (owner decision 2026-12-13: overseers need the Insurance tab) but only for a
     policy whose resident is in one of her own homes or a home she covers today.** Overseers have no Billing or Income tab, so the other two
     overseer refusals (`sync_resident_billing_flags` per resident, `ensure_mc_lt_billing_on_wrap`) stay as written.
   - `list_internal_chat_users`: active login. Overseers keep it (`overseerMaintenanceApi.js` uses it).
2. **`ensure_pay_periods` and `record_email_delivery_event` lose EXECUTE for `authenticated`** (no body change; `service_role` and the owner keep
   it). Revoking rather than guarding the body: the only real callers are cron job 9 and a person in the SQL editor, both as `postgres`.
   (An earlier version of this note said the definer function `check_pay_period_coverage()` calls it; that was wrong. Live's body only
   names `ensure_pay_periods(12)` inside an alert's text.)
3. `list_internal_chat_users` was `LANGUAGE sql`, which cannot raise, so it is now plpgsql with live's select inside. The proof compares the
   select with live's after collapsing whitespace.
4. Everything else is live's body byte for byte. The proof removes the guard block and compares `md5(prosrc)` with the md5 read from live (CRLF
   normalised; two live bodies use CRLF, mine are LF). That also checks my transcription of the bodies mechanically.

## Which overseer helper `save_insurance_mailing_address` uses, and why
`overseer_can_access_resident(p_resident text)`, called with the policy's `resident_id`. It is the existing resident-level overseer gate (the
resident-note functions already use it): it requires `overseer__is_overseer()` (an ACTIVE login whose primary role is `home_overseer`) and an
active, not soft-deleted resident with an active placement (Assignment -> Bed -> Room) in a home in `overseer__work_homes()` = her own homes
(`overseer__my_homes()`) UNION the homes of an overseer she is covering today (`overseer__cover_homes()`, active cover window). I did not use
`overseer__home_ok(facility)` directly because the function receives a policy id, not a facility, and the resident-to-home hop through the
active Assignment is exactly what `overseer_can_access_resident` already does (the Assignment is the source of truth for placement; I did not
read `resident.assigned_facility_id`). Consequences, all by design: a policy whose resident is discharged, has no active placement, or does not
exist is refused for an overseer with the same `42501` as any other refusal (no probing of policy ids); an overseer role holder with no homes
is refused (fail closed); a billing writer who ALSO holds an overseer role is held to the overseer rule (the lock predicate is fail closed).
Everyone else who passes today still passes: any active login that is not an overseer, a writer included, saves for any policy as before.

## Callers inventory (repo + live)
| Function | Callers |
|---|---|
| `sync_resident_billing_flags` | `BillingProfileSection.jsx`, `IncomeTab.jsx` (always with a resident id); definer functions `sync_billing_flags_from_hold_event`, `complete_income_step`, `start_income_pathway`. No cron job, no trigger calls it directly. |
| `ensure_mc_lt_billing_on_wrap` | `WrapResidentModal.jsx` (Bed Lease). Every role that can open `/bed-lease` is a `BILLING_WRITE_ROLES` seat (the test checks this), so no Bed Lease user loses the wrap. Also named in the definer check `check_wrapped_unbilled_mc_lt`. |
| `save_insurance_mailing_address` | `InsuranceTab.jsx` (every role that has the tab, overseers included) |
| `list_internal_chat_users` | `base44Client.js` `listInternalChatUsers` (chat pickers, `overseerMaintenanceApi.js`) |
| `ensure_pay_periods` | cron job 9 `ensure-pay-periods-weekly` (active, runs as `postgres`) and a person in the SQL editor. `check_pay_period_coverage()` only names it in alert text. No screen, no edge function. |
| `record_email_delivery_event` | `supabase/functions/resend-inbound` with the service client only |

## Behaviour change to know about (honest list)
- A signed-in login with no active `user_profile` row, or a deactivated one, now gets 42501 from the four guarded functions.
- A non-writer can no longer run `ensure_mc_lt_billing_on_wrap`, and cannot ask `sync_resident_billing_flags` to recompute every resident.
- The Bed Lease wrap can only create the billing profile for a billing writer (as above, every Bed Lease seat is one today).
- `save_insurance_mailing_address` keeps `p_saved_by` as caller-supplied text. Stamping the real login instead changes what the Insurance
  tab shows and is a separate decision.

## Orders and risks
- **Ledger ordering:** stamped `20261212191350` (live ledger max read `20261212191300` on 2026-12-13; earlier stamps `...180300`, `...190900`, `...191100`
  fell behind). Areas B (`...191200`) and C (`...191300`) have already merged, so this PR sorts after both. Unique among main and every open PR,
  below the bucket stack (`...194700`). A pending file older than the newest applied version is refused, so re-check
  `select max(version) from supabase_migrations.schema_migrations` right before merging and re-stamp again if it moved (section 0A rule 3).
- **Billing objects:** the file names billing objects, so the AI release gate holds it as `FILE_PROTECTED`. That is correct: a person
  reviews and merges it. It does not touch a table, policy, trigger, cron job or `app_config`.
- **After the merge verify on live** (read-only): the four functions contain the guard text, `has_function_privilege('authenticated', ...)`
  is false for the two closed functions, and a count of functions with PUBLIC / anon EXECUTE among the six is 0.
- **Rollback:** run the rollback file (restores live's bodies and grants; `list_internal_chat_users` returns to SQL language).

## Not fixed / not tested (reported)
- `check_pay_period_coverage()` and the other nightly detectors are still callable by any signed-in login (an overseer is already
  gated). Gating them is its own decision.
- The guard stands on `can_write_billing_data()` (a table-backed stand-in in the proof; its own body belongs to another PR, so the proof shows
  the wiring, not its membership list) and on the overseer helpers, which the proof now runs as the REAL live bodies (md5-pinned to live:
  `overseer_lock_applies`, `overseer__role`, `overseer__is_overseer`, `overseer__my_homes`, `overseer__own_homes_of`, `overseer__cover_homes`,
  `overseer__work_homes`, `overseer_can_access_resident`, `overseer__today`, `normalize_role`) over minimal tables.
- Not run: a rolled-back batch against live (the live ledger must stay untouched), concurrency, the real API layer / PostgREST path.
- The two bodies not touched (`ensure_pay_periods`, `record_email_delivery_event`) are stubs in the proof; only their grants are proven.
- **Parameter defaults are part of the signature.** An independent review found the first version of the migration wrote
  `sync_resident_billing_flags(p_resident_id uuid)`; live declares `DEFAULT NULL`, and `CREATE OR REPLACE` refuses to remove a default
  (42P13), so the deploy would have failed at statement 1 and blocked every later merge. Fixed in the migration and rollback; the proof's
  before-state now carries live's defaults and checks `pronargdefaults` (sync 1, ensure_pay_periods 1, record_email_delivery_event 7) before
  and after. Removing the default again fails the proof. Still not shown: that the proof's table stand-ins match live in every column.
- **Bed Lease wrap can end half done for a login that is not a billing writer.** `WrapResidentModal` calls `wrap_bed_lease_resident`
  (no gate, by owner decision) and then `ensure_mc_lt_billing_on_wrap`, which now refuses such a login (42501): the resident is wrapped, no
  MasterCare Long-Term billing is created, and only a warning is shown. Latent today: every login holding a `/bed-lease` grant on 2026-12-12
  is a billing writer. A future `Facilities:bed-lease` tab grant to a non-writer role (e.g. `home_director`, `placement_agent`) would hit it.
  The claim "everyone who can open /bed-lease is a billing writer" is true for roles and live grants today but is not enforced anywhere.
