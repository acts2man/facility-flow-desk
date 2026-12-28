# fill-mc-ecm-referral

Stateless PDF filler for the **MasterCare ECM Referral** document generator
(slice 1: fill + save). It takes the values the rep reviewed in
`src/components/documents/MasterCareECMReferralGenerator.jsx`, fills the blank
MasterCare ECM Referral fillable PDF (a 48-field AcroForm) with pdf-lib, flattens
it, and returns the bytes as base64. The **frontend** then durably saves the PDF
via the same path the LIC 603 generator uses (`uploadFileToSupabase` →
`resident_document`). This function never writes to the database or storage.

## Blank template location (REQUIRED — upload once)

The function loads the blank fillable PDF from Supabase Storage:

| | |
|---|---|
| **Bucket** | `document-templates` (private — same bucket the LIC 604 DOCX templates use) |
| **Path** | `mc-ecm-referral/mastercare-ecm-referral-blank.pdf` |

Upload the blank MasterCare ECM Referral fillable PDF to that path once
(Dashboard → Storage → `document-templates` → create folder `mc-ecm-referral` →
upload the file with exactly that name). Until it exists, the function returns a
clear `success:false` error naming the missing bucket/path.

Overridable without redeploy:
- Per call: `{ template_bucket, template_path }` in the request body.
- Per environment: env vars `MC_ECM_TEMPLATE_BUCKET` / `MC_ECM_TEMPLATE_PATH`.

The AcroForm field names are mangled and are defined verbatim in
`src/lib/mcReferralMapping.js` (`MC_TEXT` / `MC_CHECK`). The function is
name-agnostic: it sets whatever field names the payload carries and returns any
it can't find in `missing_fields`, so a template/field-name mismatch surfaces as
a warning instead of silently dropping values.

## Contract

Request:
```jsonc
{
  "text_fields": { "<acroFieldName>": "value", ... },
  "checkboxes":  { "<acroFieldName>": true|false, ... },
  "template_bucket": "document-templates",   // optional override
  "template_path":   "mc-ecm-referral/mastercare-ecm-referral-blank.pdf" // optional override
}
```

Response (always HTTP 200 with a `success` flag):
```jsonc
{ "success": true, "pdf_base64": "…", "mime": "application/pdf", "missing_fields": ["…"] }
{ "success": false, "error": "…" }
```

The consent Yes/No and the "attesting … validated" attestation fields
(`undefined` / `undefined_2`) are legal attestations — the generator never sends
them, so they stay blank for a human to complete on the interactive/printed PDF.

## Deploy

Supabase Dashboard → Edge Functions, or:
```
supabase functions deploy fill-mc-ecm-referral
```
`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are auto-injected into the Edge
runtime; no extra secrets are required.

## Built-in copy (2026-12-28)

If no stored template can be read, and the caller did not name its own bucket or path, the function uses the blank form kept in `blankTemplate.ts` (MasterCare ECM Referral v02_19_2024, 48 fields, sha256 in that file). A newer MasterCare form means replacing that file.
