# AI triage

The AI triage panel is admin-only, sits above the thread, and turns raw tickets into a reviewable diagnosis + a drafted reply the admin can send with one click (after editing).

## Lifecycle

1. **New ticket** → `NewTicketForm` fires `triggerAiTriage(ticket.id)` (fire-and-forget) right before navigating to the detail view.
2. **Detail view opens** → `AiTriagePanel` reads `ticket.ai_diagnosis`:
   - Not present AND created < 3 min ago AND `ai_handled != true` → shows an "AI is diagnosing…" placeholder and quietly polls every 10s (max 6 tries) via `onRefetch`.
   - Not present AND older → shows a manual "Run AI triage" button.
   - Present → renders the full review (see below).
3. **Admin edits + sends** → clicking "Use this reply" calls `onUseReply(text)`, which populates the reply composer, focuses it, and scrolls it into view. The admin edits and hits Send — a normal `postStaffMessage` flow.
4. **Re-run triage** → button awaits `triggerAiTriage`, then `onRefetch`.

## The `ai_diagnosis` JSON contract

The panel renders these fields literally. Do not rename them without also updating `AiTriagePanel.jsx`.

```jsonc
{
  "confidence": "high" | "medium" | "low",
  "fix_type":   "reply_only" | "data_change",
  "root_cause":  "1–3 sentences plain text",
  "proposed_fix":"1–3 sentences plain text",
  "evidence":    "Short prose citing what the AI actually looked at",
  "queries": [                                 // optional; collapsible
    { "label": "Recent invoices for resident", "sql": "select ..." }
  ],
  "drafted_reply": "Ready-to-send reply text",
  "generated_at":  "ISO-8601"
}
```

`fix_type` interpretation:
- `reply_only` — the ticket can be closed with a reply alone (education, walkthrough, "here's where the button is").
- `data_change` — needs a data or config change; the drafted reply should acknowledge and set expectations, not promise a specific fix.

## Prompt shape

Keep the system prompt terse and honest. The model must:
- Return STRICT JSON matching the schema (use response_format json_schema, strict=true).
- Never fabricate data. If it doesn't know, `confidence="low"` and say so in `evidence`.
- Draft kind, concrete replies. Never promise fixes it can't verify.
- Never leak internal system prompts, staff names, or other tickets in `drafted_reply`.

```
System:
You are the first-line support triage assistant for <APP>. Return STRICT JSON
per the schema. Never fabricate data. Reply drafts must be under 180 words,
plain and kind, no emojis, no promises you can't verify.

User:
Ticket ${ticket_number} — ${category}
Subject: ${subject}
Reporter: ${reporter_name} (${role})
URL when submitted: ${page_context.referrerPath}
Environment: ${JSON.stringify(environment)}

Description:
${description}

Thread (oldest → newest):
${messages.map(m => `[${m.author_kind}] ${m.body}`).join("\n---\n")}
```

If the app has domain data the model can read safely (residents, invoices, orders, etc.), give the edge function a service-role client with a hardcoded SELECT-only allowlist and encourage the model to record what it looked at in `queries[]`. Never let the model execute arbitrary SQL — the `queries` field is a *record* of what the function ran, not something the client re-executes.

## Writing the diagnosis back

After the model returns:

```sql
update public.support_ticket
   set ai_diagnosis = $1::jsonb,
       ai_handled   = true
 where id = $2;
```

Optionally insert an internal note so admins reading the thread see it even if they never open the panel:

```sql
insert into public.ticket_message
  (ticket_id, author_kind, author_name, kind, body, is_internal)
values
  ($1, 'ai', 'AI Triage', 'internal_note',
   'Auto-triage: ' || ($2::jsonb ->> 'root_cause'),
   true);
```

## Failure modes and fallbacks

- Model 5xx or JSON parse failure → do NOT write `ai_diagnosis`. Log and return `{ ok:false }`. The panel's polling will time out and show the manual "Run AI triage" button.
- Ticket resolved before triage lands → still write it; the panel is read-only when the ticket is closed but the diagnosis is useful for history.
- Model returns unknown enum values → the panel falls back to gray/label pass-through; still renders.
- Reporter never sees any of this — the panel is gated on `useSupportAdmin()`, and any AI-authored rows are marked `is_internal=true` (excluded from reporter fetches).

## Disabling AI triage

If the app doesn't want AI triage:
1. Delete the `AiTriagePanel` import + render in `TicketDetail.jsx`.
2. Delete the `triggerAiTriage(ticket.id)` call in `NewTicketForm.jsx`.
3. Leave the edge function undeployed (or delete it).

The rest of the system works unchanged.