# Admission Packet Generator — Piece 1 Apply Guide

**Owner-only manual steps.** This piece adds the versioned template schema, the
private Storage bucket, and the v1 seed for nine merge templates. Nothing here is
run automatically — the PR only lands the SQL and this guide. Apply in the order
below in the Supabase Dashboard for the production project.

Files produced by this piece:

- `supabase/migrations/20260705000000_document_template.sql` — `document_template`
  table + `set_document_template_updated_at` trigger + RLS + private
  `document-templates` bucket and its read policy.
- `supabase/seed/document_template_v1_seed.sql` — the nine v1 template rows.

---

## A. Run the migration (dry run first)

In the **Supabase SQL editor**, paste the contents of
`supabase/migrations/20260705000000_document_template.sql` and run it once wrapped
in a rolled-back transaction to confirm it applies cleanly:

```sql
begin;
-- <paste the full migration here>
rollback;
```

If that succeeds with no errors, run it for real:

```sql
begin;
-- <paste the full migration here>
commit;
```

The migration is idempotent (`create table if not exists`, `on conflict do
nothing`, `drop policy if exists` / `drop trigger if exists`), so a re-run is
safe.

## B. Confirm / create the private bucket

The migration creates the `document-templates` bucket (`public = false`) via
`insert into storage.buckets`. Verify in **Dashboard → Storage** that a
**private** bucket named `document-templates` exists. If your project blocks the
app role from writing `storage.buckets` / `storage.objects` policies from SQL,
create the bucket manually as **private** and add a `select`-for-`authenticated`
policy scoped to `bucket_id = 'document-templates'` from the Storage UI instead.

## C. Upload the nine template files

Upload each `*_TEMPLATE.docx` file to the `document-templates` bucket at these
**exact** paths (these are the `storage_path` values in the seed — the generator
resolves templates by this path, so they must match byte-for-byte, including the
`Privay_Pay` spelling used in the source filenames):

| # | storage_path |
|---|---|
| 1 | `private_pay/lic_604/v1/Privay_Pay_LIC604_TEMPLATE.docx` |
| 2 | `program_funded/lic_604/v1/Program_Funded_LIC604_TEMPLATE.docx` |
| 3 | `private_pay/admissions_addendum/v1/Privay_Pay_Admissions_Addendum_TEMPLATE.docx` |
| 4 | `program_funded/admissions_addendum/v1/Program_Funded_Admissions_Addendum_TEMPLATE.docx` |
| 5 | `private_pay/fee_schedule/v1/Privay_Pay_Fee_Schedule_TEMPLATE.docx` |
| 6 | `program_funded/fee_schedule/v1/Program_Funded_Fee_Schedule_TEMPLATE.docx` |
| 7 | `private_pay/rate_disclosure/v1/Privay_Pay_Rate_Disclosure_Change_TEMPLATE.docx` |
| 8 | `program_funded/rate_disclosure/v1/Program_Funded_Rate_Disclosure_Change_TEMPLATE.docx` |
| 9 | `shared/house_rules/v1/House_Rules_TEMPLATE.docx` |

## D. Run the seed and verify

Run `supabase/seed/document_template_v1_seed.sql` in the SQL editor. Then verify
nine current rows landed:

```sql
select form_type, variant, version, is_current, storage_path
from public.document_template
order by form_type, variant;
```

Expect nine rows, all `version = 1`, all `is_current = true`.

## E. Path-match reminder

The seed's `storage_path` values **must** match the uploaded file paths exactly.
If a file is uploaded to a different path than its seed row, the generator will
not find it. Re-check step C against the query output from step D before moving
on to piece 2.
