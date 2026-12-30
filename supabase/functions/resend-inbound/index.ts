// ============================================================================
// resend-inbound — the ONE Resend webhook endpoint for this CRM.
//
// ⚠️ THIS FILE IS VENDORED FROM A LIVE, PREVIOUSLY OUT-OF-REPO FUNCTION.
// `resend-inbound` has been deployed and serving since 2026-06 but was never in
// version control. It is committed here so the change below is reviewable. The
// INBOUND path (everything under `email.received`) is reproduced verbatim from
// the deployed source — routing, thread matching, attachment download and the
// resend_inbound_webhook_log write are all byte-identical. Do not "tidy" it.
//
// WHAT CHANGED, AND WHY
//
// 1. OUTBOUND DELIVERY EVENTS ARE NO LONGER DISCARDED.
//    The deployed version's second statement after parsing was:
//        if (payload?.type !== "email.received") return ok({ ignored })
//    Every bounce, complaint and delay Resend has ever reported was thrown away
//    right there — not even logged. That is why the CRM treats "Resend accepted
//    the POST" as "the caregiver got the email".
//
//    Live consequence: Apimeleki Niumataiwalu (apiniu737@yahoo.com) is on
//    Resend's suppression list for repeated hard bounces. Eight timesheet links
//    were "sent" to him; he received none; he has 8 unsubmitted days and reads on
//    every board as a caregiver ignoring his link.
//
//    Outbound events are now handled BEFORE that gate. The gate itself is
//    unchanged, so any OTHER event type is still ignored exactly as before.
//
// 2. UNSIGNED REQUESTS ARE REJECTED.
//    The deployed version verified the Svix signature only `if (WEBHOOK_SECRET)`
//    — with the secret unset it accepted anything, from anyone. Since this
//    endpoint can now mark a caregiver unreachable, an unsigned request must
//    never be honoured. A missing secret is now a hard failure (503), not a
//    silent bypass.
//
//    ⚠️ DEPLOY PREREQUISITE: RESEND_WEBHOOK_SECRET must be set on this function
//    before deploying, or inbound email stops routing. It is already configured
//    in production; verify it before publishing.
//
// The signature algorithm itself (HMAC-SHA256 over id.timestamp.body) is unchanged.
//
// 3. HARDENING (sec-B, 2026-12-12) - see docs/security/SEC_B_RESEND_INBOUND.md
//    - the signature is compared in CONSTANT TIME, and a request whose timestamp is more than 5 minutes from now (either
//      direction) is refused, so a captured request cannot be replayed later;
//    - each svix-id is CLAIMED in public.resend_webhook_seen before processing; a second claim is a replay and is
//      acknowledged (200) without being processed again; a failed attempt releases its claim so Svix's own retry works;
//    - the From address of an inbound email is attacker-controlled. It is no longer interpolated into a PostgREST `.or()`
//      filter (commas / parentheses added filter terms) and is escaped wherever it is an ILIKE pattern (`%` / `_`).
//    The routing, thread matching, attachment and log code below is otherwise unchanged.
// ============================================================================
import { createClient } from "npm:@supabase/supabase-js@2";
import { escapeLike, isPlainEmail, isStaleUnfinishedClaim, REPLAY_RETENTION_HOURS, verifySvixSignature } from "../_shared/resendWebhook.ts";

const DEPT_BY_INBOX: Record<string, string> = {
  "billing@inbox.sacseniorcarecrm.com": "billing",
  "admissions@inbox.sacseniorcarecrm.com": "admissions",
  "support@inbox.sacseniorcarecrm.com": "support",
  "senioradvisors@inbox.sacseniorcarecrm.com": "placement",
  "placement@inbox.sacseniorcarecrm.com": "placement", // legacy
  "records@inbox.sacseniorcarecrm.com": "records",
  "accounting@inbox.sacseniorcarecrm.com": "accounting",
  "management@inbox.sacseniorcarecrm.com": "management",
  "residentservices@inbox.sacseniorcarecrm.com": "resident_services",
  "admin@inbox.sacseniorcarecrm.com": "admin",
};
const FALLBACK_DEPT = "support";
const WORKFORCE_DEPT = "workforce";

// Outbound delivery events we act on. Resend also emits email.sent /
// email.delivered / email.opened / email.clicked; those say nothing new about
// reachability and are deliberately left to the existing ignore path rather than
// writing a ledger row per outbound email.
const OUTBOUND_EVENTS = new Set([
  "email.bounced",
  "email.complained",
  "email.delivery_delayed",
]);

const emailOf = (s: string) => { if (!s) return ""; const m = String(s).match(/<([^>]+)>/); return (m ? m[1] : String(s)).trim().toLowerCase(); };
const nameOf = (s: string) => { const m = String(s || "").match(/^\s*"?([^"<]+?)"?\s*</); return m ? m[1].trim() : ""; };
const normSubject = (s: string) => String(s || "").replace(/^(\s*(re|fwd|fw)\s*:\s*)+/i, "").trim().toLowerCase();
const toPreview = (text: string | null, html: string | null, subject: string) => {
  if (text) return String(text).slice(0, 140);
  if (html) return String(html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 140);
  return String(subject || "").slice(0, 140);
};

// Resend timestamps are ISO strings; anything unparseable falls back to null so
// the RPC stamps its own now() rather than storing a bogus instant.
const isoOrNull = (v: unknown): string | null => {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = Date.parse(v);
  return isNaN(t) ? null : new Date(t).toISOString();
};

Deno.serve(async (req) => {
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const RESEND_KEY = Deno.env.get("RESEND_API_KEY");
  const WEBHOOK_SECRET = Deno.env.get("RESEND_WEBHOOK_SECRET");
  const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
  const deny = () => new Response(JSON.stringify({ ok: false, error: "invalid_signature" }), { status: 401, headers: { "Content-Type": "application/json" } });

  const rawBody = await req.text();

  // ── Signature gate ─────────────────────────────────────────────────────────
  // Every request must be signed. An unsigned request can no longer reach the
  // routing or the deliverability state. A missing secret fails CLOSED (503, so
  // Svix retries once it is configured) instead of the old silent bypass.
  if (!WEBHOOK_SECRET) {
    return new Response(
      JSON.stringify({ ok: false, error: "webhook_secret_not_configured" }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    );
  }
  const sig = await verifySvixSignature({
    secret: WEBHOOK_SECRET,
    id: req.headers.get("svix-id"),
    timestamp: req.headers.get("svix-timestamp"),
    signatureHeader: req.headers.get("svix-signature"),
    rawBody,
  });
  if (!sig.ok) return deny();

  let payload: any = null;
  try { payload = JSON.parse(rawBody); } catch { return ok({ ok: false, error: "bad_json" }); }

  // ── Replay protection ──────────────────────────────────────────────────────
  // Only the event types this function acts on are claimed; anything else is ignored below exactly as before.
  const svixMsgId = req.headers.get("svix-id")!; // present: the signature check above required it
  const actsOn = OUTBOUND_EVENTS.has(payload?.type) || payload?.type === "email.received";
  let claimed = false;
  const releaseClaim = async () => {
    if (!claimed) return;
    claimed = false;
    try { await supabase.from("resend_webhook_seen").delete().eq("svix_id", svixMsgId); } catch (_) { /* Svix retries; logged by the platform */ }
  };
  // Marks the claim finished. An unfinished claim older than STALE_CLAIM_SECONDS can be taken over by a later delivery.
  const markDone = async () => {
    if (!claimed) return;
    try { await supabase.from("resend_webhook_seen").update({ completed_at: new Date().toISOString() }).eq("svix_id", svixMsgId); } catch (_) { /* best effort */ }
  };
  if (actsOn) {
    const { error: claimErr } = await supabase.from("resend_webhook_seen").insert({ svix_id: svixMsgId, event_type: payload.type });
    if (claimErr) {
      let tookOver = false;
      if ((claimErr as any).code === "23505") {
        // Already claimed. A replay, UNLESS the first run died without finishing (claim old, never completed): then this
        // is Svix's retry and the email must not be lost. The takeover is one conditional UPDATE, so two retries cannot both win.
        const { data: row } = await supabase.from("resend_webhook_seen").select("first_seen_at, completed_at").eq("svix_id", svixMsgId).maybeSingle();
        if (isStaleUnfinishedClaim(row as any, Date.now())) {
          const { data: won } = await supabase.from("resend_webhook_seen").update({ first_seen_at: new Date().toISOString() })
            .eq("svix_id", svixMsgId).is("completed_at", null).eq("first_seen_at", (row as any).first_seen_at).select("svix_id");
          tookOver = Array.isArray(won) && won.length === 1;
        }
        if (!tookOver) return ok({ ok: true, duplicate: true, event: payload.type });
      } else {
        // Fail closed: never process something we could not claim. 503 makes Svix retry once the ledger is back.
        return new Response(JSON.stringify({ ok: false, error: "replay_ledger_unavailable" }), { status: 503, headers: { "Content-Type": "application/json" } });
      }
    }
    claimed = true;
    // Prune old claims now and then. Anything older than the timestamp tolerance is refused before it reaches here.
    if (Math.random() < 0.05) {
      try {
        await supabase.from("resend_webhook_seen").delete()
          .lt("first_seen_at", new Date(Date.now() - REPLAY_RETENTION_HOURS * 3600 * 1000).toISOString());
      } catch (_) { /* best effort */ }
    }
  }

  // ── OUTBOUND DELIVERY EVENTS ───────────────────────────────────────────────
  // Handled before the email.received gate. All classification (what counts as a
  // hard bounce, whether a delay blocks anything, how a recipient resolves to a
  // caregiver) lives in the record_email_delivery_event RPC, not here — this
  // block only unpacks Resend's shape and hands it over.
  //
  // Resend sends ONE event per message, with `data.to` carrying the recipients.
  // Every recipient is reported separately so a shared send to a good and a dead
  // address flags only the dead one.
  if (OUTBOUND_EVENTS.has(payload?.type)) {
    const d = payload.data ?? {};
    const bounce = d.bounce ?? {};
    const recipients: string[] = (Array.isArray(d.to) ? d.to : [d.to])
      .filter(Boolean).map(emailOf).filter((e: string) => e.length > 0);
    const svixId = req.headers.get("svix-id");
    const occurredAt = isoOrNull(payload.created_at) ?? isoOrNull(d.created_at);

    const results: any[] = [];
    for (const [i, recipient] of recipients.entries()) {
      // The svix id is the idempotency key, so a multi-recipient event needs a
      // distinct key per recipient or only the first row would ever be written.
      const key = svixId ? (recipients.length > 1 ? `${svixId}:${i}` : svixId) : null;
      const { data, error } = await supabase.rpc("record_email_delivery_event", {
        p_event_type: payload.type,
        p_recipient: recipient,
        p_resend_email_id: d.email_id ?? null,
        p_svix_id: key,
        p_bounce_type: bounce.type ?? null,
        p_bounce_subtype: bounce.subType ?? bounce.sub_type ?? null,
        p_diagnostic: bounce.message ?? d.reason ?? null,
        p_occurred_at: occurredAt,
        p_payload: payload,
      });
      // A failed RPC returns non-2xx so Svix retries; the RPC is idempotent, so a
      // retry after a partial multi-recipient run is safe.
      if (error) {
        await releaseClaim(); // Svix will retry this id; the RPC is idempotent per recipient
        return new Response(
          JSON.stringify({ ok: false, error: "record_failed", detail: error.message }),
          { status: 500, headers: { "Content-Type": "application/json" } },
        );
      }
      results.push({ recipient, ...(data ?? {}) });
    }

    await markDone();
    return ok({ ok: true, event: payload.type, recipients: results.length, results });
  }

  if (payload?.type !== "email.received") return ok({ ok: true, ignored: payload?.type ?? "none" });

  const d = payload.data ?? {};
  const emailId = d.email_id ?? null;
  const fromRaw = Array.isArray(d.from) ? d.from[0] : d.from;
  const fromEmail = emailOf(fromRaw);
  const fromName = nameOf(fromRaw);
  const toList: string[] = (Array.isArray(d.to) ? d.to : [d.to]).filter(Boolean).map(emailOf);
  const subject = d.subject ?? "(no subject)";
  const messageId = d.message_id ?? null;
  const ccRaw = Array.isArray(d.cc) && d.cc.length ? d.cc.map(emailOf).join(", ") : null;

  let bodyHtml = d.html ?? null;
  let bodyText = d.text ?? null;
  let attachMeta: any[] = [];
  if (emailId && RESEND_KEY) {
    try {
      const r = await fetch(`https://api.resend.com/emails/receiving/${emailId}`, { headers: { Authorization: `Bearer ${RESEND_KEY}` } });
      if (r.ok) {
        const full = await r.json();
        if (full.html != null) bodyHtml = full.html;
        if (full.text != null) bodyText = full.text;
        if (Array.isArray(full.attachments)) attachMeta = full.attachments;
      }
    } catch (_) {}
  }

  try {
    let inboxType = "team", departmentKey = FALLBACK_DEPT, assignedTo: string | null = null;
    let deptInboxId: string | null = null;
    let routedTo = toList[0] ?? ""; let matched = false;

    for (const addr of toList) { if (DEPT_BY_INBOX[addr]) { departmentKey = DEPT_BY_INBOX[addr]; routedTo = addr; matched = true; break; } }

    if (!matched) {
      for (const addr of toList) {
        if (!isPlainEmail(addr)) continue; // an address with filter syntax or spaces can match nothing real
        const { data: sender } = await supabase.from("llc_sender").select("llc_id").ilike("from_address", escapeLike(addr)).maybeSingle();
        if (sender?.llc_id) {
          inboxType = "team"; departmentKey = WORKFORCE_DEPT; deptInboxId = sender.llc_id;
          routedTo = addr; matched = true; break;
        }
      }
    }

    // A company's general address (llc_sender.general_local_parts[0] at the domain of its time report
    // address) gets its own inbox: the same workforce class, id "<llc>:general". Checked after the
    // time report address, so that routing is never changed. If the column is missing the query
    // errors, `data` is null and mail falls through exactly as before.
    let isGeneralInbox = false;
    if (!matched) {
      for (const addr of toList) {
        if (!isPlainEmail(addr)) continue;
        const [local, domain] = addr.split("@");
        if (!local || !domain) continue;
        const { data: rows } = await supabase.from("llc_sender").select("llc_id, from_address, general_local_parts")
          .eq("is_active", true).ilike("from_address", "%@" + escapeLike(domain));
        const hit = (rows ?? []).find((r: { from_address: string; general_local_parts: string[] | null }) =>
          !/pending/i.test(r.from_address || "") && (r.general_local_parts ?? [])[0]?.trim().toLowerCase() === local.toLowerCase());
        if (hit?.llc_id) {
          inboxType = "team"; departmentKey = WORKFORCE_DEPT; deptInboxId = hit.llc_id + ":general";
          isGeneralInbox = true; routedTo = addr; matched = true; break;
        }
      }
    }

    if (!matched) {
      for (const addr of toList) {
        if (!isPlainEmail(addr)) continue;
        const { data: u } = await supabase.from("user_profile").select("id").ilike("inbox_email", escapeLike(addr)).maybeSingle();
        if (u?.id) { inboxType = "personal"; departmentKey = "personal"; assignedTo = u.id; routedTo = addr; matched = true; break; }
      }
    }

    const norm = normSubject(subject);
    const nowIso = new Date().toISOString();
    const preview = toPreview(bodyText, bodyHtml, subject);

    // Workforce replies join that caregiver's existing pay-period thread for this LLC,
    // whatever the reply subject says. Everything else matches on subject as before.
    let existing: { id: string; message_count: number | null } | null = null;
    if (deptInboxId && !isGeneralInbox) {
      // One query per column, each with a literal (escaped) pattern, then the newest wins. The address is attacker-
      // controlled, so it is never pasted into an `.or()` filter string and `%` / `_` never act as wildcards.
      if (isPlainEmail(fromEmail)) {
        const pattern = escapeLike(fromEmail);
        const base = () => supabase.from("communication_thread")
          .select("id, message_count, last_message_at")
          .eq("department_key", WORKFORCE_DEPT).eq("department_inbox_id", deptInboxId);
        const [byContact, byFrom] = await Promise.all([
          base().ilike("contact_email", pattern).order("last_message_at", { ascending: false }).limit(1).maybeSingle(),
          base().ilike("from_email", pattern).order("last_message_at", { ascending: false }).limit(1).maybeSingle(),
        ]);
        const cands = [byContact.data, byFrom.data].filter(Boolean) as { id: string; message_count: number | null; last_message_at: string | null }[];
        cands.sort((x, y) => String(y.last_message_at ?? "").localeCompare(String(x.last_message_at ?? "")));
        existing = cands[0] ? { id: cands[0].id, message_count: cands[0].message_count } : null;
      } else {
        existing = null;
      }
    } else {
      let find = supabase.from("communication_thread").select("id, message_count")
        .eq("normalized_subject", norm).eq("from_email", fromEmail).eq("inbox_type", inboxType);
      find = inboxType === "team" ? find.eq("department_key", departmentKey) : find.eq("assigned_to", assignedTo);
      // A general inbox threads by subject like any team inbox, inside its own company inbox.
      if (isGeneralInbox && deptInboxId) find = find.eq("department_inbox_id", deptInboxId);
      const { data } = await find.order("last_message_at", { ascending: false }).limit(1).maybeSingle();
      existing = data ?? null;
    }

    let threadId: string | null = null;
    if (existing?.id) {
      threadId = existing.id;
      await supabase.from("communication_thread").update({
        last_message_at: nowIso, last_message_preview: preview, last_inbound_email: fromEmail,
        message_count: (existing.message_count ?? 0) + 1, status: "open",
      }).eq("id", threadId);
    } else {
      const { data: created } = await supabase.from("communication_thread").insert({
        inbox_type: inboxType, department_key: departmentKey, department_inbox_id: deptInboxId, assigned_to: assignedTo,
        source_channel: "email", subject, normalized_subject: norm, status: "open",
        from_email: fromEmail, contact_email: fromEmail, to_email: routedTo, last_inbound_email: fromEmail,
        last_message_at: nowIso, last_message_preview: preview, message_count: 1,
      }).select("id").single();
      threadId = created?.id ?? null;
    }

    let messageRowId: string | null = null;
    if (threadId) {
      const { data: msg } = await supabase.from("communication_message").insert({
        thread_id: threadId, channel: "email", direction: "inbound",
        from_email: fromEmail, from_name: fromName || null, to_email: routedTo, cc_email: ccRaw,
        subject, body_text: bodyText, body_html: bodyHtml,
        message_id: messageId, resend_email_id: emailId, attachment_count: 0,
      }).select("id").single();
      messageRowId = msg?.id ?? null;
    }

    let stored = 0;
    const realAttachments = attachMeta.filter((a) => a?.content_disposition !== "inline");
    if (messageRowId && emailId && RESEND_KEY && realAttachments.length > 0) {
      try {
        const ar = await fetch(`https://api.resend.com/emails/receiving/${emailId}/attachments`, { headers: { Authorization: `Bearer ${RESEND_KEY}` } });
        if (ar.ok) {
          const list = await ar.json();
          const items = (Array.isArray(list?.data) ? list.data : []).filter((a: any) => a?.content_disposition !== "inline");
          for (const att of items) {
            try {
              if (!att.download_url) continue;
              const fileRes = await fetch(att.download_url);
              if (!fileRes.ok) continue;
              const bytes = new Uint8Array(await fileRes.arrayBuffer());
              const safe = String(att.filename || "file").replace(/[^a-zA-Z0-9._-]/g, "_");
              const path = `inbound/${emailId}/${att.id}-${safe}`;
              const up = await supabase.storage.from("communication-attachments").upload(path, bytes, { contentType: att.content_type || "application/octet-stream", upsert: true });
              if (up.error) continue;
              await supabase.from("communication_attachment").insert({
                message_id: messageRowId, filename: att.filename || safe,
                content_type: att.content_type || null, size: att.size ?? null,
                storage_path: path, download_status: "downloaded",
              });
              stored++;
            } catch (_) {}
          }
          if (stored > 0) await supabase.from("communication_message").update({ attachment_count: stored }).eq("id", messageRowId);
        }
      } catch (_) {}
    }

    await supabase.from("resend_inbound_webhook_log").insert({
      email_id: emailId, event_type: payload.type, from_email: fromEmail, to_email: routedTo,
      subject, payload, routed_inbox_type: inboxType, routed_department_key: departmentKey,
      routed_assigned_to: assignedTo, thread_id: threadId, message_id: messageId,
      status: threadId ? "processed" : "error",
    });

    await markDone();
    return ok({ ok: true, thread_id: threadId, attachments_stored: stored, routed: { inboxType, departmentKey, deptInboxId, assignedTo } });
  } catch (e) {
    await supabase.from("resend_inbound_webhook_log").insert({
      email_id: emailId, event_type: payload?.type, from_email: fromEmail, subject, payload, status: "error", error: String(e),
    });
    await markDone(); // handled (logged as an error row, 200 as before): not a crashed run, so not retaken
    return ok({ ok: false, error: String(e) });
  }
});
