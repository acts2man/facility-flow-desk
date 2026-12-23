# IRIS 1099 upload format: what is known, what is not

Written 2026-12-24 for the 1099 Filing page (`/form-1099-filing`).

## Plain statement first

**The official IRIS CSV template could not be reached.** The session that built this page could not open any `irs.gov`
address (the network settings refused the host), so no IRS document was read directly. Everything below comes from
search-result summaries of IRS pages, and from third-party guides where it says so. The column list in
`src/lib/form1099Filing.js` (`IRIS_COLUMNS`) is **not** the official template header row, and
`IRIS_TEMPLATE_VERIFIED` is `false` in the code. The page says so next to the export button.

Before the first upload, someone with an IRIS login must:

1. Download the current 1099-NEC (and, if any rent payments, 1099-MISC) CSV template from the IRIS Taxpayer Portal.
2. Copy each column of the CRM's file into the matching column of that template.
3. Upload the official template, not the CRM file.
4. Then compare the template's headers with `IRIS_COLUMNS` and, if they can be matched exactly, change the code to
   write the official header and set `IRIS_TEMPLATE_VERIFIED = true`.

To let a later session read the official documents, allow `www.irs.gov` in the session's network settings.

## Facts found (with sources)

| Topic | Finding | Source |
|---|---|---|
| Where the template comes from | Only inside the IRIS Taxpayer Portal: "Upload CSV with Form Data" on the IRIS dashboard. Only IRS-provided templates are accepted. | IRS IRIS FAQs, https://www.irs.gov/pub/irs-efile/info-returns-intake-system-faqs.pdf ; Pub 5719, https://www.irs.gov/pub/irs-pdf/p5719.pdf |
| Headers | Must match the template exactly; do not add, remove or rename columns. | Same; IRIS 101 Q&A, https://www.irs.gov/pub/irs-efile/irs-101-q-and-a-08052025.pdf |
| Records per file | Up to 100 records per CSV upload (Pub 5719, revision 10-2026). An earlier IRS working-group slide said this would rise to 250 from tax year 2025 / processing year 2026. **The two disagree**; the code uses 100, which satisfies both. Number of files is not limited. | Pub 5719 (above); IRIS working group 2025-04-09, https://www.irs.gov/pub/irs-efile/iris-working-group-meeting-04092025.pdf ; 2025-08-20, https://www.irs.gov/pub/irs-efile/iris-working-group-meeting-08202025.pdf |
| Encoding | CSV UTF-8. Extra spaces and commas inside values cause rejections. | Pub 5717 (named in the summaries; not read) and the IRIS FAQs |
| Corrections | Made in the portal ("Make a Correction"), not by re-uploading. | IRIS FAQs |
| TIN format | Nine digits. The CRM writes digits only, no dashes. **Whether the template expects dashes was not confirmed.** | Third-party: https://www.irsiris.com/guides/iris-csv-template-checklist/ |
| ZIP | 5 or 9 digits. The CRM writes digits only. | Third-party: same |
| Template size | Reported as 54 columns for 1099-NEC (about 14 required) and 64 for 1099-MISC. **Unverified.** | Third-party: https://www.tincompliance.com/iris/csv-templates/ , https://www.taxformhero.com/blogs/1099-import-csv-template |
| Formatting guide | The IRS publishes "TY2025 Template Formatting Guidelines" as a zip (updated 2026-01-14) at `irs.gov/pub/irs-efile/ty2025-template-formatting-guidelines.zip`. Not downloaded. | Search summary of irs.gov |
| 2026 form changes | The 2026 1099-NEC adds boxes for tips and overtime (box 1 may be renumbered 1a). **Check the 2026 template for the box 1 column name.** | Instructions for Forms 1099-MISC and 1099-NEC (Rev. December 2026), https://www.irs.gov/pub/irs-prior/i1099mec--2026.pdf |
| Name and address | The CRM strips characters other than letters, digits, spaces, `&` and `-` from names, and commas and quotes from addresses. This follows the older IRS name-line convention; **not confirmed for IRIS.** | IRS 1099 general instructions convention; unverified for IRIS |

## Reporting floor

- **$600** for payments made through 2025; **$2,000** for payments made in 2026 (P.L. 119-21 raised the 1099-NEC /
  1099-MISC floor). After 2026 the floor is adjusted for inflation.
  Sources: https://www.irs.gov/businesses/small-businesses-self-employed/am-i-required-to-file-a-form-1099-or-other-information-return ,
  Instructions for Forms 1099-MISC and 1099-NEC (Rev. December 2026), https://www.irs.gov/pub/irs-prior/i1099mec--2026.pdf .
- A search summary of Pub 15 (2027) indicated $2,100 for 2027; not read directly. `public.form_1099_threshold()`
  returns $2,000 for every year from 2026, so **it must be updated before 2027 payments are filed.** Until then the
  1099 Filing page treats 2027 on as having no floor: it blocks those years on screen, `form_1099_filing_rows` returns
  no threshold, and `form_1099_iris_export` refuses them (`threshold_not_set`).
- Each paying company files its own forms, so the 1099 Filing page applies the floor to what each company paid.

## What the CRM file contains

One file per company, per form type, at most 100 records each, header row on every file, CRLF line ends, columns in
the order of `IRIS_COLUMNS`. Account number is left blank. Box 4 (federal income tax withheld) is always 0.00: the CRM
records no backup withholding. Recipients with no TIN, an unreadable stored TIN, no TIN type, or an incomplete or malformed address (ZIP not 5
digits or ZIP+4, state not two letters) are left out and listed on screen.
