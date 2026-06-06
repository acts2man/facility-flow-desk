# CareHome CRM — Architecture Guardrails

> **READ THIS BEFORE ADDING ANY NEW FEATURE, QUERY, COMPONENT, OR AUTOMATION**

---

## Source-of-Truth Summary

| Concept | Authoritative Table | Never Store Elsewhere |
|---|---|---|
| Resident identity | `Resident` | Current bed, room, facility |
| Current placement | `Assignment` | Duplicated on Resident |
| Bed occupancy | `Assignment` (derived) | Do not trust `Bed.status` alone |
| Room occupancy count | `Assignment` (derived) | Do not store as a counter |
| Facility occupancy | `Assignment` (derived) | Do not store as a counter |
| Billing/payer | `BillingProfile` | Does not control occupancy |
| Assessment history | `*Assessment` tables | Does not duplicate in Lead.status |
| Pipeline stage | `Lead.status` | Do not mirror on Resident after conversion |
| Placement readiness | `WrapPacket` | Do not store as a separate flag |
| Legal entity | `LLC` | `llc_id` key used by all finance tables |
| Bank accounts | `BankAccount` | Balance is snapshot, not derived |
| Financial transactions | `BankTransaction` | Does not control placement/occupancy |
| Revenue / AR | `AccountingInvoice` | Status not duplicated in CollectionCase |
| Collection activity | `CollectionCase` + `CollectionEffort` | Does not control invoice status |

### Denormalized Convenience Fields (require sync discipline)
| Field | Lives On | Authoritative Source | Sync Via |
|---|---|---|---|
| `Resident.assigned_facility_id` | Resident | Assignment → Bed → Room → Facility | `fixResidentFacilityLinks` |
| `Resident.llc_id` | Resident | Facility.llc_id | `syncAllResidentLLCIds` |
| `Bed.status` | Bed | Active Assignment existence | `fixBedStatuses` |
| `FacilityDirectory.llc_id` | FacilityDirectory | Parent LLC.llc_id | Manual / import |

---

## Developer Checklist — Required for Every New Feature

Answer all 10 questions before writing any code:

1. **What is the source of truth for this feature?**
   - Name the exact table.

2. **Is this field stored or derived?**
   - If stored: confirm it doesn't duplicate an existing authoritative field.
   - If derived: document the derivation logic.

3. **If derived, what table and logic produce it?**
   - Write the derivation in a comment or in `lib/sourceOfTruth.js`.

4. **Could this create a second competing truth?**
   - Example red flag: storing `resident.is_placed` when placement derives from Assignment.

5. **What downstream screens need to refresh when this changes?**
   - List them. Add query invalidation or subscriptions.

6. **Can this join accidentally duplicate rows?**
   - Example: joining BillingProfile (1-to-many) into a roster without aggregation = duplicate rows.

7. **Does this introduce a status label that overlaps an existing status concept?**
   - Check `SOURCE_OF_TRUTH` in `lib/sourceOfTruth.js` before adding any new status enum.

8. **Does this require cache invalidation or recomputation?**
   - If yes, use `queryClient.invalidateQueries` or real-time subscriptions.

9. **Is there a validation rule needed to prevent bad data?**
   - Example: block creating a second active Assignment for the same resident or bed.

10. **Does this feature belong to: resident identity | placement | billing | assessment | readiness?**
    - Route it to the correct source table accordingly.

---

## Canonical Patterns

### Occupancy — always derive from assignments
```js
import { isBedOccupied, isResidentPlaced, buildRoster } from "@/lib/sourceOfTruth";

// Bed occupied?
const occupied = isBedOccupied(bed.id, assignments);

// Resident placed?
const placed = isResidentPlaced(resident.id, assignments);

// Build roster (deduplicated, one row per resident)
const rows = buildRoster(assignments, residentMap, bedMap, roomMap, facilityMap);
```

### Roster — primary driver is Assignment, not Resident.status
```js
// CORRECT
const activeAssignments = assignments.filter(a => a.status === "active");

// WRONG — do not use resident.status as the roster filter
// const placedResidents = residents.filter(r => r.status === "placed");
```

### Billing joins — never multiply roster rows
```js
// CORRECT — join billing separately, never in the roster query
const primaryBilling = billingProfiles.find(p => p.resident_id === r.id && p.status === "active");

// WRONG — do not flatMap billing into a resident list
// residents.flatMap(r => billingProfiles.filter(p => p.resident_id === r.id))
```

---

## Update Propagation — Required Invalidations

| Write Event | Must Invalidate |
|---|---|
| Assignment created/updated/ended | `assignments`, `all-beds`, `active-assignments-roster` |
| Resident updated | `residents` |
| Billing profile updated | `all-billing-profiles` |
| Assessment completed | `pre-assessment`, `inperson-assessment`, `assessment-schedules` |
| WrapPacket updated | `wrap-packet` |
| BankTransaction coded/reconciled | `bank-transactions`, `finance-dashboard` |
| Invoice created/voided/paid | `accounting-invoices`, `accounting-payments` |
| CollectionCase/Effort updated | `collection-cases`, `collection-efforts` |
| LLC created/updated | `llcs` (all finance pages re-derive from this) |
| BankAccount updated | `bank-accounts` |

---

## Architectural Red Flags

Stop and refactor if you see any of these:

- A query that joins BillingProfile into a list and shows one row per billing record
- A `resident.status === "placed"` check used as the roster filter
- A stored field like `bed.is_occupied` that isn't derived from Assignment
- Two different status systems for the same concept (e.g., "Active" vs "Placed" meaning the same thing in different places)
- A component that manually updates a mirrored field instead of invalidating the authoritative query
- A new `status` enum value that overlaps an existing one in a different table

---

## Consistency Audit

Run the consistency audit anytime from **System → Data Audit** in the sidebar.

The audit runs **18 checks** across placement, finance, and denormalized field integrity:

**Placement / Assignment (Checks 1–10)**
1. Duplicate residents (same name + DOB)
2. Multiple active assignments per resident
3. Multiple active assignments per bed (overbooking)
4. Assignments referencing missing residents or beds
5. Bed.status conflicts with Assignment truth
6. Orphan beds (missing room) or orphan rooms (missing facility)
7. Placed residents with no active billing profile
8. Assessment workflow gaps (in-person without pre-assessment)
9. Resident.status="placed" but no active assignment
10. Active assignment for terminal (discharged/deceased) resident

**Denormalized Field Sync (Checks 11–12, 18)**
11. Resident.assigned_facility_id out-of-sync with Assignment chain
12. Resident.llc_id not matching assigned Facility.llc_id
18. Terminal resident still has assigned_facility_id set

**Finance / LLC Integrity (Checks 13–17)**
13. Billing profile referencing non-existent resident
14. BankAccount referencing invalid LLC
15. BankTransactions referencing invalid LLC
16. Invoices referencing invalid LLC
17. CollectionCase referencing non-existent resident

Severity levels: `critical` | `warning` | `info`

---

## Files to Consult

- `lib/sourceOfTruth.js` — canonical source map + derivation functions
- `ARCHITECTURE.md` — this file
- `pages/SystemHealth.jsx` — existing integrity checks
- `pages/DataAudit.jsx` — consistency audit runner