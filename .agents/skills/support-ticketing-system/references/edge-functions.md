# Edge functions

Two Supabase edge functions. Both are optional — the app degrades gracefully when they aren't deployed (notifications no-op, AI panel shows a manual "Run triage" button).

## `send-support-notification`

Invoked fire-and-forget from `supportApi.notifySupport(type, ticketId)`.

**Env vars**
- `RESEND_API_KEY` — Resend send key
- `SUPPORT_ADMIN_EMAIL` — where new-ticket / escalation / reporter-reply emails go (e.g. `support@yourdomain.com`)
- `SUPPORT_FROM_ADDRESS` — verified sender, e.g. `"Help Desk <help@yourdomain.com>"`
- `APP_BASE_URL` — for the "Open ticket" link (e.g. `https://app.example.com`)

**Request body**
```json
{ "type": "manager_new_ticket" | "manager_escalation" | "reporter_update" | "manager_reporter_reply",
  "ticket_id": "uuid" }
```

**Behavior**
1. Auth with the service role client (bypasses RLS — it needs to read any ticket).
2. Load the ticket + latest public message.
3. Compose one of four templated emails:
   - `manager_new_ticket` → to `SUPPORT_ADMIN_EMAIL`. Subject `[NEW ${ticket_number}] ${subject}`.
   - `manager_escalation` → to `SUPPORT_ADMIN_EMAIL`. Subject `[ESCALATED ${ticket_number}]`.
   - `manager_reporter_reply` → to the assigned admin's email (fallback `SUPPORT_ADMIN_EMAIL`). Subject `[REPLY ${ticket_number}]`.
   - `reporter_update` → to `reporter_email`. Subject `Update on ${ticket_number}: ${subject}`. Body includes the latest staff message and a link.
4. Post to Resend `POST https://api.resend.com/emails` with `Authorization: Bearer $RESEND_API_KEY`.
5. On any failure, log and return `{ ok: false, error }` — the client swallows it.

All emails include a plain-text version and escape HTML. All include a link `${APP_BASE_URL}/support/${ticket_id}`.

## `ai-triage-ticket`

Invoked fire-and-forget from `NewTicketForm` after ticket creation, and awaited from the AI panel's "Re-run triage" button.

**Env vars**
- `LOVABLE_API_KEY` (or `OPENAI_API_KEY` if not on Lovable Cloud) — model provider
- Model default: `google/gemini-2.5-flash` (or any strong reasoning model with structured output)

**Request body**
```json
{ "ticket_id": "uuid" }
```

**Behavior**
1. Load the ticket (subject, description, category, environment, page_context, reporter_name).
2. Load the last N=10 messages (public only).
3. Optionally do read-only investigation — the function can be given SELECT-only access to app tables (residents/invoices/etc.) via the service role, but this is app-specific. Skip it if the app has no natural data lookups.
4. Call the model with a strict JSON-mode / structured output response.
5. Write:
   ```
   update support_ticket set ai_diagnosis = <json>, ai_handled = true where id = ticket_id
   ```
6. Optionally insert an internal note (`author_kind='ai', is_internal=true, kind='internal_note'`) summarizing the diagnosis, so admins see it in the thread even if they never open the panel.
7. Return `{ ok: true }`. On failure, log and return `{ ok: false, error }` — the client polls for `ai_diagnosis` and shows a manual fallback if it never lands.

**`ai_diagnosis` JSON contract** — the AI panel renders these fields literally, so match the shape:

```jsonc
{
  "confidence": "high" | "medium" | "low",
  "fix_type":   "reply_only" | "data_change",
  "root_cause": "1–3 sentences plain text",
  "proposed_fix": "1–3 sentences plain text",
  "evidence": "Short bullet-y prose citing what the AI looked at",
  "queries": [                       // optional; renders in a collapsible section
    { "label": "Recent invoices for resident", "sql": "select ..." }
  ],
  "drafted_reply": "Full, ready-to-send reply text to the reporter",
  "generated_at": "ISO-8601"
}
```

**Prompt shape** (adapt per app):

```
System:
You are the first-line support triage assistant for <APP NAME>.
Return STRICT JSON matching the schema. Never fabricate data — if you don't
know, set confidence="low" and say so in evidence. Reply drafts must be
kind, concrete, and never promise fixes you can't verify.

User:
Ticket ${ticket_number} — ${category}
Subject: ${subject}
Reporter: ${reporter_name} (${role from page_context})
URL when submitted: ${page_context.referrerPath}

Description:
${description}

Recent thread (oldest → newest):
${messages.map(m => `[${m.author_kind}] ${m.body}`).join("\n---\n")}

Environment: ${JSON.stringify(environment)}
```

**Model call** (Lovable AI Gateway, structured output):

```ts
const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
  method: "POST",
  headers: { Authorization: `Bearer ${Deno.env.get("LOVABLE_API_KEY")}`, "Content-Type": "application/json" },
  body: JSON.stringify({
    model: "google/gemini-2.5-flash",
    messages: [ { role: "system", content: SYSTEM }, { role: "user", content: USER } ],
    response_format: { type: "json_schema", json_schema: { name: "diagnosis", schema: DIAGNOSIS_SCHEMA, strict: true } }
  })
});
```

If the app has no AI budget, the whole function can be omitted — the panel's "Run AI triage" button will just fail silently and the admin can still reply manually.

## Deploy

```
supabase functions deploy send-support-notification
supabase functions deploy ai-triage-ticket
supabase secrets set RESEND_API_KEY=... SUPPORT_ADMIN_EMAIL=... SUPPORT_FROM_ADDRESS="Help Desk <...>" APP_BASE_URL=... LOVABLE_API_KEY=...
```