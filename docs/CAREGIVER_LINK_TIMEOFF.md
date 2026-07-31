# Caregiver time-off requests via the timesheet link

Caregivers have **no CRM login and never will**. Their entire relationship with
the system is the per-shift **timesheet link** (`{portal_base_url}/t/{token}`),
served by the **separate** portal front-end and backed by the anonymous
`timesheet-portal` edge function (`verify_jwt=false`, service role).

Time-off requests reuse that exact model: identity is the **link token**, which
the edge function resolves to a single `staff_id` (`token → timesheet_link →
staff_id`). No login, PIN, password, or email lookup.

This repo owns the **backend** (`supabase/functions/timesheet-portal/index.ts`).
The portal **page** is a separate deployment; add the UI there against the
contract below.

## New actions on `timesheet-portal`

Both are POSTed to the same endpoint the page already calls, with the caregiver's
`token` in the body. Everything is scoped to the token's `staff_id`.

### `list_time_off` — the caregiver's own requests
```jsonc
// request
{ "action": "list_time_off", "token": "<link token>" }
// response
{
  "ok": true,
  "staff_first": "Filipe",
  "scopes": ["vacation","sick","personal","bereavement","family","jury_duty","unpaid","other"],
  "requests": [
    { "id": "…", "scope": "vacation", "reason": "…", "starts_on": "2026-08-10",
      "ends_on": "2026-08-14", "note": "…", "status": "pending",
      "requested_at": "…", "requested_via": "caregiver_link",
      "decided_at": null, "decision_note": null }
  ]
}
```
Returns **only** the token-holder's requests. A token can never see another
staff member's requests. Allowed while the link exists and is not `revoked`
(so status is viewable even after the shift window closes).

### `request_time_off` — submit a new request
```jsonc
// request
{
  "action": "request_time_off",
  "token": "<link token>",
  "payload": {
    "scope": "vacation",        // must be one of the `scopes` above
    "starts_on": "2026-08-10",  // YYYY-MM-DD
    "ends_on": "2026-08-14",    // YYYY-MM-DD, >= starts_on
    "reason": "Family trip",    // optional, <=200 chars
    "note": "Back on the 15th"  // optional, <=2000 chars
  }
}
// success
{ "ok": true, "request_id": "…", "message": "Your time-off request has been sent for approval." }
```
Writes one `public.time_off` row: `status='pending'`,
`requested_via='caregiver_link'`, `requested_at=now()`, `created_by=null`
(no user account), `submit_ip` captured from `x-forwarded-for`. It lands in the
existing **PTO review queue** at `/time-off` (Pending tab) for the staff
member's Home Director / Office Manager / Executive Director.

**Error responses** (`{ ok:false, error, message? }`, non-200):
| error | status | meaning |
|---|---|---|
| `invalid_link` | 404 | token not found or revoked |
| `expired` | 409 | link past `valid_until` — request a new link |
| `not_yet` | 409 | link not valid yet |
| `bad_scope` | 400 | scope not in the allowed list |
| `dates_required` | 400 | missing/invalid `starts_on`/`ends_on` |
| `bad_range` | 400 | `ends_on` before `starts_on` |
| `rate_limited` | 429 | >3 submissions in the last minute (per staff) |
| `too_many_pending` | 429 | ≥20 outstanding pending requests (per staff) |

## Minimal client snippet (drop into the portal page)
```js
const PORTAL_FN = "https://<project>.supabase.co/functions/v1/timesheet-portal";
async function call(action, extra = {}) {
  const res = await fetch(PORTAL_FN, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SUPABASE_ANON_KEY },
    body: JSON.stringify({ action, token: TOKEN, ...extra }),
  });
  return res.json();
}
const listTimeOff   = () => call("list_time_off");
const requestTimeOff = (payload) => call("request_time_off", { payload });
```

## Deploy checklist (live changes — do deliberately)
1. Apply migration `supabase/migrations/20260727000000_time_off_submit_ip.sql`
   (adds the nullable `time_off.submit_ip` column). **Before** deploying the
   function, since `request_time_off` writes that column.
2. Deploy `timesheet-portal` (the vendored function now carries the two new
   actions plus the unchanged submit/ack/fetch flow).
3. Add the **Request Time Off** UI to the portal front-end using the contract
   above.
