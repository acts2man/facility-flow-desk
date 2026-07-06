# Admission Packet Generator — Piece 2b Apply Guide

**Owner-only manual steps.** Piece 2b extends the generator from LIC 604-only to
**all five forms** plus a **Full Admissions Packet** (all five in one call), and
auto-fills **DOB + Date of Admission** on the 604. No SQL runs; the edge function
is redeployed by the owner.

Prerequisites: pieces 1 and 2 fully applied (the `document_template` table seeded
with all nine rows, the nine templates uploaded to the private
`document-templates` bucket, and the piece-2 edge function/UI merged).

Files in this piece:

- `supabase/functions/generate-admission-document/index.ts` — four new form
  handlers, packet-aware replace guard, House Rules `shared`-variant lookup, and
  the 604 DOB/admission tokens.
- `src/components/documents/AdmissionAgreement604Generator.jsx` — five form
  checkboxes + Full Admissions Packet button + per-form results + packet-aware
  replace modal.

---

## Form → template → badge mapping

| Form (`forms[]`) | `document_template.form_type` | template variant | `resident_document.document_type` (badge) |
|---|---|---|---|
| `lic_604` | `lic_604` | **derived** (private_pay / program_funded) | `lic_604a` |
| `admissions_addendum` | `admissions_addendum` | **derived** | `admission_agreement_addendum` |
| `fee_schedule` | `fee_schedule` | **derived** | `optional_fees_and_services` |
| `rate_disclosure` | `rate_disclosure` | **derived** | `rate_change_addendum` |
| `house_rules` | `house_rules` | **always `shared`** | `house_rules` |

All five badge keys already exist in `DocumentsSection.jsx` and
`ResidentDocumentsTab.jsx`, so generated docs render with their correct badges.

## Token notes

- **604 (`buildLic604Tokens`)** now also outputs `resident_dob`
  (`resident.date_of_birth`) and `admission_date` (`resident.move_in_date`),
  formatted `MM/DD/YYYY` (blank if null). **These render only if the revised 604
  templates contain `{{resident_dob}}` / `{{admission_date}}`** — see step 4.
- **The four non-604 forms** fill `{{resident_name}}`, `{{facility_name}}`
  (prefix-stripped), `{{effective_date}}` (= `move_in_date`, `MM/DD/YYYY`, blank
  if null). House Rules uses the same three.
- Licensee block on the 604 still mirrors facility info; the `llc` table is never
  read. Unresolved tokens render blank (`nullGetter`), never `{{ }}`.

## House Rules — `shared` variant (important)

House Rules has **one** template (`document_template` row `form_type='house_rules'`,
`variant='shared'`). The function looks it up by the literal `'shared'` variant,
**not** the resident's derived variant — a per-handler `variant_source: 'shared'`
drives this. Do not seed/expect a `house_rules` row under `private_pay` /
`program_funded`.

## Packet-aware replace guard

When any requested form already has a current `resident_document`, the function
returns `requires_replace_confirmation` with the full `existing_forms[]` list and
**generates nothing** until the operator confirms with a reason. On confirm it
regenerates every requested form (old rows kept; the reason is recorded in the
`document_name` of forms that had a prior version).

---

## Apply checklist

1. **Merge** this PR.
2. **Redeploy** the `generate-admission-document` edge function (owner, via the
   Supabase MCP / Dashboard — project **Sacramento Sc2** `ntkmjjfjlipdqxkykrtw`).
   No new secrets.
3. **Lovable Publish** + hard-refresh the browser for the frontend.
4. **Re-upload the two revised 604 templates** (private_pay + program_funded) to
   the `document-templates` bucket at their existing `storage_path`s — the ones
   that now contain `{{resident_dob}}` and `{{admission_date}}`. Without this the
   604 generates fine but the DOB/admission fields stay blank. (The other four
   forms' templates are unchanged.)
5. **Test the full packet on a resident:** Documents → "LIC 604 - Admission
   Agreement" → select a resident → confirm the variant badge → **Full Admissions
   Packet** → confirm five per-form results, each opening its DOCX; confirm House
   Rules generated from the shared template; confirm the 604 shows DOB + Date of
   Admission; confirm all five appear on the resident's Documents tab with the
   right badges. Re-run to confirm the **Replace?** modal lists the existing
   forms and requires a reason.
