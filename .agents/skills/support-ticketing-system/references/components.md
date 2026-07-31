# Components — responsibilities and data flow

All React components live under `src/components/support/`. `SupportPage` is the only route; everything else is composed inside it or mounted at the app shell (providers, badges).

## `SupportPage.jsx`

Route: `/support/:ticketId?`.
- If `:ticketId` present → renders `<TicketDetail />` only.
- Else → tabbed layout: `Ask AI | New Ticket | My Tickets | Manage Queue`. The `queue` tab is admin-only (URL-forced `?tab=queue` is rejected for non-admins).
- Tab state persisted in `?tab=` via `useSearchParams`.

## `NewTicketForm.jsx`

Reporter creates a ticket. Fields: category (select from `TICKET_CATEGORIES`), subject (required, 200 max), description (Markdown, `ComposeToolbar`), priority, attachments (`AttachmentPicker`).

Submit sequence — **do not reorder**:
1. `createTicket({ user, ... })` → inserts `support_ticket` + opening `ticket_message`. If the message insert fails, ticket is kept and a warning toast fires — the user is still routed in.
2. `notifySupport("manager_new_ticket", ticket.id)` — fire-and-forget.
3. Loop `uploadTicketAttachment` per pending file (message_id null → attached to the ticket itself). Failed uploads increment a counter and toast, never block.
4. `triggerAiTriage(ticket.id)` — fire-and-forget.
5. `navigate('/support/' + ticket.id)`.

`onPaste` on the form is forwarded to `pickerRef.current?.handlePaste(e)` so screenshots pasted anywhere attach to the ticket.

## `MyTicketsList.jsx`

`fetchMyTickets(user.id)` → sorted newest activity first. Renders ticket_number, subject, category, `StatusBadge`, `PriorityBadge`, updated_at (Pacific). Row click → `/support/:id`.

## `ManageQueue.jsx` (admin)

`fetchAllTickets()` → returns rows sorted by priority (urgent→low) then updated_at. Filters: status, priority, category, assigned_to me, search (subject+ticket_number+reporter_name). Toggle to include archived (hidden by default). Uses `fetchUserProfilesByIds` to resolve assignee display names.

## `TicketDetail.jsx`

The heaviest component. Loads ticket + messages (respecting `includeInternal=isAdmin`) + attachments in parallel.

Key behaviors:
- **Active-ticket registration.** On mount calls both `setActiveTicket(id)` (reporter provider) and `setAdminActiveTicket(id)` (admin provider). On unmount clears both. This suppresses toasts for the ticket the user is currently reading.
- **Mark-seen on open.** Reporters call `markSeen(id)`; admins call `markAdminSeen(id)`. Each is a no-op for the other role.
- **Realtime.** Subscribes to `postgres_changes` INSERT on `ticket_message` filtered by `ticket_id`. New public rows → `refresh()` + re-mark-seen. Wrap subscribe + `removeChannel` in try/catch.
- **Rendering rules** (see `references/ui-patterns.md`):
  - `is_internal=true` → `<InternalNote>` (amber, staff-only — never rendered for reporters because they never fetch these rows).
  - `kind ∈ {status_change, system}` → `<SystemLine>` (centered pill).
  - Else → `<MessageBubble>` (right-aligned primary for `user`, left-aligned muted for `staff`, left-aligned indigo for `ai`).
- **Composers.**
  - Reply (both reporter and admin) → `postReply` for reporters, `postStaffMessage(isInternal=false)` for admins. Admin path also fires `notifySupport("reporter_update")`; reporter path fires `notifySupport("manager_reporter_reply")`.
  - Internal note (admin only) → `postStaffMessage(isInternal=true)`. No notification.
  - Attachments upload per-file after the message insert succeeds (message_id = created.id).
- **`handleUseDraftedReply(text)`** — populates the admin reply composer with `ai_diagnosis.drafted_reply`, focuses the textarea, and scrolls it into view. The admin edits before sending; never auto-send.
- **Archived pill** in the header when `archived_at` is set.

## `AdminControlBar.jsx`

Row of admin controls above the thread. Persists via `updateTicketFields` (whitelisted).
- **Status** select — on change, `notifySupport("reporter_update")`; if new status is `escalated`, also `notifySupport("manager_escalation")`.
- **Priority** select — silent (no notification).
- **Assign to me** — sets `assigned_to = user.id`. Silent.
- **Mark Resolved** — dialog with optional `resolution_summary`; sets `status='resolved'`. Triggers stamp `resolved_at`. Fires `reporter_update`.
- **Archive / Unarchive** — `archiveTicket` / `unarchiveTicket`. Reversible.
- **Delete ticket** — confirmation dialog → `deleteTicket(id)`. Removes storage objects first (best-effort), then RPC hard-deletes rows. On success, `onDeleted?.()` (TicketDetail routes back to `/support?tab=queue`).

## `AiTriagePanel.jsx` (admin)

Renders above the thread. Branches on `ticket.ai_diagnosis`:
- **Present** → confidence badge (green/amber/gray), fix-type badge (blue = self-serve, purple = data change), sections for root cause / proposed fix / evidence, collapsible queries list, drafted reply block with a "Use this reply" button → calls `onUseReply(text)`, and a "Re-run triage" button (awaited).
- **Absent** →
  - if ticket created < 3 min ago and `ai_handled != true` → subtle "AI is diagnosing…" placeholder. Polls every 10 s, up to 6 tries.
  - else → "Run AI triage" manual button.

## `AttachmentPicker.jsx`

`forwardRef` with imperative handle exposing `getFiles()`, `clear()`, `handlePaste(e)`. Enforces 25 MB per file, sanitizes filenames on display. Does NOT upload — the caller uploads after the message is created so `ticket_message_id` can be set.

## `AttachmentList.jsx`

Renders attachments as chip buttons. Click → `getAttachmentUrl(storage_path)` (1-hour signed URL) → `window.open`.

## `ComposeToolbar.jsx` + `SupportMarkdown.jsx`

Minimal wrap-selection markdown (`**bold**`, `*italic*`, backticks). `SupportMarkdown` renders with a strict allowlist (no raw HTML, no images beyond markdown syntax, no scripts).

## `TicketBadges.jsx`

`<StatusBadge status>` + `<PriorityBadge priority>` — read `STATUS_CONFIG` / `PRIORITY_CONFIG` from `supportConstants.js`.

## Providers

### `SupportNotificationsProvider` (reporter side)

- Realtime channel: `support-reporter-${userId}`, filter `reporter_id=eq.${userId}` on `ticket_message`.
- Handler fires only for `is_internal=false AND author_kind IN ('staff','system')`.
- Refreshes badge via `get_unread_support_count()`.
- Suppresses toast when `activeTicketRef.current === m.ticket_id`.
- Exposes `{ unreadCount, refreshUnread, markSeen(id), setActiveTicket(id) }` and a `<SupportNavBadge />` component (hidden for admins).

### `SupportAdminNotificationsProvider` (admin side)

- Only subscribes when `useSupportAdmin()` is true.
- Filter: `author_kind=eq.user` on `ticket_message` (any reporter's message on any ticket).
- Refreshes badge via `get_unread_support_admin_count()`.
- Exposes `{ unreadCount, refreshUnread, markSeen(id), setActiveTicket(id) }` and a `<SupportAdminNavBadge />` component.

Mount order in the app shell: reporter provider outermost, admin inside. Both must be inside `<Router>` (they use `useNavigate`) and inside the auth/toast providers.

## Data layer — `supportApi.js`

Every exported function used by components:

| Function | Purpose |
| --- | --- |
| `createTicket({user, category, subject, description, priority, role, lastRoute})` | Insert ticket + opening message. Returns `{ ticket, openingMessageError? }`. |
| `fetchMyTickets(userId)` | Reporter's tickets, newest activity first. |
| `fetchTicket(id)` | Single ticket. |
| `fetchTicketMessages(id, { includeInternal })` | Thread, oldest first. Default excludes internal. |
| `fetchAllTickets()` | Admin queue, priority-sorted then updated_at desc. |
| `fetchUserProfilesByIds(ids)` | Resolve assignee display names. |
| `updateTicketFields(id, fields)` | Whitelisted update: status/priority/assigned_to/resolution_summary. |
| `postStaffMessage({ticketId, user, body, isInternal})` | Admin reply or internal note. |
| `postReply({ticketId, user, body})` | Reporter reply. |
| `uploadTicketAttachment({ticketId, messageId, file})` | Upload + row insert. 25MB cap. |
| `listTicketAttachments(id)` | All attachments for a ticket. |
| `getAttachmentUrl(path)` | 1-hour signed URL. |
| `archiveTicket(id)` / `unarchiveTicket(id)` | Toggle `archived_at`. |
| `deleteTicket(id)` | Storage cleanup + `delete_support_ticket` RPC. Returns ticket_number. |
| `notifySupport(type, ticketId)` | Fire-and-forget edge function invoke. |
| `triggerAiTriage(ticketId)` | Fire-and-forget edge function invoke. |
| `captureEnvironment()` / `capturePageContext({role, lastRoute})` | Silent context for the ticket. |