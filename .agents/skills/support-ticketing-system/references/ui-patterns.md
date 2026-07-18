# UI patterns

Design conventions that make the ticket thread readable at a glance and preserve the "Help Desk" identity contract.

## Author-kind bubble map

```
user   → right-aligned, bg-primary text-primary-foreground, UserIcon on the right of the name line
staff  → left-aligned, bg-muted text-foreground border-border, Headset icon
ai     → left-aligned, bg-indigo-50 text-indigo-900 border-indigo-200, Bot icon
system → rendered as a centered pill, not a bubble
```

Max bubble width: `max-w-[80%]`. Corners: `rounded-2xl`. Padding: `px-4 py-2.5`.

## System line

Centered small muted pill for status changes and generic system rows.

```
bg-muted/60 rounded-full px-3 py-1 text-xs text-muted-foreground
```

Body is the trigger-written `"Status changed to <label>"` plus a short Pacific timestamp appended with `·`.

## Internal note

Amber card, staff-only. Header row: `Lock` icon + "Internal note — staff only" + author name. Body renders with `SupportMarkdown`. Never rendered for reporters (they don't fetch these rows).

```
border-amber-200 bg-amber-50 text-amber-900
```

## "Help Desk" identity rule

Reporter-facing surfaces MUST render staff and AI messages under a single "Help Desk" identity — never a real staff name. The `author_name` column is preserved in the DB for audit. Use:

```js
import { supportAuthorDisplay } from "./supportConstants";
// user → "You" (or their own name)
// staff/ai/unknown → "Help Desk"
// system → "System"
```

Never read `author_name` directly for staff/ai rows in the UI.

## Badges

`PRIORITY_CONFIG` — low=gray, normal=slate, high=amber, urgent=red.
`STATUS_CONFIG` — open=blue, in_progress=indigo, waiting_on_user=amber, escalated=orange, resolved=emerald, closed=gray.

All use `bg-<color>-100 text-<color>-800 border-<color>-200`. Match the app's existing pill convention if it has one.

`Archived` pill: `bg-slate-100 text-slate-600 border-slate-300` with an `Archive` icon.

## Confidence + fix-type badges (AI panel)

```
confidence: high    → bg-emerald-50 text-emerald-700 border-emerald-200
            medium  → bg-amber-50   text-amber-700   border-amber-200
            low     → bg-gray-100   text-gray-600    border-gray-200

fix_type:  reply_only  → bg-blue-50   text-blue-700   border-blue-200,   MessageSquareReply
           data_change → bg-purple-50 text-purple-700 border-purple-200, Database
```

## Timestamps

Always `formatPacific(value)` from `supportConstants.js`. It:
- returns `"—"` for null/undefined
- appends `Z` if the string has no offset (Supabase timestamptz sometimes serializes bare)
- renders in `America/Los_Angeles`, `"MMM d, yyyy, h:mm a"` by default
- accepts a second arg to override any `toLocaleString` option

## Markdown / composer

`ComposeToolbar` wraps the current textarea selection with `**`, `*`, or backticks. Nothing fancier — the reporter should never learn a syntax.

`SupportMarkdown` renders with a strict allowlist. No raw HTML, no external images, no scripts. Links open in a new tab with `rel="noopener noreferrer"`.

Small footnote below the description field:

```
Markdown supported — **bold**, *italic*
```

## Toast pattern (notifications provider)

```
title:       `New reply on ${ticket_number}` | `${ticket_number} updated`
description: first 120 chars of the message body (optional)
action:      <ToastAction onClick={() => navigate(`/support/${ticket_id}`)}>View</ToastAction>
```

Suppress the toast if `activeTicketRef.current === m.ticket_id` (the user is already looking at it).

## Attachments

Chip button per file: icon + filename + size. Click → open the signed URL in a new tab. Files older than the 1-hour signed URL just require another click (the URL refetches).

Paste-to-attach works from the form itself and from the reply composer — both forward `onPaste` to the picker ref.

## Empty states

- Ticket list: "You haven't opened any tickets yet." + a button that switches to the "New Ticket" tab.
- Queue: "No tickets match these filters." + a "Reset filters" button.
- Thread with no messages (rare — opening message always inserts): `"No messages yet."` centered muted.
- Load error: `AlertTriangle` icon + "Couldn't load this ticket" + Retry button.

## Route + navigation

- `/support` → tabbed page
- `/support?tab=queue` → admin queue
- `/support/:ticketId` → detail

Back button in the detail view: `variant="ghost" size="sm"` with an `ArrowLeft` — always routes to `/support` (not `history.back()`), so the tab state is predictable.