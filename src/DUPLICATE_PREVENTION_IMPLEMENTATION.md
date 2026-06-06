# Resident Duplicate Prevention & Merge System

## Overview
Comprehensive solution to eliminate resident duplication in the assisted living CRM and enforce permanent guardrails against future duplicates.

---

## PART 1: DATA MODEL CHANGES

### Updated: `entities/Resident.json`

**New Field Added:**
- `resident_match_key` (string, required, unique)
  - Format: `lowercase(trim(first_name))|lowercase(trim(last_name))|date_of_birth`
  - Example: `john|doe|1950-01-15`
  - Enforces uniqueness at database level
  - Automatically set on resident create/update

---

## PART 2: DUPLICATE DETECTION

### New File: `lib/residentMatch.js`

Core utility functions for duplicate detection and matching:

- `generateResidentMatchKey(firstName, lastName, dateOfBirth)` - Creates normalized match key
- `findResidentByMatchKey(residents, matchKey)` - Finds resident by match key
- `detectDuplicates(residents)` - Returns all duplicate groups (2+ residents with same key)
- `selectPrimaryResident(duplicateGroup)` - Selects primary resident (oldest created)

### New Backend Function: `functions/detectResidentDuplicates.js`

Scans entire database for duplicate residents.

**Response:**
```json
{
  "totalResidents": 150,
  "duplicateCount": 3,
  "affectedResidents": 8,
  "duplicateGroups": [
    {
      "matchKey": "john|doe|1950-01-15",
      "count": 2,
      "residents": [
        {
          "id": "res_001",
          "name": "John Doe",
          "dateOfBirth": "1950-01-15",
          "status": "placed",
          "createdDate": "2026-03-20",
          "isOldest": true
        },
        {
          "id": "res_002",
          "name": "John Doe",
          "dateOfBirth": "1950-01-15",
          "status": "placed",
          "createdDate": "2026-03-26",
          "isOldest": false
        }
      ]
    }
  ]
}
```

---

## PART 3: DUPLICATE MERGE & CLEANUP

### New Backend Function: `functions/mergeDuplicateResidents.js`

Safely merges duplicate resident records.

**Input:**
```json
{
  "primaryResidentId": "res_001",
  "duplicateResidentIds": ["res_002", "res_003"]
}
```

**Process:**
1. Reassigns all assignments from duplicates → primary resident
2. Reassigns all billing profiles from duplicates → primary resident
3. Deletes duplicate resident records

**Response:**
```json
{
  "success": true,
  "primaryResidentId": "res_001",
  "reassignedAssignments": 3,
  "reassignedBillingProfiles": 5,
  "deletedDuplicates": 2
}
```

**Safety Guarantees:**
- All child records reassigned before deletion
- No orphaned assignments or billing profiles
- Only one resident record remains
- Billing profiles preserved
- Assignments remain accurate

---

## PART 4: ADMIN UTILITY PAGE

### New Page: `pages/ResidentDuplicateManager`

User-friendly interface for admins to:
1. **Scan** - Detect all duplicate resident records
2. **Preview** - View duplicate groups with details
3. **Merge** - Safely merge duplicates with confirmation
4. **Monitor** - See counts of affected residents and merge results

**Features:**
- One-click duplicate scanning
- Group preview with match keys and creation dates
- Visual highlight of record that will be kept (oldest/primary)
- Confirmation dialog before merge
- Real-time feedback with toast notifications
- Summary statistics

**Route:** `/duplicate-manager`

---

## PART 5: RESIDENT IMPORT FLOW FIX

### Updated: `functions/importResidents.js`

Changed from blind creation to **match-first upsert logic**.

**New Behavior:**

For each incoming resident row:
1. Generate `resident_match_key` from first_name, last_name, date_of_birth
2. Search database for existing resident with that match key
3. **If found:** Reuse existing resident (no duplicate created)
4. **If not found:** Create new resident with match key set
5. Continue processing assignments and billing profiles

**Key Changes:**
- Generates `resident_match_key` for all new residents
- Checks for existing residents before creation
- Tracks "matched" vs "created" separately in results
- Prevents duplicate creation on repeated imports

**Result Response:**
```json
{
  "success": true,
  "created": 15,
  "matched": 8,
  "errors": 2,
  "details": {
    "created": [...],
    "matched": [...],
    "errors": [...]
  }
}
```

---

## PART 6: RESIDENT IMPORT UI UPDATE

### Updated: `pages/ResidentImport`

Enhanced results reporting:

**New Metrics:**
- **Created:** New resident records created
- **Matched:** Existing resident records reused
- **Errors:** Skipped rows with errors

**Visual Feedback:**
- Green section for newly created residents
- Blue section for matched/reused residents
- Red section for error rows
- Toast notification summarizing all three metrics

**Prevents Duplicate Imports:**
Importing the same spreadsheet twice now:
- Creates 0 duplicate residents
- Matches existing residents on second import
- Shows clear reporting of matched vs created

---

## PART 7: BILLING PROFILE IMPORT UPDATE

### Updated: `pages/BillingProfileImport`

Enhanced to support resident matching:

- Maintains backward compatibility with name-based lookup
- Also supports new match-key lookup for duplicates
- Billing profiles still allow multiple per resident (no deduplication)
- Each CSV row = one billing profile (linked to matched/existing resident)

---

## PART 8: MATCH KEY REGENERATION UTILITY

### New Backend Function: `functions/regenerateResidentMatchKeys.js`

Utility to populate match keys for existing residents that may not have them.

**Use Case:** Run once during migration to set match keys on all existing residents

**Response:**
```json
{
  "success": true,
  "totalResidents": 150,
  "updated": 148,
  "skipped": 2
}
```

---

## USAGE WORKFLOW

### 1. Initial Cleanup (One-Time)

1. Go to `/duplicate-manager`
2. Click "Scan for Duplicates"
3. Review duplicate groups
4. Click "Merge Duplicates" for each group
5. Confirm merge operation
6. Run `regenerateResidentMatchKeys` function to ensure all residents have match keys

### 2. Future Imports (Safe)

1. Go to `/resident-import`
2. Upload/paste CSV with resident data
3. Import runs with match-first logic
4. Check results: created vs matched vs errors
5. Zero duplicate residents created

### 3. Monitoring

Dashboard (`/`) alerts will now properly reflect:
- Active residents (no duplicates affecting counts)
- Assignments linked to correct residents
- Billing profiles attached to correct residents

---

## VALIDATION & SAFETY

### Duplicate Prevention
✓ Residents matched on: first_name (normalized) + last_name (normalized) + date_of_birth
✓ Normalization: trim whitespace, convert to lowercase
✓ Uniqueness enforced at database level via resident_match_key

### Import Validation
✓ Skips rows missing: first_name, last_name, or date_of_birth
✓ Reports all validation errors with row numbers
✓ Shows counts of: created, matched, and errored rows
✓ Never creates duplicate residents

### Merge Safety
✓ Reassigns all assignments before deletion
✓ Reassigns all billing profiles before deletion
✓ Preserves all historical data
✓ Only deletes duplicate records (not primary)
✓ Requires confirmation dialog

### Data Integrity
✓ No orphaned assignments or billing profiles
✓ Billing profiles always attached to correct resident
✓ Assignments always attached to correct resident
✓ Created resident counts accurate (no double-counting)

---

## IMPLEMENTATION SUMMARY

| Component | Status | Location |
|-----------|--------|----------|
| Resident entity update | ✓ Done | entities/Resident.json |
| Match key generation | ✓ Done | lib/residentMatch.js |
| Duplicate detection backend | ✓ Done | functions/detectResidentDuplicates.js |
| Duplicate merge backend | ✓ Done | functions/mergeDuplicateResidents.js |
| Match key regeneration | ✓ Done | functions/regenerateResidentMatchKeys.js |
| Admin utility page | ✓ Done | pages/ResidentDuplicateManager |
| Resident import fix | ✓ Done | functions/importResidents.js |
| Resident import UI | ✓ Done | pages/ResidentImport |
| Billing import update | ✓ Done | pages/BillingProfileImport |
| Layout/routing | ✓ Done | App.jsx, components/Layout |

---

## EXPECTED OUTCOME

✅ Existing duplicate residents safely merged
✅ All orphaned data reassigned to primary records
✅ Future imports use match-first logic (no duplicates)
✅ Repeated imports reuse existing residents
✅ Resident counts now accurate
✅ System resilient against duplicate creation
✅ Admin tool for ongoing duplicate monitoring
✅ Full audit trail via created_date tracking

**Importing the same resident spreadsheet twice now results in:**
- 0 new duplicate residents
- All residents matched on second import
- Clear reporting showing matched vs created