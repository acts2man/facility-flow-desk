// paubox-inbound: Paubox's "email received" webhook for the protected addresses (@secure.sacseniorcarecrm.com).
//
// Files each email in the same CRM inbox as the ordinary address of the same name. Ordinary mail still comes in through
// resend-inbound, which this does not touch.
//   * Every call must carry Paubox's own signature (secret PAUBOX_WEBHOOK_SECRET); anything else gets 401.
//   * Each delivery id is claimed in resend_webhook_seen ("paubox:<id>"), and an email already filed is not filed again.
//   * Any failure before the email is filed answers 500, so Paubox sends it again (30 seconds, 2 and 5 minutes later).
//   * Nothing from the email itself is logged: no subject, body or file name.
import { createClient } from "npm:@supabase/supabase-js@2";
import { escapeLike, isPlainEmail, isStaleUnfinishedClaim } from "../_shared/resendWebhook.ts";
import {
  DEPT_BY_LOCAL, isInboundEvent, isPauboxUrl, MAX_INBOUND_FILE_BYTES, PAUBOX_INBOUND_EVENT, readInbound, verifyPauboxSignature,
} from "../_shared/pauboxInbound.ts";

const reply = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const normSubject = (s: string) => s.replace(/^(\s*(re|fwd|fw)\s*:\s*)+/i, "").trim().toLowerCase();

Deno.serve(async (req) => {
  const SECRET = (Deno.env.get("PAUBOX_WEBHOOK_SECRET") ?? "").trim();
  const API_KEY = (Deno.env.get("PAUBOX_API_KEY") ?? "").trim();
  if (!SECRET) return reply(503, { error: "webhook_secret_not_configured" });
  const rawBody = await req.text();
  const signed = await verifyPauboxSignature({
    secret: SECRET, timestamp: req.headers.get("x-paubox-timestamp"), signature: req.headers.get("x-paubox-signature"), rawBody,
  });
  if (!signed) return reply(401, { error: "invalid_signature" });

  let event: any;
  try { event = JSON.parse(rawBody); } catch { return reply(400, { error: "bad_json" }); }
  if (!isInboundEvent(event)) {
    console.log("PAUBOX_INBOUND_IGNORED", String(event?.event_name ?? "").slice(0, 60));
    return reply(200, { ok: true, ignored: true });
  }
  const mail = readInbound(event);
  if (!event.id || !mail) {
    console.log("PAUBOX_INBOUND_UNREADABLE", JSON.stringify({ has_id: !!event.id, has_data: !!event?.payload?.data }));
    return reply(422, { ok: false, error: "unreadable_event" });
  }

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const claimId = `paubox:${event.id}`;
  const { error: claimErr } = await supabase.from("resend_webhook_seen").insert({ svix_id: claimId, event_type: PAUBOX_INBOUND_EVENT });
  if (claimErr) {
    if ((claimErr as { code?: string }).code !== "23505") return reply(503, { error: "replay_ledger_unavailable" });
    const { data: row } = await supabase.from("resend_webhook_seen").select("first_seen_at, completed_at").eq("svix_id", claimId).maybeSingle();
    if (row?.completed_at) return reply(200, { ok: true, duplicate: true });
    // Another run holds it, or died holding it. Ask for a retry until the claim is old enough to take over.
    if (!isStaleUnfinishedClaim(row as any, Date.now())) return reply(503, { error: "in_progress" });
    const { data: won } = await supabase.from("resend_webhook_seen").update({ first_seen_at: new Date().toISOString() })
      .eq("svix_id", claimId).is("completed_at", null).eq("first_seen_at", (row as any).first_seen_at).select("svix_id");
    if (!Array.isArray(won) || won.length !== 1) return reply(503, { error: "in_progress" });
  }

  const must = <T>(r: { data: T; error: unknown }, step: string): T => { if (r.error) throw new Error(step); return r.data; };
  try {
    const savedId = `paubox:${mail.emailId}`;
    const already = must(await supabase.from("communication_message").select("id").eq("resend_email_id", savedId).limit(1), "lookup") as unknown[] | null;
    let threadId: string | null = null;
    if (!already?.length) {
      // ── Which inbox ──
      let inboxType = "team", department = "support", assignedTo: string | null = null, routedTo = mail.ours[0], found = false;
      for (const a of mail.ours) {
        const dept = DEPT_BY_LOCAL[a.split("@")[0]];
        if (dept) { department = dept; routedTo = a; found = true; break; }
      }
      for (const a of found ? [] : mail.ours) {
        const ordinary = `${a.split("@")[0]}@inbox.sacseniorcarecrm.com`;
        if (!isPlainEmail(ordinary)) continue;
        const u = must(await supabase.from("user_profile").select("id").ilike("inbox_email", escapeLike(ordinary)).maybeSingle(), "person") as { id: string } | null;
        if (u?.id) { inboxType = "personal"; department = "personal"; assignedTo = u.id; routedTo = a; break; }
      }

      // ── Files first, so a run that is retried has written nothing yet ──
      const files: Record<string, unknown>[] = [];
      for (const att of mail.attachments) {
        const row: Record<string, unknown> = { filename: att.filename, content_type: att.contentType, size: att.size };
        const failed = (why: string) => files.push({ ...row, storage_path: null, download_status: "failed", download_error: why });
        if ((att.size ?? 0) > MAX_INBOUND_FILE_BYTES) { failed("Too big to copy into the CRM. Open it in Paubox."); continue; }
        if (!API_KEY || !isPauboxUrl(att.downloadUrl)) { failed("Could not be copied into the CRM. Open it in Paubox."); continue; }
        const r = await fetch(att.downloadUrl!, { headers: { Authorization: `Bearer ${API_KEY}` } });
        if (!r.ok) {
          await r.body?.cancel();
          if (r.status === 429 || r.status >= 500) throw new Error("file_download");
          failed("Could not be copied into the CRM. Open it in Paubox."); continue;
        }
        const bytes = new Uint8Array(await r.arrayBuffer());
        const clean = (s: string) => s.replace(/[^a-zA-Z0-9._-]/g, "_");
        const path = `inbound/paubox-${clean(mail.emailId)}/${clean(att.id)}-${clean(att.filename)}`;
        const up = await supabase.storage.from("communication-attachments")
          .upload(path, bytes, { contentType: att.contentType || "application/octet-stream", upsert: true });
        if (up.error) throw new Error("file_store");
        files.push({ ...row, size: att.size ?? bytes.length, storage_path: path, download_status: "downloaded" });
      }

      // ── Conversation: same subject, sender and inbox, as for ordinary mail ──
      const now = new Date().toISOString();
      const norm = normSubject(mail.subject);
      const preview = (mail.text || (mail.html ?? "").replace(/<[^>]+>/g, " ") || mail.subject).replace(/\s+/g, " ").trim().slice(0, 140);
      let find = supabase.from("communication_thread").select("id, message_count")
        .eq("normalized_subject", norm).eq("from_email", mail.fromEmail).eq("inbox_type", inboxType);
      find = inboxType === "team" ? find.eq("department_key", department) : find.eq("assigned_to", assignedTo);
      const existing = must(await find.order("last_message_at", { ascending: false }).limit(1).maybeSingle(), "find_thread") as { id: string; message_count: number | null } | null;
      if (existing?.id) threadId = existing.id;
      else {
        const t = must(await supabase.from("communication_thread").insert({
          inbox_type: inboxType, department_key: department, assigned_to: assignedTo, source_channel: "email",
          subject: mail.subject, normalized_subject: norm, status: "open", from_email: mail.fromEmail, contact_email: mail.fromEmail,
          to_email: routedTo, last_inbound_email: mail.fromEmail, last_message_at: now, last_message_preview: preview, message_count: 1,
        }).select("id").single(), "new_thread") as { id: string };
        threadId = t.id;
      }
      // to_email holds the protected address: that is what keeps every answer in this conversation protected.
      const msg = must(await supabase.from("communication_message").insert({
        thread_id: threadId, channel: "email", direction: "inbound", from_email: mail.fromEmail, from_name: mail.fromName,
        to_email: routedTo, cc_email: mail.ccEmail, subject: mail.subject, body_text: mail.text, body_html: mail.html,
        message_id: mail.messageId, resend_email_id: savedId, attachment_count: files.length,
      }).select("id").single(), "message") as { id: string };

      // The email is filed. What follows is reported but never makes Paubox send it again.
      if (existing?.id) {
        const { error } = await supabase.from("communication_thread").update({
          last_message_at: now, last_message_preview: preview, last_inbound_email: mail.fromEmail,
          message_count: (existing.message_count ?? 0) + 1, status: "open",
        }).eq("id", existing.id);
        if (error) console.log("PAUBOX_INBOUND_THREAD_UPDATE_FAILED");
      }
      if (files.length) {
        const { error } = await supabase.from("communication_attachment").insert(files.map((f) => ({ ...f, message_id: msg.id })));
        if (error) console.log("PAUBOX_INBOUND_ATTACHMENT_ROWS_FAILED", files.length);
      }
      await supabase.from("resend_inbound_webhook_log").insert({
        email_id: savedId, event_type: PAUBOX_INBOUND_EVENT, from_email: mail.fromEmail, to_email: routedTo,
        payload: { provider: "paubox", attachments: files.length }, routed_inbox_type: inboxType,
        routed_department_key: department, routed_assigned_to: assignedTo, thread_id: threadId, status: "processed",
      });
    }
    await supabase.from("resend_webhook_seen").update({ completed_at: new Date().toISOString() }).eq("svix_id", claimId);
    return reply(200, { ok: true, thread_id: threadId });
  } catch (e) {
    console.log("PAUBOX_INBOUND_FAILED", (e as Error).message);
    await supabase.from("resend_webhook_seen").delete().eq("svix_id", claimId);
    return reply(500, { error: "not_filed" });
  }
});
