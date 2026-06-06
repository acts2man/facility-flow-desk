# VendorRule Entity — Dashboard Schema Sync Runbook

**Purpose:** Apply the schema changes from PR #22 (Phase A.2 — "Align VendorRule schema and admin UI to runtime usage") to the live Base44 platform schema for the `VendorRule` entity.

**Why this is manual:** Per [`docs/IMPERSONATION_LOG_SETUP.md`](./IMPERSONATION_LOG_SETUP.md), Base44 does not auto-deploy `base44/entities/*.jsonc` files. The Publish flow deploys frontend bundles and backend functions only. Entity schema changes are made manually in the dashboard. See **FU-23** in [`docs/followups.md`](./followups.md) for the systemic context.

**Symptom this fixes:** `VendorRule.create` 422 with `"Error in field suggested_gl_code: Field required, Error in field vendor_name_pattern: Field required"` when called from `/expense-coding` → "Save & Mark Coded" → "Create Vendor Rule".

**Repo source of truth:** [`base44/entities/VendorRule.jsonc`](../base44/entities/VendorRule.jsonc). Apply the dashboard schema to match this file exactly.

---

## A. Target schema — what the platform must look like after this runbook

Apply each field as listed. The "Type" column maps the JSONC type to the closest Base44 dashboard equivalent — the dashboard UI uses its own terminology (`Text` / `Number` / `Boolean` / `Date` / etc.). Match the JSONC type as closely as possible.

| # | Field name | Type | Required | Default | Constraints | Description |
|---|---|---|---|---|---|---|
| 1 | `llc_id` | String | **No** | (none) | — | LLC this rule applies to. Null = global rule across all LLCs. |
| 2 | `vendor_name` | String | **Yes** | (none) | — | Vendor name to match (case-insensitive substring against `BankTransaction.vendor_name` or `description`). |
| 3 | `expense_category_id` | String | **Yes** | (none) | — | Default expense category to assign on match (FK to `ExpenseCategory.id`). |
| 4 | `default_allocation_percentage` | Number | No | `100` | min 0, max 100 | Percentage of the transaction amount to allocate to `expense_category_id`. |
| 5 | `is_active` | Boolean | No | `true` | — | Whether this rule is active. |
| 6 | `allocation_rules` | Array (of Objects) | No | (none) | each item: `{ category_id: String required, percentage: Number required, min 0, max 100 }` | Optional multi-allocation breakdown. When non-empty, takes precedence over flat `expense_category_id` + `default_allocation_percentage`. ⚠️ See §D note 2. |
| 7 | `times_used` | Number | No | `0` | — | Counter for how many transactions matched this rule. |
| 8 | `notes` | String | No | (none) | — | Optional notes about this vendor. |

**Required fields (composite):** `vendor_name` AND `expense_category_id`. Nothing else is required.

### Fields to remove (legacy, from pre-PR-#22 schema)

| Field | Was | Disposition |
|---|---|---|
| `vendor_name_pattern` | String, **required** | **Delete.** Replaced by `vendor_name` (different field name, same semantic). |
| `suggested_gl_code` | String, **required** | **Delete.** Replaced by `expense_category_id` (different field, different entity reference — was Chart of Accounts; now Expense Category). |
| `suggested_facility_id` | String | **Delete.** Per FU-10, facility is no longer auto-assigned by rules. |
| `confidence` | Enum `auto` / `manual`, default `manual` | **Delete.** Concept retired. |
| `active` | Boolean, default `true` | **Delete.** Renamed to `is_active` (snake_case consistency). |

---

## B. Step-by-step dashboard procedure

1. **Open the dashboard.** Navigate to `https://app.base44.com/` (or wherever Base44's admin lives) and select the app whose id is `69c4c32065e536b51efb03db` (Sacramento Senior Care CRM).

2. **Navigate to the entity editor.**
   - Click **Data** in the left nav.
   - Click **Entities**.
   - Find and click **VendorRule** in the entity list.
   - You should see the current field list. If `vendor_name_pattern` and `suggested_gl_code` are still listed as required, you are on the correct (pre-PR-#22) state and this runbook applies.

3. **Update the required-fields list FIRST.** Before deleting legacy fields, change the "required" attribute on the schema (or on each field's edit form, depending on the UI) so:
   - `vendor_name_pattern` → no longer required.
   - `suggested_gl_code` → no longer required.
   - `vendor_name` → required (you'll add this field in step 4 if it doesn't exist; mark it required as you create it).
   - `expense_category_id` → required (same).

   Reason for doing required-list first: some dashboard UIs refuse to delete a field that's still marked required. Updating required separately avoids the chicken-and-egg.

4. **Add the new fields.** For each row in §A above that isn't already present:
   - Click **+ Add Field** (or whatever the dashboard's add-field control is).
   - Enter the field name exactly as written in §A — case sensitive, snake_case.
   - Choose the Type per §A.
   - Set Required per §A.
   - Set Default per §A (skip if Base44 doesn't surface a "default" input — defaults can also be set in `BankTransaction.update` calls).
   - Save the field.

   The order doesn't matter, but a sensible add sequence is:
   `vendor_name` → `expense_category_id` → `default_allocation_percentage` → `is_active` → `allocation_rules` → `times_used` → `notes` → `llc_id` (if not already present).

5. **Handle `allocation_rules` carefully.** Base44's array-of-objects support varies. Three possible paths:
   - Best case: a "List of Objects" / "Array" field type with a sub-schema editor. Define the two sub-fields: `category_id` (String, required) and `percentage` (Number, required, 0–100).
   - Fallback: a "JSON" field type. Less validation but the function code already enforces structure.
   - Worst case: no array-of-objects support. Skip this field for now and rely on the flat `expense_category_id` + `default_allocation_percentage` path. The auto-coder's multi-split branch will never trigger but won't error. Surface this in your verification report if it applies.

6. **Delete the legacy fields.** For each row in the "Fields to remove" table:
   - Find the field in the dashboard list.
   - Click **Delete** (or the equivalent destructive action).
   - If the dashboard warns that "N records currently use this field," confirm — those records are either zero (the seed PG&E rule was already deleted via the cleanup tool from PR #26) or stale data that we want gone.

7. **Save the entity definition.** Some dashboards require an explicit "Save schema" or "Publish entity" step. Click it.

8. **Verify in the dashboard.** Re-open the VendorRule entity. The field list should match §A exactly. Required fields should be only `vendor_name` and `expense_category_id`. None of the legacy fields should appear.

---

## C. Verification checklist

After applying the dashboard changes, run all four checks. Report any failure.

### C.1 — App still loads
- [ ] Reload `/vendor-rules`. The page renders without console errors.
- [ ] Reload `/expense-coding`. The page renders without console errors.
- [ ] (If any VendorRule records still exist from the pre-PR-#22 era) The `/vendor-rules` list view doesn't crash. It may render legacy rows with missing values — that's expected, the row is just stale.

### C.2 — New-shape create succeeds (the bug fix)
- [ ] Code a transaction in `/expense-coding`: pick category, facility, save.
- [ ] When the "Create Vendor Rule?" dialog appears, click **Confirm**.
- [ ] Expected: toast "Vendor rule created." No 422.
- [ ] Verify the record exists: open `/vendor-rules`, pick the relevant LLC, the new rule appears with the correct vendor name + category.

### C.3 — Old-shape create fails (negative test)
- [ ] In DevTools console on a logged-in admin page, run:
  ```javascript
  (async () => {
    const base44 = (await import('@/api/base44Client')).default;
    try {
      const r = await base44.entities.VendorRule.create({
        vendor_name_pattern: "TEST",
        suggested_gl_code: "999"
      });
      console.error("UNEXPECTED SUCCESS — old shape was accepted:", r);
    } catch (err) {
      console.log("Expected failure:", err?.message || err);
    }
  })();
  ```
- [ ] Expected: an error mentioning that `vendor_name` and `expense_category_id` are required, **and crucially NOT** mentioning `vendor_name_pattern` or `suggested_gl_code` as required (those should be unrecognized fields now).
- [ ] If the error STILL mentions `vendor_name_pattern` or `suggested_gl_code` as required: the dashboard sync did not complete. Re-check step B.3 (required-fields list) and B.6 (delete legacy fields).

### C.4 — Auto-coder still works
- [ ] On a fresh `BankTransaction` whose `vendor_name` matches a saved VendorRule's `vendor_name`, trigger the import via `/bank-import` (or via the SMUD smoke test).
- [ ] Expected: `autoCodeTransaction` runs, creates a `TransactionAllocation` row with the rule's `expense_category_id` and `default_allocation_percentage`. Status stays `pending_coding` until the user adds a facility.
- [ ] If no auto-allocation appears: confirm the rule has `vendor_name` populated and `is_active=true`.

---

## D. Notes and edge cases

1. **Existing data:** Per the seed cleanup that shipped with PR #26 and the owner's verification wipe after PR #43/#53, there should be **zero pre-PR-#22 VendorRule rows in production today.** If any exist, they will appear in `/vendor-rules` as rows with legacy field names — visually fine (the page falls back to legacy display per PR #59's defensive reads), but they won't auto-code. Delete them via the existing **Seed Data Cleanup** tool at the bottom of `/vendor-rules` (App-Manager-only).

2. **`allocation_rules` field — write path is currently unused.** No code in the repo writes to `allocation_rules` today. The field is read by `autoCodeTransaction` for multi-split rules but nothing creates such rules yet. It's safe to leave the field absent in the dashboard if Base44 doesn't support arrays-of-objects — the auto-coder gracefully falls back to the flat `expense_category_id` + `default_allocation_percentage` path. Document in your verification report whether you added the field or skipped it.

3. **Defaults:** if Base44 doesn't let you set a default value at the schema level, that's fine. The frontend forms in `VendorRules.jsx` and `ExpenseCoding.jsx` set defaults explicitly on create.

4. **Type mapping:** the JSONC uses JSON Schema types (`"string"`, `"number"`, `"boolean"`, `"array"`, `"object"`). Base44's dashboard likely uses display names like `Text`, `Number`, `Boolean`, `List`, `Object`. Use the closest equivalent. If unsure, choose `String` for any text-shaped field — Base44 doesn't enforce subtype semantics like email/url/uuid for `llc_id` or `expense_category_id`.

5. **Rollback:** if anything goes wrong, you can rebuild the schema from the JSONC source (it's the canonical reference). There's no automated rollback in Base44 — recovery means another manual pass through this runbook.

---

## E. After completion — post on the PR

When this runbook completes and §C verification passes, post a comment on PR #89 (the FU-23 diagnosis PR) with:

```
Dashboard sync complete for VendorRule, verified [today's date].

Checklist:
- [x] C.1 — app loads, no console errors
- [x] C.2 — new-shape create succeeds
- [x] C.3 — old-shape create fails with expected error
- [x] C.4 — auto-coder runs on matching vendor name

Notes (if any):
- (e.g. `allocation_rules` skipped per §D note 2; auto-coder multi-split path remains unused.)
```

This closes Priority 1 of the FU-23 thread. After this is posted, we move to Priority 2 (comprehensive entity-drift audit).
