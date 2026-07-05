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

## Notes / known-blank tokens

- **`licensee_phone`** is always blank — `public.llc` has no phone column. If the
  agreement needs it, add a phone column to `llc` (future piece) or fill by hand.
- **`facility_city_state` / `facility_zip` / `licensee_city_state` /
  `licensee_zip`** are best-effort parsed from the single free-text
  `facility.address` / `llc.principal_address` fields. If an address doesn't
  parse cleanly, the whole address lands in the street token and the city/state
  and zip tokens are left blank (never wrong data).
- **`facility_payment_address`** = the facility's physical address on file
  (`facility.address`).
- Unresolved tokens render **blank** (docxtemplater `nullGetter`), never `{{ }}`.
