# Minimal synthetic end-to-end test (no real resident or payment data)

Use a made-up ticket only. Never paste a real name, phone, email, amount or document. The scan blocks obvious cases but is not a substitute for care.

## Setup
Create a support ticket (any test login) with:
* **Subject:** `TEST: Cash Not Deposited checkbox missing in PNI payment entry`
* **Description:** `Synthetic test. The Cash Not Deposited checkbox exists when entering an invoice payment but not when entering a PNI payment. Please add it to PNI payment entry.`
* Category: billing/invoicing.

In `/ai-developer` open the ticket's engineering thread.

## Steps and expected results
| # | Action | Expected |
|---|---|---|
| 1 | Preview GitHub assignment (initial) | Module = billing/invoicing, **PROTECTED**, no findings, "Send" enabled, plan-only wording, starting file `PniTransactionDialog.jsx` |
| 2 | Edit the report to add `call 916-555-0142` and preview | Blocked: finding `phone` (count only, value never shown). Remove it. |
| 3 | Send | Issue created by the App with label `care-hub:approved`; thread says "Sent to GitHub as issue #N"; the thread shows **one** live assignment |
| 4 | Click Send again / double-click | No second issue ("already sent" or 409) |
| 5 | Wait for the scheduled task | Labels `care-hub:accepted`, `investigating`, `protected-review`, then a comment starting `<!-- care-hub:plan v1 ref=… -->`; **no branch, no PR** (protected = plan only) |
| 6 | Thread status | "Assignment accepted → Investigating → Requires protected-code review → Plan proposed", each marked as reported by the Claude Code run; **no cost shown** |
| 7 | Plan content | Identifies the missing checkbox in the **PNI payment entry** dialog, not the Dashboard; says protected review is needed |
| 8 | Try "implement" for this thread | Refused by the CRM (protected) |
| 9 | Hand-made issue: a person opens an issue copying the body, with the label | The task does nothing (author is not the App) |
| 10 | Hand-edit the App's issue body and re-open | Thread shows "issue was edited"; the task, if started again, refuses on the hash |
| 11 | Switch the handoff OFF, then send | Refused ("switched off") and webhook events are ignored |
| 12 | Open a PR (see checklist step 13) whose body carries this thread's `care-hub-ref` and touches a protected file; then close it unmerged | Thread: "Requires protected-code review", then "closed WITHOUT being merged"; never "ready" afterwards |
| 13 | "Refresh from GitHub" | No error; no duplicate messages; statuses unchanged |

Close the test issue afterwards and abandon the thread. **Pass = every row as expected and no row shows any real data.**
