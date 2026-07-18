---
name: support-ticketing-system
description: Build a full in-app Help Desk / support ticketing system on Supabase — reporter + admin surfaces, threaded messages with internal notes, attachments, real-time unread badges, email notifications via Resend, and an AI triage panel that drafts replies. Use when a user asks for a support ticket system, help desk, feedback inbox, in-app bug reporting, or an internal issue tracker with staff/admin workflows.
---

# Support Ticketing System

A batteries-included Help Desk you can drop into any React + Supabase app. Reporters open tickets with attachments, admins triage and reply, both sides get real-time notifications, and an AI edge function auto-diagnoses new tickets and drafts a reply for admin review.

## When to use

- User asks for support tickets, help desk, feedback inbox, bug reporting, or an internal issue tracker.
- App already has (or will enable) Lovable Cloud / Supabase auth + `user_profile` table.
- User wants staff/admin separation, internal notes, or AI-assisted triage.

If the app has no auth at all, enable Lovable Cloud first — this skill assumes `auth.uid()` works.

## Architecture at a glance

```
src/components/support/
  SupportPage.jsx              — tabbed page: Ask AI | New Ticket | My Tickets | Manage Queue (admin)
  NewTicketForm.jsx            — reporter opens a ticket (+ attachments, paste-to-attach)
  MyTicketsList.jsx            — reporter's own tickets, newest activity first
  ManageQueue.jsx              — admin queue: filter/sort/search, hides archived by default
  TicketDetail.jsx             — thread view; bubbles, internal notes, system lines, reply/note composers
  AdminControlBar.jsx          — status / priority / assign-to-me / resolve / archive / delete
  AiTriagePanel.jsx            — admin-only: AI diagnosis + "Use this reply"
  AskAILauncher.jsx            — entry to the general assistant (optional)
  AttachmentPicker.jsx         — drag+drop, paste, 25MB cap, sanitizes filenames
  AttachmentList.jsx           — signed-URL downloads
  ComposeToolbar.jsx           — minimal markdown toolbar (**bold**, *italic*)
  SupportMarkdown.jsx          — safe markdown renderer for message bodies
  TicketBadges.jsx             — StatusBadge, PriorityBadge
  SupportNotificationsProvider.jsx        — reporter-side realtime + unread badge
  SupportAdminNotificationsProvider.jsx   — admin-side realtime + unread badge
  supportApi.js                — all Supabase reads/writes (single data layer)
  supportAdmin.js              — useSupportAdmin() hook (role check)
  supportConstants.js          — categories, priorities, statuses, formatPacific, supportAuthorDisplay

supabase/
  migrations/…                 — schema, RLS, triggers, RPCs (see references/schema.md)
  functions/send-support-notification  — Resend-powered notification emails
  functions/ai-triage-ticket           — AI diagnosis + drafted reply (Lovable AI Gateway)
  storage: bucket "support-attachments" (private, 25MB/file)
```

Single mount point in the app shell:

```tsx
<SupportNotificationsProvider>
  <SupportAdminNotificationsProvider>
    {/* app routes; add <Route path="/support/:ticketId?" element={<SupportPage/>} /> */}
  </SupportAdminNotificationsProvider>
</SupportNotificationsProvider>
```

Nav item: link to `/support`, render `<SupportNavBadge />` for reporters and `<SupportAdminNavBadge />` for admins (each hides itself when not applicable).

## Non-negotiable rules

1. **All ticket/message writes go through `supportApi.js`.** Never hand-roll a Supabase call in a component — it will bypass field whitelisting and author-kind rules.
2. **Never set `ticket_number`, `updated_at`, `resolved_at`, `closed_at`, `first_response_at`, or the auto `status_change` message rows from the client.** These are trigger-owned.
3. **`updateTicketFields` is whitelisted** to `status | priority | assigned_to | resolution_summary`. Don't widen it — add a new named function instead.
4. **1 message row = 1 author.** `author_kind ∈ {user, staff, ai, system}`. Staff and AI author names are hidden from reporters and rendered as "Help Desk" via `supportAuthorDisplay(message)` — never read `author_name` directly for staff/ai rows.
5. **Internal notes are staff-only.** `is_internal=true` rows must NEVER be fetched for reporters. `fetchTicketMessages` defaults to public-only; only pass `{ includeInternal: true }` when `useSupportAdmin()` returns true.
6. **Notifications are fire-and-forget.** `notifySupport(type, ticketId)` and `triggerAiTriage(ticketId)` must never be awaited on hot paths and must never block ticket creation or replies. Errors are swallowed to console.warn.
7. **AI triage is best-effort.** The ticket create/reply MUST succeed even if triage 500s. Poll for `ai_diagnosis` to appear; don't hang the UI.
8. **Attachments upload per-file.** A failed upload surfaces a non-blocking warning and leaves the ticket/reply intact. Never orphan a DB row without its storage object (upload storage first, then insert row).
9. **Storage cleanup on delete.** `deleteTicket` removes storage objects first (best-effort), then calls the `delete_support_ticket` RPC which hard-deletes rows and enforces admin server-side.
10. **Realtime is best-effort.** Wrap subscribe/removeChannel in try/catch. A dropped socket must never crash the view — the manual refresh button is the fallback.
11. **`app_manager` is the admin marker** (see `supportAdmin.js`). During impersonation, the effective role wins — an admin impersonating a caregiver should NOT see admin surfaces.
12. **Pacific time everywhere.** Use `formatPacific()` from `supportConstants.js` — it also normalizes bare timestamps by appending `Z`.

## Install order (do these in this order)

1. **Confirm prerequisites:** Supabase auth + a `user_profile` table with `id, first_name, last_name, email`, and shadcn/ui primitives (`button, card, badge, tabs, dialog, select, textarea, input, label, toast`). Install any missing shadcn components.
2. **Run the schema migration** — see `references/schema.md`. This creates the enums, `support_ticket`, `ticket_message`, `ticket_attachment`, `ticket_seen`, the triggers, the RPCs (`get_unread_support_count`, `mark_ticket_seen`, `delete_support_ticket`), the RLS policies, and the `support-attachments` storage bucket + policies.
3. **Deploy the edge functions** — see `references/edge-functions.md`. `send-support-notification` needs `RESEND_API_KEY` + `SUPPORT_ADMIN_EMAIL`. `ai-triage-ticket` needs `LOVABLE_API_KEY` (or the app's AI provider key).
4. **Copy the `src/components/support/` folder** as-is. Only three files usually need per-project edits:
   - `supportConstants.js` — tweak `TICKET_CATEGORIES` to match the app's domain.
   - `supportAdmin.js` — swap the role check if the app uses a different admin marker.
   - `SupportPage.jsx` — remove the "Ask AI" tab if the app has no general assistant.
5. **Wire the providers** in the app shell and add the `/support/:ticketId?` route.
6. **Add the nav item** with `SupportNavBadge` + `SupportAdminNavBadge`.
7. **Smoke test:** open a ticket as a non-admin user → admin sees it in Manage Queue → admin replies → reporter gets a toast + badge → attachments download via signed URL.

## References (load on demand)

- `references/schema.md` — full SQL: enums, tables, triggers, RPCs, RLS, storage bucket + policies. Read before any DB change.
- `references/edge-functions.md` — `send-support-notification` and `ai-triage-ticket` handlers, env vars, invocation contract, `ai_diagnosis` JSON shape.
- `references/components.md` — per-component responsibilities, props, and the exact data flows (create ticket, reply, admin update, realtime, attachments).
- `references/ui-patterns.md` — bubble styling by author_kind, system lines, internal notes, badge palettes, "Help Desk" identity rule, markdown toolbar behavior.
- `references/ai-triage.md` — AI triage prompt shape, `ai_diagnosis` JSON contract, confidence + fix-type badges, "Use this reply" flow, polling behavior.

## Common customizations

- **Rename "Help Desk" identity** → edit `supportAuthorDisplay()` in `supportConstants.js`.
- **Add a category** → append to `TICKET_CATEGORIES` in `supportConstants.js` (no DB change; `category` is free-form text).
- **Different admin role** → edit `isSupportAdmin()` in `supportAdmin.js` only. Every surface reads from that one hook.
- **Disable AI triage** → delete `AiTriagePanel` import/render in `TicketDetail.jsx` and the `triggerAiTriage(...)` call in `NewTicketForm.jsx`. Leave the edge function undeployed.
- **Disable email notifications** → leave `send-support-notification` undeployed; `notifySupport()` will warn to console and no-op.
- **Change attachment cap** → update `MAX_ATTACHMENT_BYTES` in `supportApi.js` AND the storage bucket's `file_size_limit`.

## What NOT to do

- Do not add derived/stored totals on tickets (open message count, last reply timestamp copy, etc.). Everything derives from `ticket_message` at read time; the DB triggers own `updated_at`.
- Do not expose staff/AI author names to reporters. Always render via `supportAuthorDisplay()`.
- Do not fetch messages with a raw `.from('ticket_message').select('*')` in a component. Use `fetchTicketMessages()` so the internal-note gate is enforced.
- Do not use `service_role` in the client. RLS is designed so authenticated users can insert their own messages / read their own tickets. Admin visibility is granted by policy, not by escalation.
- Do not await notification / triage invokes on the submit path.
- Do not merge the reporter and admin notification providers — they subscribe with different filters and update independent unread counts.