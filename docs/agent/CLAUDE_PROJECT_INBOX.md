# Claude Project Inbox — persistent storage (Phase 2)

This adds an administrator-only, **manual** project inbox to the existing AI Developer page. The imported Chat Tracker `chats` collection stays hosted within the existing Claude Artifact; no attempt is made to scrape Claude sessions or obtain Claude credentials.

## Owner workflow
1. Export the supported JSON from the upgraded Claude Chat Tracker Artifact (export code is a separate copy and must be installed in Claude by the owner).
2. Open **System → AI Developer** in Sacramento Care Hub.
3. Import the JSON, review and select projects; **Save selected to CRM inbox** requires explicit confirmation after checking for resident details, financial information, secrets, and other private content.
4. Saved projects persist across refreshes. Importing an existing source ID updates its summary rather than creating a duplicate. Saved rows appear in **Saved Claude project inbox**.
5. **Prepare assignment** fills the existing editable AI Developer job form; a separate explicit submission is required. Existing worker approvals remain unchanged.

## Data and permissions
- One table: `public.ai_developer_project_intake`; unique `(source,source_id)`.
- RLS: only active platform admins using existing `ai_developer_is_admin()` can read, insert, or update. `anon` has no grants. `authenticated` gets SELECT and INSERT plus column-restricted UPDATE for source summaries. No DELETE; source identity, ownership attribution, and authorization flags cannot be updated by browser role.
- `requires_human_triage` must be TRUE; `approved_for_implementation` must be FALSE by column checks. No AI Developer worker reads this table as an executable queue.
- Timestamp set by an invoker trigger; the project source is the Artifact's internal row ID, not a resident identifier.
- The browser sends data only after confirmation, directly to Supabase under its own authenticated CRM session. No service-role token or Claude credentials are sent to the Artifact.
- `source_url` is validated by the existing client normalizer and a server-side constraint.
- No resident, billing, payment, ticket, or staff tables are altered. No production writes are made by this PR before approval/merge.

## Risks and acceptance tests
- Import contains conversational notes, not verified instructions. User must review and scrub sensitive content. A future server-side redaction/scanning step is required before fully unattended sync.
- Browser inserts use a bounded record-by-record workflow (maximum 500 records, 2 MB file) rather than a broad privileged bulk import; partial errors are clearly reported and retries are stable.
- Verify SQL migration application, authenticated admin read/insert/update, repeated import updates same ID, non-admin/anon denial, immutable source and permission columns, and that **no engineering job appears automatically**.
- Run `npx vitest run src/lib/__tests__/claudeChatTrackerIntake.test.js`, frontend build and migration validation CI.

## What this phase intentionally does not deliver
No autonomous two-way synchronization with the Claude Artifact, no ticket linkage, no full chat transcript access, no automatic project classification/dispatch, no worker activation. Those need a separately designed secure sync endpoint and a supported Claude Artifact outbound/authenticated mechanism.
