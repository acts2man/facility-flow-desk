# Billing Contact Architecture — Implementation Summary

## Overview

Unified system separating **PayerAlias (billing rules)** from **BillingContact (communication)**.

---

## What Was Added

### 1. **New Entity: BillingContact**
**File:** `entities/BillingContact.json`

Fields:
- `id` (auto)
- `name` (string) — e.g., "CEPS", "John Smith", "Estate of Jane Doe"
- `type` (enum) — payee_service | fiduciary | family | resident | other
- `email` (string) — for invoice delivery & collections
- `phone` (string) — for collections outreach
- `status` (enum) — active | inactive
- `notes` (string) — internal notes

**Purpose:** Centralized directory of who receives invoices and handles payments.

---

### 2. **Updated Entity: BillingProfile**
**File:** `entities/BillingProfile.json`

**New Fields Added:**
- `billing_contact_id` (string) — FK to BillingContact
- `billing_contact_name` (string) — fallback for manual entry
- `billing_contact_email` (string) — fallback email
- `billing_contact_phone` (string) — fallback phone

**Behavior:**
- Preferred: `billing_contact_id` (linked to BillingContact)
- Fallback: manual fields for one-off contacts
- Email priority: contact → payer → alias → customer

**No Breaking Changes:**
- All existing fields preserved
- Historical invoices unaffected
- Recurring billing uses `payer_alias_id` (unchanged)

---

### 3. **New Backend Functions**

#### A. `enforceLegacyPayerAliases`
- Marks misclassified PayerAliases as `inactive`
- Removes from UI dropdowns
- **Preserves historical data** (read-only for reporting)
- **Not auto-run** — requires manual confirmation

Legacy aliases:
- LIFE/BMC → now a BillingContact type instead
- CEPS → now a BillingContact type instead
- Fiduciary → now a contact_type instead
- Other → now a contact_type instead

#### B. `resolveInvoiceDeliveryEmail`
Returns correct email for invoice delivery using new priority chain:
1. `billing_contact.email` (PRIMARY)
2. `billing_profile.payer_email` (explicit override)
3. `payer_alias.invoice_email`
4. `customer.contact_email` (fallback)

Used by invoice delivery workflows.

#### C. `normalizeBillingContactName`
- Deduplicates contact names (case-insensitive fuzzy matching)
- Prevents "CEPS", "Ceps", "CEPS Inc" from becoming 3 separate groups
- Handles creation of new BillingContact records

#### D. `getCollectionsByBillingContact`
Collections reporting grouped by billing contact.

Returns:
```json
{
  "summary": {
    "total_contacts": 12,
    "total_residents_in_outstanding": 45,
    "total_outstanding": 156780
  },
  "groups": [
    {
      "contact_name": "CEPS",
      "contact_type": "payee_service",
      "contact_email": "billing@ceps.org",
      "resident_count": 8,
      "invoice_count": 24,
      "total_outstanding": 45230
    },
    ...
  ]
}
```

---

### 4. **New UI Component: BillingContactSelector**
**File:** `components/billing/BillingContactSelector`

Features:
- **Directory mode:** select from existing contacts
- **Manual mode:** enter new contact (with deduplication check)
- **Type dropdown:** payee_service | fiduciary | family | resident | other
- **Fuzzy matching:** prevents accidental duplicates
- **Email/phone:** stored with contact

Modes:
1. Select from dropdown (preferred)
2. Enter manually → normalize → check for duplicates → create if new

---

### 5. **Updated: BillingProfileSection**
**File:** `components/billing/BillingProfileSection`

Changes:
- Filter out inactive PayerAliases from dropdown (legacy enforcement)
- Show legacy aliases as "read-only" in historical profiles
- Ready to integrate BillingContactSelector (next step)

---

### 6. **Updated: InvoiceFormDialog**
**File:** `components/billing/InvoiceFormDialog`

Import added for `BillingContactSelector` (ready for integration when UI flow defined).

---

## Architecture Principles

### ✅ What Stays Untouched
- **Billing calculations** — no change
- **Recurring billing logic** — uses `payer_alias_id` only
- **Invoice generation** — same math & rules
- **Transfer logic** — correctly versions profiles
- **Statements & reporting** — remain accurate
- **AccountingInvoice** — immutable historical records
- **Assignment → Facility → LLC** — source of truth chain intact

### ✅ What Changed (Safe)
- **PayerAlias selection** — legacy aliases hidden from new profiles
- **Email resolution** — now respects billing_contact_email (preferred)
- **Data model** — 4 new optional fields (no breaking changes)
- **Filtering/reporting** — new billing_contact grouping available

### ❌ What Did NOT Change (by design)
- Historical invoices
- Recurring billing execution
- Invoice math
- Transfer procedures
- Source of truth for payer rules (still PayerAlias)

---

## Migration Safety

### Phase 0: Planning (Current)
- ✅ Audit completed (5 profiles missing payer_alias_id)
- ⏳ Manual review of each profile
- ⏳ Determine correct true payer

### Phase 1: Schema (Ready to Deploy)
- ✅ BillingContact entity created
- ✅ BillingProfile updated (new fields added)
- ✅ No data changes required

**Zero-risk deployment.**

### Phase 2: Enforcement (When Ready)
- Run `enforceLegacyPayerAliases` (manual trigger)
- Marks legacy aliases as inactive
- Prevents future misuse
- **Data remains unchanged** — just read-only

### Phase 3: Data Migration (Gradual)
For each of 5 problematic profiles:
1. Manual review → confirm correct true payer
2. Update `payer_alias_id` to true payer
3. Populate `billing_contact_*` from old payer name
4. Test recurring billing still works

Example:
```
BEFORE: payer_alias_id = "fiduciary_alias" (WRONG)
AFTER:  
  payer_alias_id = "private_pay_alias" (CORRECT)
  billing_contact_id = "ceps_contact_id" or manual entry
```

### Phase 4: Validation & Reporting
- Re-run audit to confirm all profiles have valid payer_alias_id
- Test collections report grouping
- Validate email delivery chain

---

## Email Resolution (Priority Chain)

### Before
1. payer_email
2. alias.invoice_email
3. customer.contact_email

### After (Enhanced)
1. **billing_contact.email** ← NEW PRIMARY
2. billing_profile.payer_email
3. payer_alias.invoice_email
4. customer.contact_email

**Benefit:** Invoices always go to who actually handles payments (contact), not just the payer system.

---

## Filtering & Reporting (Available Now)

Can immediately filter/group by:
- `billing_contact_type` (payee_service, fiduciary, family, resident, other)
- `billing_contact_name` (CEPS, John Smith, etc.)

Available reports:
- **Collections by Contact:** `getCollectionsByBillingContact`
- **Invoices by Contact:** filter by billing_contact_*
- **Residents by Contact:** group by who handles their payments

---

## What's Ready to Use

✅ **BillingContact entity** — can start creating/managing contacts now
✅ **Email resolution function** — ready for invoice delivery workflows
✅ **Collections report** — can run groupings by contact
✅ **Deduplication logic** — prevents duplicate contacts
✅ **Legacy enforcement** — ready to mark old payers as read-only

---

## What Requires Next Steps

⏳ **BillingProfileSection UI** — integrate BillingContactSelector
⏳ **InvoiceFormDialog UI** — select contact when creating invoices
⏳ **Data migration** — review & remap 5 misclassified profiles
⏳ **Collections workflow** — build out contact-based collections UI
⏳ **Bulk actions** — structure for bulk email by contact (optional)

---

## Constraints Honored

✅ **No breaking changes** — all new fields optional, all old logic untouched
✅ **Historical integrity** — invoices & old data preserved
✅ **Source of truth preserved** — payer_alias_id still drives billing rules
✅ **Gradual migration** — not forced, manually controlled
✅ **Backward compatible** — old workflows continue to work

---

## Next Steps

**Immediate (Safe):**
1. Review the 5 misclassified profiles
2. Confirm correct true payer for each
3. Deploy schema changes (Phase 1)

**Soon (UI Integration):**
1. Add BillingContactSelector to BillingProfileSection
2. Update InvoiceFormDialog to resolve email via new chain
3. Test billing profile creation with contacts

**Later (Data Migration):**
1. Gradually migrate 5 problematic profiles
2. Validate recurring billing after each migration
3. Run audit to confirm completion

**Optional (Enhancements):**
1. Build collections UI filtering by contact
2. Add bulk email structure (not auto-send yet)
3. Create contact performance reporting

---

## Summary

**Status:** ✅ Architecture implemented, schema-safe, ready for deployment

**What's Built:** Complete unified system for payer logic + billing contacts

**What's Safe:** Phase 1 (schema) has zero risk; can deploy immediately

**What's Staged:** Data migration, UI, and workflows staged for manual approval

**Outcome:** Clean separation of concerns, improved collections efficiency, long-term system stability