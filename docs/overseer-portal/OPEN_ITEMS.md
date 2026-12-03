# My Homes overseer portal: open items (kept by the overseer-portal session)

Logged 2026-12-02 at the owner's request. Nothing here is built; each is a decision or a later piece.

| # | Item | State |
|---|------|-------|
| O-1 | MasterCare 48-hour hold notice task (Oct 16 decision: a task at 48h, due 72h, to Desiree / Esther / Nina, nothing automatic). | NOT built. Separate from PR D (holds). |
| O-2 | **Photos & Activities** and **Meals & Diet Menus** tabs show empty for everyone today. The `activity` and `compliance_task` tables do not exist live, `uploadCareHomeActivity` has no route, the bucket `care-home-activity` is private with 0 objects, and the Meals tab has no photo code. | No work now (owner decision 2026-12-02). Logged only. |
| O-3 | To-Do and Checklist tabs read `compliance_task` (does not exist live), so they are empty. Their evidence upload goes to `care-home-files`; after PR B an overseer's upload there is refused. Unreachable today. If these tabs are ever revived, an overseer needs a different upload path. | Open. |
| O-4 | Old "Log" buttons (desktop) and "Record administration" (mobile) are hidden for every role, and the overseer MAR tab is view-only, until PR C. | Done in PR A (owner decision). |
| O-5 | Public bucket links stay as they are for now (care-home-files, communication-attachments, discharge-paperwork, resident-photos are public: anyone holding a URL can fetch it). | Open, owner decision later. |
| O-6 | Resident-document PIN lock: an overseer may be able to edit her own `resident_document` rows (type / file_url) to make a hidden file readable. Reviewer finding, unproven. | Decide after reviewer probe piece 1. |
