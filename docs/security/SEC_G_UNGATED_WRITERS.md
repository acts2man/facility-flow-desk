# Area G: six SECURITY DEFINER writers that any signed-in login could call

Draft, pending owner approval and an independent review. Migration `20261212180300_ungated_writers_gate.sql`, rollback
`supabase/rollbacks/20261212180300_rollback_ungated_writers_gate.sql`, proof `bash scripts/verify-ungated-writers-gate-sql.sh`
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
   - `save_insurance_mailing_address`: active login, not overseer-locked.
   - `list_internal_chat_users`: active login. Overseers keep it (`overseerMaintenanceApi.js` uses it).
2. **`ensure_pay_periods` and `record_email_delivery_event` lose EXECUTE for `authenticated`** (no body change; `service_role` and the owner keep
   it). A body guard would be wrong here: `check_pay_period_coverage()` is a definer function a signed-in user can run, and inside it
   `auth.uid()` is still that user, so a guard would break it; the proof checks that a signed-in login still reaches `ensure_pay_periods`
   through a definer caller.
3. `list_internal_chat_users` was `LANGUAGE sql`, which cannot raise, so it is now plpgsql with live's select inside. The proof compares the
   select with live's after collapsing whitespace.
4. Everything else is live's body byte for byte. The proof removes the guard block and compares `md5(prosrc)` with the md5 read from live (CRLF
   normalised; two live bodies use CRLF, mine are LF). That also checks my transcription of the bodies mechanically.

## Callers inventory (repo + live)
| Function | Callers |
|---|---|
| `sync_resident_billing_flags` | `BillingProfileSection.jsx`, `IncomeTab.jsx` (always with a resident id); definer functions `sync_billing_flags_from_hold_event`, `complete_income_step`, `start_income_pathway`. No cron job, no trigger calls it directly. |
| `ensure_mc_lt_billing_on_wrap` | `WrapResidentModal.jsx` (Bed Lease). Every role that can open `/bed-lease` is a `BILLING_WRITE_ROLES` seat (the test checks this), so no Bed Lease user loses the wrap. Also named in the definer check `check_wrapped_unbilled_mc_lt`. |
| `save_insurance_mailing_address` | `InsuranceTab.jsx` |
| `list_internal_chat_users` | `base44Client.js` `listInternalChatUsers` (chat pickers, `overseerMaintenanceApi.js`) |
| `ensure_pay_periods` | cron job 9 `ensure-pay-periods-weekly` (active, runs as `postgres`), definer `check_pay_period_coverage()`. No screen, no edge function. |
| `record_email_delivery_event` | `supabase/functions/resend-inbound` with the service client only |

## Behaviour change to know about (honest list)
- A signed-in login with no active `user_profile` row, or a deactivated one, now gets 42501 from the four guarded functions.
- A non-writer can no longer run `ensure_mc_lt_billing_on_wrap`, and cannot ask `sync_resident_billing_flags` to recompute every resident.
- The Bed Lease wrap can only create the billing profile for a billing writer (as above, every Bed Lease seat is one today).
- `save_insurance_mailing_address` keeps `p_saved_by` as caller-supplied text. Stamping the real login instead changes what the Insurance
  tab shows and is a separate decision.

## Orders and risks
- **Ledger ordering:** the live ledger max was `20261212180000` on 2026-12-12. `20261212180300` sorts after it, after area B's `...180100`
  and area C's `...180200` (those two PRs are separate). Re-check `select max(version) from supabase_migrations.schema_migrations` right
  before merging (section 0A rule 3).
- **Billing objects:** the file names billing objects, so the AI release gate holds it as `FILE_PROTECTED`. That is correct: a person
  reviews and merges it. It does not touch a table, policy, trigger, cron job or `app_config`.
- **After the merge verify on live** (read-only): the four functions contain the guard text, `has_function_privilege('authenticated', ...)`
  is false for the two closed functions, and a count of functions with PUBLIC / anon EXECUTE among the six is 0.
- **Rollback:** run the rollback file (restores live's bodies and grants; `list_internal_chat_users` returns to SQL language).

## Not fixed / not tested (reported)
- `check_pay_period_coverage()` and the other nightly detectors are still callable by any signed-in login (an overseer is already
  gated); through it `ensure_pay_periods` stays reachable as the owner. Gating it is its own decision.
- The guard stands on the two helper predicates `overseer_lock_applies()` and `can_write_billing_data()`; the proof uses small stand-ins
  for them (their own bodies belong to other PRs), so it proves the guard logic and wiring, not those helpers' membership lists.
- Not run: a rolled-back batch against live (the live ledger must stay untouched), concurrency, the real API layer / PostgREST path.
- The two bodies not touched (`ensure_pay_periods`, `record_email_delivery_event`) are stubs in the proof; only their grants are proven.
