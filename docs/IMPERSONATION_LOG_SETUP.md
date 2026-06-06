# ImpersonationLog Entity — Setup Runbook

The View As feature ([PR #26](https://github.com/acts2man/sacramento-senior-care-crm/pull/26)) writes an audit record per impersonation session to a Base44 entity called `ImpersonationLog`. The schema lives in this repo at `base44/entities/ImpersonationLog.jsonc`, but Base44 does not auto-create entities from the JSONC files — they only become real after a dashboard publish.

This document is the one-time setup runbook. It is referenced by `src/pages/ImpersonationAudit.jsx` (the audit page links here when it detects the entity is missing).

## Why a manual step?

The `@base44/sdk` does not expose a programmatic entity-creation API. Reviewed at the time of writing:

- `base44.entities.<Name>.create()` only inserts records — it cannot define new entities.
- `@base44/vite-plugin` does not sync `base44/entities/*.jsonc` files to the platform.
- No `entities/create` or admin endpoint is available on the SDK or `createClient()` instance.

The supported path is the Base44 dashboard.

## Until the entity is published

The backend functions degrade gracefully:

- `startImpersonation` detects the missing-entity error and returns a synthetic `log_id` (`synthetic-<uuid>`). The picker proceeds and the impersonator can browse the CRM as the target user as normal.
- `stopImpersonation` and `logImpersonationPageView` short-circuit when they see a synthetic id, returning `{ ok: true, synthetic: true }`.
- `/admin/impersonation-audit` shows a friendly notice pointing here instead of a red error.

The only thing that doesn't work is the audit history. Read-only enforcement, the picker, the sidebar indicator, and exit-view-as all function normally.

## How to publish the entity

1. Open the Base44 dashboard for app `69c4c32065e536b51efb03db`.
2. Go to **Data** → **Entities** → **+ New Entity**.
3. Set the entity name exactly to **`ImpersonationLog`** (case-sensitive — the function code calls `base44.entities.ImpersonationLog.create(...)`).
4. Add the fields below. Field names are case-sensitive and must match exactly.

| Field name          | Type       | Required | Notes                                                        |
| ------------------- | ---------- | -------- | ------------------------------------------------------------ |
| `impersonator_id`   | String     | Yes      | FK to `User.id` of the actual logged-in user                 |
| `impersonator_name` | String     | Yes      | Display name snapshot at session start                       |
| `target_id`         | String     | Yes      | FK to `User.id` of the user being viewed as                  |
| `target_name`       | String     | Yes      | Display name snapshot at session start                       |
| `started_at`        | Date/time  | Yes      | ISO 8601                                                     |
| `ended_at`          | Date/time  | No       | Null while session is active                                 |
| `pages_viewed`      | Array of String | No  | Default `[]`. Append-only list of routes visited             |
| `ip_address`        | String     | No       | From `x-forwarded-for` header                                |
| `user_agent`        | String     | No       | From `user-agent` header                                     |

5. Save the entity.
6. Click **Publish** in the top-right of the dashboard. Per `CLAUDE.md` §11: "Changes merged to main do NOT auto-deploy — manual Publish always required."
7. Reload `/admin/impersonation-audit` in the app. The blue "entity not yet published" banner should disappear and new impersonation sessions should start landing in the table within seconds.

## Verifying the entity is live

Run a quick impersonation session:

1. As Troy (App Manager) or Nina (Executive Director), click the View As icon next to your sidebar profile.
2. Pick any user.
3. Visit a couple of pages.
4. Click **Exit View As** in the picker.
5. Open `/admin/impersonation-audit`. The session should appear at the top with a duration, the pages you visited, and an `ended_at` timestamp.

If the session shows up with `synthetic-` in the URL when you inspect the network call, the entity is still missing — re-check step 3 above.

## Schema reference

The canonical schema lives at [`base44/entities/ImpersonationLog.jsonc`](../base44/entities/ImpersonationLog.jsonc). Keep that file and the dashboard entity in sync if you ever extend the schema (e.g. adding a `target_role` snapshot).
