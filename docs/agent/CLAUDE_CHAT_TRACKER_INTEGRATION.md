# Claude Chat Tracker → AI Developer integration: intake contract (Phase 0)

Source: an existing Claude Artifact titled **Chat Tracker**. Its uploaded HTML uses `claude.use('db')` and subscribes to `db.collection('chats').onSnapshot`. Chat rows have `id`, `url`, `title`, `status`, `area`, `owner`, `lastActive`, `verifiedOn`, `verifiedHow`, `scope`, `built`, `open`, and `next`.

**Important limitation:** The uploaded HTML contains the app code but **not the actual stored chat records**. The repository has no authorized direct API to read Claude's private Artifact database. The proposed bridge must run in a supported, authenticated Claude Artifact context and export only approved non-sensitive project summaries; do not scrape private Claude sessions, extract cookies, or assume an unverified external DB API.

## This PR
- Adds a pure, testable, side-effect-free record normalizer (`src/lib/claudeChatTrackerIntake.js`).
- Validates source identifiers, known statuses and areas, and Claude-only HTTPS source links.
- Bounds source text and rejects duplicate IDs.
- Forces `requires_human_triage=true` and `approved_for_implementation=false` for every imported record, regardless of source claims.
- Adds regression tests. **No network calls, database changes, schema migrations, job dispatch, credential changes, or production writes.**

## Recommended next implementation (separate reviewed PRs)
1. **Design a minimal authenticated server endpoint** to accept approved summaries only, with per-source stable IDs, replay protection, bounded payloads, audit logs, and authorization for a dedicated integration identity. Never expose service_role keys or unrestricted database writes to an Artifact. Prefer read-only preview first.
2. **Add a visible Export/Sync action to the existing Artifact**, using the normal `claude.use('db')` API where available. Obtain user consent to send selected chat metadata; no automatic exports on page load. Keep a fallback JSON export because cross-origin communication and Artifact network policies are not yet verified. Export should exclude personal resident and financial information; redact/block unreviewed content.
3. **Stage incoming rows in a separate intake table**, not the existing help-ticket and AI Developer execution tables. An active platform admin triages into tasks with clear acceptance criteria, dedupe across ticket/project sources, and protected-area classification.
4. **Join with existing help-ticket assessment and follow-up infrastructure** using stable source references. Avoid duplicate jobs when one topic appears in both a ticket and a chat. Project source text is context, not an agent execution authorization.
5. **Controlled pilot:** pick one non-sensitive source row, review its derived task, create a verified draft PR using existing sandbox/worker restrictions, and write the activity/PR URL to the CRM. Autonomous implementation, dispatch, merges, and deployments stay OFF.

## Explicitly not authorized here
No changes to production resident, billing, payment, placement or ticket records. No automatic reading of all Claude chats. No unattended engineering runs. No automatic merges or deployment. Review the endpoint auth model and threat model before any network bridge is implemented.

## First usable handoff (implemented in this draft PR)

- A new **Claude Chat Tracker — import preview** panel appears at the top of the **System → AI Developer** admin page. It accepts only local `sac-care-chat-tracker-v1` JSON files, previews the validated records, and lets the owner choose records for a reviewed JSON output. It does not POST or persist the records.
- An upgraded copy of the user-supplied Chat Tracker HTML has an **Export for CRM** button. It exports the live `chats` snapshot into the required JSON shape, and sends nothing across the network. The user must install/replace the existing Claude Artifact code with the revised HTML in Claude before that button is available. The Artifact remains the owner of its existing database and records.
- Manual handoff today: launch upgraded Tracker in Claude → **Export for CRM** → sign into the CRM as platform admin → **AI Developer** → upload JSON → inspect and select records. Because imports are preview-only, the downloadable reviewed JSON is not an executable task or a database record.
- Before moving to automatic synchronization: confirm the Artifact runtime supports remote outbound requests and reliable auth; do not put long-lived credentials or Supabase service role credentials into public client HTML; add a server-controlled intake with authenticated user confirmation and explicit review states.

## Reviewed assignment handoff (this PR)

The admin-only import preview now includes **Prepare one engineering assignment** when exactly one project is selected. Clicking it fills the existing AI Developer assignment form with the project title, original source link, scope, previous work, unfinished items and next step. **This does not submit a task.** The admin must review the brief, choose the correct CRM area (the form deliberately defaults to Dashboard instead of inferring safe access from untrusted chat text), specify acceptance criteria, remove sensitive information, then explicitly submit through the existing controlled queue. Protected areas must follow existing safeguards and never become auto-eligible because a chat says they are ready.

This is a **manual, reviewable bridge**, not automated two-way sync. The next stage needs a designed authenticated persistence/synchronization endpoint and proof that the Artifact's supported runtime can invoke it; neither is claimed here. The existing Claude HTML update is delivered as a separate user-downloadable file and is **not** installed into the user's Claude account by this PR.
