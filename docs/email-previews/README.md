# Caregiver email previews

Static renders of the twelve data-driven caregiver email variants, produced by
the shared renderer in
[`supabase/functions/_shared/caregiverEmails.ts`](../../supabase/functions/_shared/caregiverEmails.ts)
— the exact code the `issue-timesheet-links` (link email) and `timesheet-portal`
(submission receipt) edge functions call.

Open **`index-link-emails.html`** and **`index-receipts.html`** to eyeball all
twelve side by side, or open an individual `link-*.html` / `receipt-*.html`.

Each file is named `link|receipt-<variant>-<llc_id>.html`. The twelve variants map
1:1 to the twelve configured `llc_sender` rows:

| Variant | LLC | doc_noun |
|---|---|---|
| plaintext | Sample Home One | Service Log |
| letterhead | Sample Home Two | Service Record |
| table | Sample Home Three | Work Summary Report |
| memo | Sample Home Four | Service Document |
| minimal | Sample Home Five | Activity Log |
| banner | Sample Home Six | Work Log |
| split | Sample Home Seven | Project Time |
| checklist | Sample Home Eight | Task Completion |
| card | Loving Sample Home Seven | Hours Report |
| receipt | Sample Home Ten | Time Log |
| tiles | Sample Home Eleven | Billing Hours |
| letter | Sample Home Twelve | Contractor Activity |

The sample content (name, facility, shift, breaks, signature) is fake. Regenerate
with:

```
node --experimental-strip-types scripts/render-caregiver-email-previews.ts
```

That script also asserts the twelve link layouts and twelve receipt layouts each
have distinct DOM skeletons, that the word "timesheet" never appears in any
caregiver-facing output, and that no raw `{placeholder}` survives.
