# The `returned` state on the caregiver timesheet link

`fetch` on `timesheet-portal` returns **eight** states. `returned` is the newest
and the only one a page written against the original seven will get wrong:

| state | page shows |
|---|---|
| `open` | the signable form |
| **`returned`** | **the signable form + a "sent back for a correction" notice** |
| `submitted` | "we have it" / receipt |
| `absent` | "you told us you couldn't work this shift" |
| `period_locked` | payroll closed — the office has to fix it |
| `expired` | ask for a new link |
| `not_yet` | link isn't live yet |
| `before_shift_end` | come back after the shift ends |

A `returned` timecard is one a reviewer **rejected with a comment**. The office
emailed the caregiver "your <doc> was returned … please correct it and resubmit
it" (`src/lib/timecardReject.js`) with a button straight to this page. This state
is the other half of that email. It is a **working, signable state** — not an
error, not a dead end.

This repo owns the **backend**
(`supabase/functions/timesheet-portal/index.ts`). The portal **page** is a
separate deployment; render it there against the contract below.

## What `fetch` gives you

```jsonc
{
  "ok": true,
  "state": "returned",
  "can_sign": true,                    // same as "open" — this form submits
  "rejection_note": "Hi Sera, if you can redo your breaks and follow the sample please",
  "rejected_at_label": "Jul 30, 2026, 4:12 PM",
  "doc_noun": "Time Log",              // this LLC's word for the document
  "returned_notice": {                 // page copy, resolved off doc_noun
    "heading":      "Your Time Log was sent back for a correction",
    "note_label":   "The office wrote:",
    "instruction":  "Please update your entry below, then send your Time Log back to us.",
    "submit_label": "Resubmit my Time Log"
  },
  "sheet": {
    /* …everything the open-state form already binds to… */
    "doc_noun": "Time Log",
    "returned": true,
    "rejection_note": "…", "rejected_at_label": "…", "returned_notice": { … },

    // ⚠️ ON A RETURNED CARD THESE ARE THE CAREGIVER'S OWN PREVIOUS ENTRY,
    //    not the schedule. They are correcting what they wrote.
    "shift_start_input": "2026-07-29T06:00",
    "shift_end_input":   "2026-07-29T18:00",
    "breaks": [{ "out": "11:15", "in": "12:00" }],

    // The rest of their previous entry, for the fields below the times.
    "prior_signature_name": "Sera Adams",
    "prior_caregiver_note": "…",
    "prior_sleep_disclosure_ok": true,
    "prior_sleep_disclosure_reason": null,
    "prior_sleep_reported_to": null
  },
  "prefill": { /* the same previous entry, unflattened */ }
}
```

`returned_notice` and `doc_noun` appear at **both** the top level and inside
`sheet` (same as `rejection_note` already does) — bind from whichever the page
already reads. Both are `null`/absent in the other seven states.

Everything else is unchanged: **same endpoint, same `action: "submit"`, same
payload shape, same validation.** The server `UPDATE`s the rejected row instead
of inserting a second one, and flips it back to `pending`, which re-locks the
link on the next fetch. One rejection buys exactly one correction.

## Rendering it

### 1. Treat `returned` exactly like `open`

Wherever the page branches on state, `returned` joins `open`:

```js
const SIGNABLE = new Set(["open", "returned"]);   // was: state === "open"
if (SIGNABLE.has(data.state)) renderForm(data);
```

Same form, same fields, same client-side validation, same submit call. Do not
gate it behind expiry — `returned` is the one state link expiry deliberately
does not close (rejections land days after the shift, so `valid_until` has
almost always passed).

### 2. The notice, above the form

Warm, unmissable, and **not** an error. The site's palette is the LLC's own
`sheet.brand` (`color` — deep green ink, `button`, `font`); the notice card sits
on parchment with a brand-coloured rule down its left edge. No red, no ⚠️, no
"rejected".

```html
<section class="returned-notice" role="status" aria-live="polite">
  <p class="returned-eyebrow"></p>   <!-- "Returned Jul 30, 2026, 4:12 PM" -->
  <h2 class="returned-heading"></h2> <!-- returned_notice.heading -->
  <p class="returned-note-label"></p><!-- returned_notice.note_label -->
  <blockquote class="returned-note"></blockquote> <!-- rejection_note, VERBATIM -->
  <p class="returned-instruction"></p><!-- returned_notice.instruction -->
</section>
```

```css
.returned-notice {
  margin: 0 0 24px;
  padding: 18px 20px;
  background: #FBF7EE;                        /* parchment, not alarm */
  border: 1px solid #E7DFCE;
  border-left: 5px solid var(--brand-color);  /* sheet.brand.color */
  border-radius: 12px;
  font-family: var(--brand-font);             /* sheet.brand.font */
}
.returned-eyebrow {
  margin: 0 0 6px;
  font-size: 12px; letter-spacing: .08em; text-transform: uppercase;
  color: #7A6E58;
}
.returned-heading {
  margin: 0 0 14px;
  font-size: 20px; line-height: 1.3; font-weight: 700;
  color: var(--brand-color);
}
.returned-note-label {
  margin: 0 0 6px;
  font-size: 13px; font-weight: 700; color: #5B5344;
}
.returned-note {                              /* the whole point of the screen */
  margin: 0 0 14px; padding: 12px 14px;
  background: #FFFFFF;
  border: 1px solid #EDE5D6; border-radius: 10px;
  font-size: 16px; line-height: 1.5; color: #2E2A22;
  white-space: pre-wrap;                      /* keep their line breaks */
  overflow-wrap: break-word;                  /* never clip, never scroll away */
}
.returned-instruction { margin: 0; font-size: 15px; line-height: 1.5; color: #4A4436; }

@media (max-width: 420px) {                   /* this is read on a phone */
  .returned-notice { padding: 16px; border-radius: 10px; }
  .returned-heading { font-size: 18px; }
}
```

```js
function renderReturnedNotice(data) {
  const el = document.querySelector(".returned-notice");
  if (data.state !== "returned") { el.hidden = true; return; }
  const copy = data.returned_notice ?? data.sheet.returned_notice ?? {};
  const note = data.rejection_note ?? data.sheet.rejection_note ?? "";

  el.hidden = false;
  el.querySelector(".returned-eyebrow").textContent =
    data.rejected_at_label ? `Returned ${data.rejected_at_label}` : "Returned";
  el.querySelector(".returned-heading").textContent = copy.heading ?? "";
  el.querySelector(".returned-note-label").textContent = copy.note_label ?? "";
  // textContent, NEVER innerHTML — this is free text a reviewer typed.
  // Show it whole: no truncation, no clamp, no "show more".
  el.querySelector(".returned-note").textContent = note;
  el.querySelector(".returned-note").hidden = !note.trim();
  el.querySelector(".returned-instruction").textContent = copy.instruction ?? "";
}
```

If `rejection_note` is ever empty (it is required at rejection time, so this is
belt-and-braces), hide the quote block only — the heading and instruction still
tell the caregiver why they're here.

### 3. Prefill from their own entry

The form binds to the same fields it always did; on a returned card they simply
arrive carrying the previous submission. The two below the times need wiring:

| field | value |
|---|---|
| shift start | `sheet.shift_start_input` |
| shift end | `sheet.shift_end_input` |
| breaks | `sheet.breaks` |
| signature | `sheet.prior_signature_name` |
| note to office | `sheet.prior_caregiver_note` |
| sleep disclosure ok | `sheet.prior_sleep_disclosure_ok` |
| sleep reason / reported to | `sheet.prior_sleep_disclosure_reason` / `sheet.prior_sleep_reported_to` |

They are **editing**, not retyping. The certification checkbox is the one thing
that stays unchecked — it is a fresh attestation each time.

### 4. The submit button

```js
btn.textContent = data.state === "returned"
  ? (data.returned_notice?.submit_label ?? `Resubmit my ${data.doc_noun}`)
  : FIRST_TIME_LABEL;   // unchanged
```

Never hardcode the word "timesheet" in any of this. Caregivers are 1099
contractors and each LLC names the document itself — "Service Log", "Time Log",
"Work Summary Report". `doc_noun` and `returned_notice` are already resolved
server-side for exactly this reason; `"Timesheet"` only ever appears when an
LLC's own `doc_noun` is blank.

## Don't

- Don't change the endpoint, the action names, or the submit payload shape.
- Don't treat `returned` as an error state, a toast, or a dead end.
- Don't truncate, clamp, collapse, or `innerHTML` the `rejection_note`.
- Don't use red / destructive styling, an alert icon, or the word "rejected".
- Don't touch how the other seven states behave.
- Don't reset the form to the schedule — that throws away their correction.

## Test checklist

- [ ] Reject a timecard with a comment → the emailed button opens the page and it
      shows the form, not "already submitted".
- [ ] The reviewer's comment appears **verbatim and in full**, including line
      breaks and a long (>300 char) note, at 360px wide.
- [ ] Times and breaks are prefilled with what the caregiver submitted, **not**
      the scheduled shift.
- [ ] Signature, note, and sleep-disclosure fields carry their previous answers;
      the certification checkbox is unchecked.
- [ ] Submit button reads "Resubmit my <doc_noun>", using the LLC's own noun.
- [ ] Submitting succeeds, the card returns to `pending`, and re-opening the link
      now shows `submitted` (one rejection = one correction).
- [ ] A rejected card in a **locked pay period** still shows `period_locked`, and
      a **revoked** link still shows `invalid_link`.
- [ ] The word "timesheet" appears nowhere for an LLC whose `doc_noun` isn't
      "Timesheet".
- [ ] The other seven states render exactly as before.

## Deploy checklist

1. Deploy `timesheet-portal` (adds `doc_noun` + `returned_notice` to the `fetch`
   payload; no schema change, no behaviour change to the other states).
2. Ship the page changes above to the portal front-end.

Step 1 is backward-compatible on its own — the current page just ignores the two
new fields. Step 2 without step 1 leaves the page with no noun and no copy.
