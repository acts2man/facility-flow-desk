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
| plaintext | Abounding Peace | Service Log |
| letterhead | Abundant Peace | Service Record |
| table | Golden Heritage Senior Care | Work Summary Report |
| memo | Golden Legacy Elderly Care | Service Document |
| minimal | Golden Residence Senior Care | Activity Log |
| banner | Legacy Lane Senior Living | Work Log |
| split | Legacy Senior Care | Project Time |
| checklist | Love and Serenity | Task Completion |
| card | Loving Legacy Senior Care | Hours Report |
| receipt | Sacramento Senior Living | Time Log |
| tiles | Villa Natomas Elderly Care | Billing Hours |
| letter | Vita Bella Elderly Care | Contractor Activity |

The sample content (name, facility, shift, breaks, signature) is fake. Regenerate
with:

```
node --experimental-strip-types scripts/render-caregiver-email-previews.ts
```

That script also asserts the twelve link layouts and twelve receipt layouts each
have distinct DOM skeletons, that the word "timesheet" never appears in any
caregiver-facing output, and that no raw `{placeholder}` survives.
