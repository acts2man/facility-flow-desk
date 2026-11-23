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
