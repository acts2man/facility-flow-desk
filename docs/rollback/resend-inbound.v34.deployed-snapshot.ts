import { createClient } from "npm:@supabase/supabase-js@2";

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

const emailOf = (s: string) => { if (!s) return ""; const m = String(s).match(/<([^>]+)>/); return (m ? m[1] : String(s)).trim().toLowerCase(); };
const nameOf = (s: string) => { const m = String(s || "").match(/^\s*"?([^"<]+?)"?\s*</); return m ? m[1].trim() : ""; };
const normSubject = (s: string) => String(s || "").replace(/^(\s*(re|fwd|fw)\s*:\s*)+/i, "").trim().toLowerCase();
const toPreview = (text: string | null, html: string | null, subject: string) => {
  if (text) return String(text).slice(0, 140);
  if (html) return String(html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 140);
  return String(subject || "").slice(0, 140);
};

async function verifySvix(secret: string, headers: Headers, rawBody: string): Promise<boolean> {
  const id = headers.get("svix-id"), ts = headers.get("svix-timestamp"), sigHeader = headers.get("svix-signature");
  if (!id || !ts || !sigHeader) return false;
  const b64 = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  const keyBytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${ts}.${rawBody}`));
  const expected = btoa(String.fromCharCode(...new Uint8Array(sigBuf)));
  return sigHeader.split(" ").some((part) => part.split(",")[1] === expected);
}

Deno.serve(async (req) => {
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const RESEND_KEY = Deno.env.get("RESEND_API_KEY");
  const WEBHOOK_SECRET = Deno.env.get("RESEND_WEBHOOK_SECRET");
  const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
  const deny = () => new Response(JSON.stringify({ ok: false, error: "invalid_signature" }), { status: 401, headers: { "Content-Type": "application/json" } });

  const rawBody = await req.text();
  if (WEBHOOK_SECRET) {
    const valid = await verifySvix(WEBHOOK_SECRET, req.headers, rawBody);
    if (!valid) return deny();
  }

  let payload: any = null;
  try { payload = JSON.parse(rawBody); } catch { return ok({ ok: false, error: "bad_json" }); }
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
        const { data: sender } = await supabase.from("llc_sender").select("llc_id").ilike("from_address", addr).maybeSingle();
        if (sender?.llc_id) {
          inboxType = "team"; departmentKey = WORKFORCE_DEPT; deptInboxId = sender.llc_id;
          routedTo = addr; matched = true; break;
        }
      }
    }

    if (!matched) {
      for (const addr of toList) {
        const { data: u } = await supabase.from("user_profile").select("id").ilike("inbox_email", addr).maybeSingle();
        if (u?.id) { inboxType = "personal"; departmentKey = "personal"; assignedTo = u.id; routedTo = addr; matched = true; break; }
      }
    }

    const norm = normSubject(subject);
    const nowIso = new Date().toISOString();
    const preview = toPreview(bodyText, bodyHtml, subject);

    // Workforce replies join that caregiver's existing pay-period thread for this LLC,
    // whatever the reply subject says. Everything else matches on subject as before.
    let existing: { id: string; message_count: number | null } | null = null;
    if (deptInboxId) {
      const { data } = await supabase.from("communication_thread")
        .select("id, message_count")
        .eq("department_key", WORKFORCE_DEPT).eq("department_inbox_id", deptInboxId)
        .or(`contact_email.ilike.${fromEmail},from_email.ilike.${fromEmail}`)
        .order("last_message_at", { ascending: false }).limit(1).maybeSingle();
      existing = data ?? null;
    } else {
      let find = supabase.from("communication_thread").select("id, message_count")
        .eq("normalized_subject", norm).eq("from_email", fromEmail).eq("inbox_type", inboxType);
      find = inboxType === "team" ? find.eq("department_key", departmentKey) : find.eq("assigned_to", assignedTo);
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

    return ok({ ok: true, thread_id: threadId, attachments_stored: stored, routed: { inboxType, departmentKey, deptInboxId, assignedTo } });
  } catch (e) {
    await supabase.from("resend_inbound_webhook_log").insert({
      email_id: emailId, event_type: payload?.type, from_email: fromEmail, subject, payload, status: "error", error: String(e),
    });
    return ok({ ok: false, error: String(e) });
  }
});