# PR 2 — One-time backfill of legacy `llc_id` values

**Status:** Plan only. **Awaiting owner sign-off before implementation.**

**Last updated:** 2026-05-10
**Related:** PR #40 (defensive normalization, merged), FU-15 (followups.md)

---

## Goal

Bring every `BankAccount.llc_id` and `BankTransaction.llc_id` value to the canonical custom code (`LLC.llc_id`, e.g. `"LLC-0001"`) by replacing any value currently stored as the LLC **entity id** (e.g. `"69cb00a904e901d3cb124544"`).

PR #40 made the cross-LLC guard format-agnostic so the user is unblocked. This PR closes the underlying data drift so future imports and downstream code can assume canonical form. Per CLAUDE.md §3 rule 3.

---

## What we know today

| Record class | Estimated count (as of plan) | How it got drifted |
|---|---|---|
| `LLC` | ~14 | Source of truth; assume already correct (`id` is entity id, `llc_id` is canonical code) |
| `BankAccount` | 14 (production) | Some created pre-A.1.5; `llc_id` may be entity id |
| `BankTransaction` | ~104 known after one CSV import; will grow as more imports run | Propagated from `BankAccount.llc_id` at import time (`importBankTransaction/entry.ts:80-94`); inherits whatever format the BankAccount stored |

A live count query lives in the dry-run output (see "Report shape" below).

---

## Function signature, file, invocation

### File
`base44/functions/backfillLlcIds/entry.ts` — new backend serverless function.

Mirrors the structure of existing Base44 functions (`createClientFromRequest`, `Deno.serve`, `asServiceRole` for the read/write pass).

### Input contract
```json
{
  "entity": "BankAccount" | "BankTransaction" | "all",
  "mode": "dry_run" | "apply"
}
```

- `entity` — which entity to scan. `"all"` runs BankAccount first, then BankTransaction (sequential — the propagator BankAccount must canonicalize before its dependents).
- `mode` — `"dry_run"` (default) reports what would change, writes nothing. `"apply"` performs the writes after the same scan.

Defaulting `mode` to `dry_run` is intentional: the admin has to explicitly opt in to writes.

### Invocation pattern (mirrors PR #26 Seed Data Cleanup)
Admin opens the migration UI (see "Admin UI surface" below), clicks **Dry run**. UI invokes:
```js
await base44.functions.invoke("backfillLlcIds", { entity: "all", mode: "dry_run" });
```
Reviews the structured report. If satisfied, clicks **Apply**, which invokes:
```js
await base44.functions.invoke("backfillLlcIds", { entity: "all", mode: "apply" });
```

Server-side role check enforces App Manager-only execution regardless of how the function is called.

---

## Detection logic

### Step 1 — load LLC indexes (once, cached for the whole invocation)
```ts
const llcs = await base44.asServiceRole.entities.LLC.list("", 1000);
const byId   = new Map<string, LLC>();  // entity id     → LLC
const byCode = new Map<string, LLC>();  // canonical code → LLC
for (const l of llcs) {
  if (l.id)     byId.set(l.id, l);
  if (l.llc_id) byCode.set(l.llc_id, l);
}
```

### Step 2 — classify a candidate `llc_id` value
```
function classify(rawValue) → {
  status: 'canonical' | 'entity_id' | 'orphan' | 'null' | 'ambiguous',
  canonical: string | null,
  notes: string | null
}
```

| `rawValue` | Status | Action |
|---|---|---|
| `null` / `undefined` / `""` | `null` | Skip. Reported as a separate count. |
| Found only in `byCode` | `canonical` | Already correct. No-op. |
| Found only in `byId` | `entity_id` | Migrate: `canonical = byId.get(rawValue).llc_id`. |
| Found in **both** `byId` and `byCode` (refers to different LLCs) | `ambiguous` | **Do not migrate.** Surface for human resolution. (Shouldn't happen; sanity check.) |
| Found in neither | `orphan` | **Do not migrate.** Surface for human resolution. Indicates a record references a deleted or never-existed LLC. |

### Edge case: LLC whose `llc_id` is missing
If `byId` has an entry but the resolved LLC has no `llc_id` field, the migration cannot complete — fall back to `orphan` for that record and surface a distinct error (`"target LLC has no canonical llc_id field — cannot migrate"`). This shouldn't happen in production but is worth defending against.

### Edge case: LLC whose canonical code equals another LLC's entity id
Strictly speaking, `LLC.llc_id` and `LLC.id` are different fields with different value formats (the canonical codes look like `"LLC-0001"`, entity ids look like `"69c..."`). The chance of collision is essentially zero given the naming convention, but the classifier's "found in both maps referring to different LLCs" branch catches it defensively without crashing.

---

## Migration logic — BankAccount pass

```
1. Load all LLCs (cached).
2. Load all BankAccount records (filter only by active=true? — see "Scope question" below).
3. For each record:
   - classify(record.llc_id)
   - record planned action in a per-record entry of the report
4. In dry_run mode: stop here, return the report.
5. In apply mode:
   - For each record classified 'entity_id':
     - BankAccount.update(record.id, { llc_id: canonical })
     - On success: increment migrated count, log before/after in report.
     - On failure: increment errored count, capture the error message.
   - Skip every other classification.
6. Return final report.
```

**Scope question — active vs. all BankAccounts:** I recommend migrating **all** BankAccount records, not just `active=true`. Inactive accounts may still have BankTransactions that need to find their parent account during the second pass. Confirm before implementation.

---

## Migration logic — BankTransaction pass

Mirrors the BankAccount logic but with one important pre-step: after the BankAccount pass completes (in apply mode), we want every BankTransaction's `llc_id` to match its parent BankAccount's now-canonical `llc_id`.

Two reasonable strategies:

### Strategy A (simple) — classify each BankTransaction.llc_id independently
- Same classifier as BankAccount.
- Works on values that resolve to a known LLC regardless of which BankAccount they belong to.
- **Drawback:** if a BankTransaction's `llc_id` somehow doesn't match its parent BankAccount's `llc_id` (data drift unrelated to format), we don't catch it.

### Strategy B (parent-aware) — derive from parent BankAccount, ignore current value
- Load all BankAccounts (now canonical post-pass-1).
- For each BankTransaction: look up parent BankAccount by `bank_account_id`, set `llc_id` to `bankAccount.llc_id`.
- **Drawback:** mass write — every BankTransaction gets updated, not just the drifted ones. Lots of churn.
- **Upside:** end state is provably consistent with the BankAccount → LLC chain. Closes any other drift class we didn't model.

**Recommendation:** **Strategy A** for the first apply, with a Strategy B follow-up only if the report shows residual mismatches. Lower blast radius, fewer writes.

A third option is a hybrid: Strategy A for the format fix, then a per-record comparison against parent BankAccount that only writes when the values differ — preserves Strategy B's correctness guarantee with Strategy A's write economy. Open to that if the owner prefers.

---

## Report shape (returned by both modes)

```jsonc
{
  "mode": "dry_run" | "apply",
  "started_at": "2026-05-10T..Z",
  "finished_at": "2026-05-10T..Z",
  "llcs_loaded": 14,
  "passes": [
    {
      "entity": "BankAccount",
      "scanned": 14,
      "skipped_null": 0,
      "already_canonical": 8,
      "to_migrate_entity_id": 6,
      "orphan": 0,
      "ambiguous": 0,
      "migrated": 6,         // only in apply mode
      "errored": 0,          // only in apply mode
      "details": [
        {
          "id": "69e7bf4f13237a433827f93b",
          "name": "Wells Fargo •2233",
          "before": "69cb00a904e901d3cb124544",
          "after":  "LLC-0001",        // computed regardless of mode
          "status": "entity_id",
          "result": "migrated" | "would_migrate" | "error",
          "error": null
        }
        // … one entry per record
      ]
    },
    {
      "entity": "BankTransaction",
      "scanned": 104,
      "skipped_null": 0,
      "already_canonical": 0,
      "to_migrate_entity_id": 104,
      "orphan": 0,
      "ambiguous": 0,
      "migrated": 104,
      "errored": 0,
      "details": [/* … */]
    }
  ]
}
```

Notes on the report:
- `details` for BankTransaction may grow large (thousands of rows once more CSV imports run). Consider truncating to first N + last N in the response, with a `truncated: true` flag, and writing the full report to a returned URL or a SystemHealthAlert if it gets big. For the initial run today (~100 rows), the full list is fine.
- `before`/`after`/`status` populate in dry_run mode too so the admin sees exactly what will happen.

---

## Idempotency

After a successful `apply` run, every record has `status === 'canonical'` and the next run's `to_migrate_entity_id` count should be 0. The function is safe to re-run; it does no destructive work when there's nothing to migrate.

Future CSV imports via `importBankTransaction` will now propagate canonical codes (because BankAccount records are canonical post-migration), so new BankTransactions don't drift.

---

## Rollback

If a partial apply errors mid-batch:
- Completed updates persist (no transactional rollback at the Base44 entity level — we don't have one).
- Recovery: re-run `dry_run` to see what's still in entity-id form, re-apply.
- The per-record `result: "error"` in the report includes the error message and the record id, so a targeted second pass can be scripted if needed.

**Pre-flight safety net:** before any apply run, the function can write a snapshot to a new `BackfillSnapshot` entity (or simply `console.info` a full before-state dump that the admin captures in DevTools). A snapshot makes a manual "undo" feasible by replaying old values. Open to building this if the owner wants belt-and-suspenders; for ~14 BankAccounts + ~100 BankTransactions, the dry-run report is probably sufficient.

---

## Admin UI surface

**Recommendation: extend the Seed Data Cleanup page** at `/vendor-rules` (where the cleanup tool lives today). Add a second section for "Data migrations" below the vendor-rule cleanup. Same role gate (App Manager only), same general flow (button → fetch → review → confirm → apply).

Alternative: a separate `/admin/data-migrations` page. Cleaner separation of concerns but spins up a new route + nav link. Owner's call.

UI flow (extends Seed Data Cleanup pattern):
1. **Section heading:** "Data migrations" (badge: "App Manager only")
2. **Migration card:** "Backfill legacy llc_id values"
   - One-line description of what it does.
   - **Dry run** button → calls `backfillLlcIds({ entity: "all", mode: "dry_run" })`.
   - Result panel: per-pass counts, expandable details, classification summary.
   - **Apply** button enabled only after a successful dry-run, shows a confirmation dialog enumerating the planned counts before submission.
   - After apply: result panel updates with counts of `migrated` / `errored`. Errors expandable with full detail.
3. Console.info structured log of every migrated record (same pattern as Seed Data Cleanup) for forensic trail.

### Role gate
**App Manager only.** Stricter than the bank-import gate. Reasoning: data migrations are one-shot, no undo, and not part of a normal user workflow. Even Accounting Manager and Executive Director don't need to invoke this. The function checks the role server-side regardless of caller.

---

## Expected scale (production today)

- LLC: ~14 records loaded once per invocation. Trivial.
- BankAccount: 14 records confirmed in production. Migration writes: at most 14. Time: <2 seconds.
- BankTransaction: 104 confirmed after one CSV (Wells Fargo Abounding Peace 2233 Jan 2026). Will grow as more imports run. Migration writes: up to one per record. Time on apply: roughly N * (round-trip latency to Base44). At 100 records and 100ms/write, ~10 seconds. At 5000 records and 100ms/write, ~8 minutes — needs progress streaming or chunked submission.

**Recommendation for batch handling:** for the first run (~100 records), serial writes are fine. If the BankTransaction count exceeds ~1000 at apply time, switch to chunked submission (50 records per chunk, the admin re-clicks Apply until report shows 0 remaining). The function can return `done: false` with a `next_cursor` to support this.

Owner's call on whether to ship chunked from day 1 or only when the simple version starts timing out.

---

## Test plan (manual — no Deno test runner per FU-16)

After implementation, before merge:

### Dry-run sanity
- [ ] Invoke with `{ entity: "all", mode: "dry_run" }`. Confirm:
  - Report includes `llcs_loaded: 14`.
  - BankAccount pass identifies the known drifted records (compare against the production query from the SMUD bug diagnosis).
  - BankTransaction pass identifies all imported transactions that inherited the drifted llc_id.
  - No writes occur (verify via spot-check of one record's `llc_id` after the dry-run — value unchanged).

### Apply on a clean test environment first
- [ ] Snapshot the production data (export via Base44 console).
- [ ] Run on a staging or test environment first if available. Verify migrated counts match dry-run.

### Apply in production
- [ ] Invoke `{ entity: "all", mode: "apply" }`.
- [ ] Re-run dry-run immediately. Confirm `to_migrate_entity_id === 0` on both passes.
- [ ] Spot-check 3 records (the SMUD BankTransaction, the Wells Fargo •2233 BankAccount, one other random BankAccount) — `llc_id` is now canonical.
- [ ] Code the SMUD transaction in `/expense-coding` to Facility #5 Abounding Peace III. Saves cleanly (PR #40 was already handling this, but post-migration the cross-LLC guard now compares canonical-to-canonical without falling back to the lookup cache).

### Negative paths
- [ ] Inject (or find) a BankAccount with an `llc_id` that doesn't match any LLC. Confirm classifier marks it `orphan`, no migration attempted.
- [ ] Invoke as a non-App-Manager user → 401/403, no work done.

### Idempotency
- [ ] Re-run apply immediately after the first successful apply. Confirm `migrated: 0` on every pass.

---

## Implementation checklist (for after sign-off)

- [ ] Create `base44/functions/backfillLlcIds/entry.ts` with the signature and logic above.
- [ ] Extend `src/components/admin/VendorRuleCleanupTool.jsx` (or create a sibling component) with the "Data migrations" section + Dry run / Apply flow.
- [ ] Wire the function into the admin UI via `base44.functions.invoke()`.
- [ ] Update `docs/followups.md` FU-15 entry from "Plan held" to "Shipped in PR #X" after merge.
- [ ] Manual test plan executed end-to-end (dry-run → apply → verify) with owner present.
- [ ] PR description includes the production dry-run report (counts only, no record-level detail) as a "before/after" audit trail.

---

## Open questions for owner sign-off

1. **BankAccount scope** — migrate all records, or only `active=true`? (Recommendation: all.)
2. **Strategy A vs B vs hybrid** for the BankTransaction pass — see "Migration logic — BankTransaction pass" above. (Recommendation: A first, B follow-up only if residual drift exists.)
3. **Pre-flight snapshot** — write a `BackfillSnapshot` entity row before any apply, or rely on the dry-run report as the audit trail? (Recommendation: dry-run report is sufficient at this scale.)
4. **Admin UI placement** — extend the Seed Data Cleanup page at `/vendor-rules` or new page `/admin/data-migrations`? (Recommendation: extend Seed Data Cleanup page for now; spin out only when a third migration tool ships.)
5. **Batch handling** — ship chunked submission from day 1, or only when the simple version exceeds a runtime threshold? (Recommendation: simple version first; chunk later if needed.)
6. **Role gate** — App Manager only, or also Accounting Manager / Executive Director? (Recommendation: App Manager only.)

Answer those and I'll implement.
