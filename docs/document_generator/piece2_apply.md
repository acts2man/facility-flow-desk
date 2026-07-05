# Admission Packet Generator — Piece 2 Apply Guide

**Owner-only manual steps.** Piece 2 adds the server-side LIC 604 generator: an
edge function that fills the versioned DOCX template for a resident and saves it
to their documents, plus the UI that replaces the old free-text 604 generator.
No SQL runs in this piece and the edge function is **not** auto-deployed.

Prerequisite: **Piece 1 must be fully applied** — the `document_template` table
seeded, the nine templates uploaded to the private `document-templates` bucket,
and the `lic_604` rows present for both `private_pay` and `program_funded`
(`docs/document_generator/piece1_apply.md`).

Files in this piece:

- `supabase/functions/generate-admission-document/index.ts` — the edge function
  (service role; reads the private template bucket, fills with docxtemplater,
  uploads to `resident-documents`, inserts a `resident_document` row).
- `src/components/documents/AdmissionAgreement604Generator.jsx` — the new UI.
- `src/pages/Documents.jsx` — rewired the "LIC 604 - Admission Agreement"
  generator entry to the new component (old `AdmissionAgreementGenerator.jsx`
  removed).

---

## Apply checklist

1. **Merge this PR.**
2. **Deploy the edge function** via the Supabase Dashboard → Edge Functions →
   deploy `generate-admission-document` (project **Sacramento Sc2**,
   `ntkmjjfjlipdqxkykrtw`). No new secrets are required — it uses the
   auto-injected `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. The function
   pulls `npm:docxtemplater` / `npm:pizzip` from esm.sh at deploy time (same
   pattern as `render-invoice-pdf`'s pdf-lib import).
3. **Publish the frontend** (Lovable Publish) and hard-refresh the browser so the
   new Documents page loads.
4. **Test on a real resident:** Documents → "LIC 604 - Admission Agreement" →
   search + select a resident → confirm the derived variant badge (Private Pay /
   Program-Funded) → **Generate 604** → open the generated document and confirm
   the merge fields are filled → confirm it appears on the resident's Documents
   tab with the "LIC 604A Admission Agreement" badge. Generate again for the same
   resident to confirm the **Replace?** modal appears and requires a reason.

## Notes / token mapping

- **Owner rule — licensee block mirrors facility info.** The real name of any
  licensee must NEVER appear on a generated 604. The `llc` table (which holds the
  real licensee person name) is **no longer read** by the 604 generator. The
  "Name of Licensee" sub-block is filled with the SAME facility values as the
  facility block: `licensee_name = facility_name`, `licensee_phone =
  facility_phone`, `licensee_mailing_address = facility street address`,
  `licensee_city_state` / `licensee_zip` = the same parsed facility values.
- **Internal `#NN ` prefix stripped.** `facility.name` is stored with an internal
  prefix like `#13 Golden Heritage Senior Care`; a true leading `#<digits> `
  (regex `/^#\d+\s+/`) is stripped before it fills `facility_name` **and**
  `licensee_name` (e.g. → `Golden Heritage Senior Care`). Names without the
  prefix, or containing `#` elsewhere (e.g. `Unit #5 Cottage`), are unchanged.
- **`facility.address`** (single free-text `street, city, ST zip`) is parsed
  **once** into street / city_state / zip and reused for both the `facility_*`
  and `licensee_*` tokens. If it doesn't parse cleanly, the whole address lands
  in the street token and the city/state and zip tokens are left blank (never
  wrong data).
- **`facility_payment_address`** = the facility's physical address on file
  (`facility.address`).
- Unresolved tokens render **blank** (docxtemplater `nullGetter`), never `{{ }}`.
