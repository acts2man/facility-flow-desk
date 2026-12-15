/**
 * mc-referral-send (Supabase Edge Function) - emails the MasterCare Long-Term REFERRAL packet, or (packet: "wrap") the
 * WRAP packet, to MasterCare.
 *
 * WRAP PACKET (added 2026-12-15). `packet: "wrap"` sends the lead's own Wrap packet uploads (_shared/mcWrapSend.ts): the
 * newest LIC 602A, Rate Justification letter, Discharge paperwork and Medications list, and EVERY proof-of-income /
 * charity letter and "Other" file. LIC 602A, Rate Justification and proof of income are required. Allowed only at the
 * Submit Wrap Packet stage. Same callers, same To / CC / Reply-To, same size rules, lock, test mode and live switch as
 * the referral; it is recorded by mc_lt_record_wrap_send (kind 'wrap' in mc_lt_send_log), which stamps
 * wrap_submitted_at/by. The request names the documents it previewed (document_ids); a different set is refused.
 * Without `packet` (or "referral") everything below is exactly the referral send as before.
 *
 * Invoked from the lead page's MasterCare Long-Term card:
 *   base44.functions.invoke("mcReferralSend", { action, lead_id, document_id?, note?, test_mode?, resend? })
 *     -> FUNCTION_ROUTES.mcReferralSend = { edge: "mc-referral-send" }
 *
 * DEPLOYED ON MERGE (declared in supabase/config.toml since 2026-12-15, verify_jwt = true). It needs the secrets RESEND_API_KEY (the same key submit-wrap-packet uses) and, to allow REAL sends,
 * MC_REFERRAL_LIVE_SEND=on. Without that secret every real send is refused and only the owner's test send works.
 *
 * TWO ACTIONS, same checks, same server-side resolution:
 *   preview  - returns exactly what a send would send: To, CC, Reply-To, From, subject, body, attachment name and size,
 *              whether a real send was already made, whether live sending is switched on. Sends and writes nothing.
 *   send     - sends it through Resend, then records it (mc_lt_send_log + referral_sent_at/by + one track event).
 *
 * NOTHING ABOUT THE RECIPIENT COMES FROM THE REQUEST. To = payer_alias.wrap_packet_submission_email of the lead's
 * MasterCare Long-Term payer alias; CC = the two constants in _shared/mcReferralSend.ts; the attachment is the lead's
 * newest `mc_referral` lead_document, and only an object in this project's own `resident-documents` /
 * `discharge-paperwork` bucket is ever signed or attached (same guards as submit-wrap-packet).
 *
 * WHO MAY CALL. Checked BEFORE the body is read and before the service-role client exists, with the shared caller check
 * (_shared/wrapPacketAccess.ts) given the MasterCare Long-Term track roles: placement_agent,
 * resident_services_coordinator, executive_director, app_manager, office_manager (PRIMARY role). Anyone else gets
 * { success:false, error:"Not allowed..." } at HTTP 200. The lead must be MasterCare Long-Term (payer alias canonical
 * 'mastercare_long_term'). The database re-checks both inside mc_lt_record_referral_send().
 *
 * TEST MODE (owner only - user_profile.id of the owner): To = the owner's own login email, NO CC, "[TEST]" subject and a
 * banner. Nothing reaches MasterCare. It still writes the log row, stamps referral_sent_at/by and writes the event (the
 * proof the owner asked for), marked test_mode. A REAL send is refused until the secret MC_REFERRAL_LIVE_SEND is "on".
 *
 * SIZE AND SPLITTING (_shared/emailBatching.ts, shared with the Wrap packet): 18 MB of RAW attachment per email. Over that
 * in total -> the documents are split across N emails (same To / CC / Reply-To, subject " (k of N)"); the preview says
 * "this will send as N emails". A single file over 18 MB, or one whose size cannot be read, BLOCKS the send. There is
 * no fallback to download links.
 *
 * ORDER, per email, so a refusal never follows a send: dry run of mc_lt_record_referral_send (every database rule,
 * nothing written) -> Resend -> the real record. referral_sent_at/by is stamped by the record of the LAST email only:
 * if email k of N fails, emails 1..k-1 stay logged, the track is NOT stamped, and the answer names the failed email.
 * Pressing send again continues from the failed email in the SAME send (same group), never repeating a logged one.
 * If Resend accepts the FINAL email and the record then fails, the answer is success:true with record_error (every email
 * is out; reporting failure would invite a duplicate) and the track is left unstamped; for an earlier email it is a
 * failure that says the email WAS sent and must not be repeated. The Resend message id goes to the function log.
 *
 * THE ATTACHMENT MUST BE THIS LEAD'S OWN FILE (review of #1285). lead_document.file_url is client-written, so before
 * anything is signed the object must be exactly resident-documents/<this lead's id>/<file> (isOwnLeadObject); anything
 * else is refused in plain words. The database holds the same rule (lead_document_mc_referral_own_folder_check).
 *
 * ONE SEND AT A TIME PER LEAD. A "send" first takes the per-lead lock (mc_lt_send_lock_acquire, atomic) BEFORE it reads the
 * send log, and releases it in `finally` on every path, so two requests cannot both pass the dry run. A lock a crashed
 * run left behind expires after 10 minutes. If the lock cannot be taken or checked, nothing is sent.
 *
 * ONE SEND, ONE KEY. The dialog sends a stable `send_id` (new each time the dialog opens, and again whenever the owner's
 * test checkbox changes). It becomes the send group, and each email goes to Resend with Idempotency-Key = hash(lead,
 * document(s), send id, email number, test mode, To, CC) - a test email and a live email never share a key. A retry of the same
 * send therefore cannot email twice: if the log already holds that send complete the answer is "already recorded" and
 * nothing is sent; if Resend already accepted that key (409 invalid_idempotent_request - our re-signed attachment link
 * differs on every attempt, and Resend does not store failed requests) the email is NOT sent again and the handler goes on
 * to record it like any other send, with no message id (a plain success - NOT the `already_recorded` answer, which is
 * only given when the send log already holds that send complete); 409 concurrent_idempotent_requests means the first is still running, so we stop.
 *
 * WARNING, NOT A BLOCK: when the track already says "referral sent" but the send log has no real send (an older manual
 * advance), the preview says so (referral_marked_sent). A stamp made only by an owner TEST send does not warn.
 *
 * CONTRACT: every response is HTTP 200 { success, error?, ... } so the specific message reaches the toast.
 */
import { createClient } from "jsr:@supabase/supabase-js@2";
import { authorizeWrapPacketCaller } from "../_shared/wrapPacketAccess.ts";
import { isOwnSignedUrl, ownStorageHost, parseOwnStorageObject } from "../_shared/wrapPacketGuards.ts";
import {
  attachmentName,
  buildEmailPlan,
  cleanName,
  cleanNote,
  isOwner,
  isOwnLeadObject,
  isPlainAddress,
  MC_LT_REFERRAL_ROLES,
  NOT_ALLOWED_BODY,
  NOT_OWN_DOCUMENT_MESSAGE,
  partEmail,
  pickCurrentDoc,
  SEND_ID_MISSING_MESSAGE,
  SEND_IN_PROGRESS_MESSAGE,
  SEND_LOCK_UNAVAILABLE_MESSAGE,
  sendIdempotencyKey,
  stageAllowsSend,
} from "../_shared/mcReferralSend.ts";
import { partFailureMessage, planBatches, runParts, type BatchItem } from "../_shared/emailBatching.ts";
import {
  missingRequired,
  pickWrapDocs,
  sameDocumentSet,
  WRAP_NOT_OWN_DOCUMENT_MESSAGE,
  wrapStageAllowsSend,
} from "../_shared/mcWrapSend.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Resend fetches the attachment right after we hand over the link.
const SIGNED_URL_TTL_SECONDS = 60 * 60;

const json = (body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status: 200, headers: { ...CORS, "Content-Type": "application/json" } });

// Byte size of a signed URL without downloading it: HEAD content-length, else a 1-byte ranged GET's content-range total.
// null when neither says (the send is then blocked, never guessed).
async function contentLength(url: string): Promise<number | null> {
  try {
    const resp = await fetch(url, { method: "HEAD" });
    if (resp.ok) {
      const n = Number(resp.headers.get("content-length"));
      if (resp.headers.get("content-length") != null && Number.isFinite(n) && n >= 0) return n;
    }
  } catch (_e) { /* fall through to the ranged GET */ }
  try {
    const resp = await fetch(url, { method: "GET", headers: { Range: "bytes=0-0" } });
    const total = /\/(\d+)\s*$/.exec(resp.headers.get("content-range") ?? "")?.[1];
    // cancel the (1 byte) body so the connection is released
    await resp.body?.cancel().catch(() => {});
    return total != null ? Number(total) : null;
  } catch (_e) {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  // ── Caller check: BEFORE the body, BEFORE the service-role client. Never throws. ──────────────────────────────────
  const access = await authorizeWrapPacketCaller({
    authHeader: req.headers.get("Authorization"),
    userClientFor: (token) => createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } },
    ) as any,
    roles: MC_LT_REFERRAL_ROLES,
  });
  if (!access.ok) {
    console.warn(`[mc-referral-send] refused: ${access.reason}`);
    return json({ ...NOT_ALLOWED_BODY });
  }

  // The per-lead send lock: held from before the log is read until the answer is built; released in `finally`.
  let lock: { client: any; leadId: string; sendId: string } | null = null;
  try {
    const payload = await req.json().catch(() => ({}));
    const action = String(payload?.action ?? "");
    if (action !== "preview" && action !== "send") return json({ success: false, error: "Unknown action." });
    const packetRaw = payload?.packet == null ? "referral" : String(payload.packet);
    if (packetRaw !== "referral" && packetRaw !== "wrap") return json({ success: false, error: "Unknown packet." });
    const packet = packetRaw as "referral" | "wrap";
    const isWrap = packet === "wrap";
    const word = isWrap ? "Wrap packet" : "referral";
    const leadId = String(payload?.lead_id ?? "");
    if (!UUID.test(leadId)) return json({ success: false, error: "lead_id is required." });
    // The stable id of THIS send (the dialog makes a new one each time it opens). Required for a send, unused by preview.
    const sendId = String(payload?.send_id ?? "").toLowerCase();
    if (action === "send" && !UUID.test(sendId)) return json({ success: false, error: SEND_ID_MISSING_MESSAGE });
    const wantTest = payload?.test_mode === true;
    if (wantTest && !isOwner(access.userId)) {
      console.warn(`[mc-referral-send] refused: test mode asked by a non-owner (${access.userId})`);
      return json({ success: false, error: "Test mode is for the owner only." });
    }
    const noteResult = cleanNote(payload?.note);
    if ("error" in noteResult) return json({ success: false, error: noteResult.error });

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const resendKey = Deno.env.get("RESEND_API_KEY");
    if (!supabaseUrl || !serviceKey) return json({ success: false, error: "Server misconfigured: missing Supabase service-role env." });
    if (action === "send" && !resendKey) return json({ success: false, error: "Server misconfigured: missing RESEND_API_KEY." });
    const liveEnabled = Deno.env.get("MC_REFERRAL_LIVE_SEND") === "on";

    const supabase = createClient(supabaseUrl, serviceKey);

    // ── The lead, and that it is MasterCare Long-Term ─────────────────────────────────────────────────────────────
    const { data: lead, error: lErr } = await supabase
      .from("lead").select("id, first_name, last_name, payer_alias_id").eq("id", leadId).maybeSingle();
    if (lErr) throw lErr;
    if (!lead) return json({ success: false, error: "Lead not found." });

    const { data: alias, error: aErr } = lead.payer_alias_id
      ? await supabase.from("payer_alias").select("id, canonical, wrap_packet_submission_email").eq("id", lead.payer_alias_id).maybeSingle()
      : { data: null, error: null };
    if (aErr) throw aErr;
    if (String(alias?.canonical ?? "").trim().toLowerCase() !== "mastercare_long_term") {
      return json({ success: false, error: "This lead is not on MasterCare Long-Term. The referral email is for MasterCare Long-Term leads only." });
    }
    const aliasEmail = String(alias?.wrap_packet_submission_email ?? "").trim();
    if (!isPlainAddress(aliasEmail)) {
      return json({ success: false, error: "No MasterCare submission address is on file. Set it on the MasterCare Long-Term payer alias." });
    }

    // ── The track and its stage ───────────────────────────────────────────────────────────────────────────────────
    const { data: track, error: tErr } = await supabase
      .from("mc_lt_track").select("id, stage, referral_sent_at, wrap_submitted_at").eq("lead_id", leadId).maybeSingle();
    if (tErr) throw tErr;
    if (!track) return json({ success: false, error: "This lead has no MasterCare Long-Term track yet. Start it first." });
    if (!isWrap && !stageAllowsSend(track.stage)) {
      return json({ success: false, error: "Move the track to Submit Referral Packet before sending the referral." });
    }
    if (isWrap && !wrapStageAllowsSend(track.stage)) {
      return json({ success: false, error: "The Wrap packet can only be sent while the track is at Submit Wrap Packet." });
    }

    // ── The referral document: the newest mc_referral row of THIS lead ────────────────────────────────────────────
    const { data: docs, error: dErr } = await supabase.from("lead_document").select("*").eq("lead_id", leadId);
    if (dErr) throw dErr;
    let selected: Record<string, unknown>[];
    if (isWrap) {
      selected = pickWrapDocs(docs as Record<string, unknown>[]);
      const missing = missingRequired(selected);
      if (missing.length > 0) {
        return json({ success: false, blocked: "missing_required", missing, error: `Upload these first: ${missing.join(", ")}.` });
      }
      if (payload?.document_ids != null && !sameDocumentSet(payload.document_ids, selected.map((d) => String(d.id)))) {
        return json({ success: false, error: "The Wrap packet documents changed. Review the preview again." });
      }
    } else {
      const doc = pickCurrentDoc(docs as Record<string, unknown>[]);
      if (!doc) return json({ success: false, error: "Upload the MasterCare referral document first." });
      if (payload?.document_id && String(payload.document_id) !== String(doc.id)) {
        return json({ success: false, error: "A newer referral document was uploaded. Review the preview again." });
      }
      // The referral is the one current document; the splitting below is written for any number (the Wrap packet).
      selected = [doc];
    }
    const ownHost = ownStorageHost(supabaseUrl);
    const signedById = new Map<string, string>();
    const items: BatchItem[] = [];
    for (const d of selected) {
      const parsed = parseOwnStorageObject(String(d.file_url), ownHost);
      if (!parsed) return json({ success: false, error: `Could not prepare the ${word} document. Re-upload it and try again.` });
      // Only THIS lead's own file is ever signed: bucket resident-documents, <lead id>/<file>. Nothing about the file is said.
      if (!isOwnLeadObject(parsed, leadId)) {
        console.warn(`[mc-referral-send] refused: a ${word} document is not under lead ${leadId}'s own folder (caller ${access.userId})`);
        return json({ success: false, blocked: "not_lead_document", error: isWrap ? WRAP_NOT_OWN_DOCUMENT_MESSAGE : NOT_OWN_DOCUMENT_MESSAGE });
      }
      const { data: signedData, error: sErr } = await supabase.storage
        .from(parsed.bucket).createSignedUrl(parsed.path, SIGNED_URL_TTL_SECONDS);
      const signedRaw = signedData?.signedUrl ?? "";
      const signed = signedRaw.startsWith("http") ? signedRaw : `${supabaseUrl.replace(/\/$/, "")}${signedRaw.startsWith("/") ? "" : "/"}${signedRaw}`;
      if (sErr || !signedRaw || !isOwnSignedUrl(signed, ownHost)) {
        return json({ success: false, error: `Could not prepare the ${word} document. Re-upload it and try again.` });
      }
      signedById.set(String(d.id), signed);
      items.push({ id: String(d.id), name: attachmentName(d), bytes: await contentLength(signed) });
    }
    // Size rules: a single file over the limit, or an unreadable size, BLOCKS. No link fallback.
    const batches = planBatches(items);
    if (!batches.ok) return json({ success: false, blocked: batches.reason, error: batches.error });

    // ── The sender ────────────────────────────────────────────────────────────────────────────────────────────────
    const { data: me } = await supabase
      .from("user_profile").select("first_name, last_name, display_name, email").eq("id", access.userId).maybeSingle();
    const senderName =
      cleanName(me?.display_name) || cleanName(`${me?.first_name ?? ""} ${me?.last_name ?? ""}`) ||
      cleanName(String(access.email).split("@")[0]);

    const plan = buildEmailPlan({
      aliasEmail, ownerEmail: access.email, testMode: wantTest,
      firstName: lead.first_name, lastName: lead.last_name, senderName, note: noteResult.note, packet,
    });
    const N = batches.partCount;
    const mails = batches.parts.map((group, i) => {
      const m = partEmail(plan, { senderName, note: noteResult.note, partNo: i + 1, partCount: N });
      return { part_no: i + 1, subject: m.subject, text: m.text, items: group };
    });

    // ── A real send needs live sending switched on; refuse BEFORE taking the lock ─────────────────────────────────
    if (action === "send" && !plan.test_mode && !liveEnabled) {
      return json({
        success: false,
        error: "Live sending to MasterCare is not switched on yet. The owner approves the first real send; use the test send until then.",
      });
    }

    // ── ONE SEND AT A TIME: take the lock BEFORE the log is read, so two requests cannot both pass the dry run ──
    if (action === "send") {
      const got = await supabase.rpc("mc_lt_send_lock_acquire", {
        p_lead_id: leadId, p_actor: access.userId, p_send_group: sendId, p_test_mode: plan.test_mode,
      });
      if (got.error || !got.data?.ok) {
        console.error(`[mc-referral-send] could not take the send lock: ${got.error?.message ?? "no answer"}`);
        return json({ success: false, error: SEND_LOCK_UNAVAILABLE_MESSAGE });
      }
      if (!got.data.acquired) return json({ success: false, in_progress: true, error: SEND_IN_PROGRESS_MESSAGE });
      lock = { client: supabase, leadId, sendId };
    }

    // ── Earlier sends of this lead ────────────────────────────────────────────────────────────────────────────────
    // A send is COMPLETE when every one of its emails is logged. Only a complete real send counts as "already sent"; a
    // real send that stopped part-way is the one a new press of send RESUMES.
    const { data: allPriorRows, error: pErr } = await supabase
      .from("mc_lt_send_log")
      .select("id, kind, sent_at, sent_by, test_mode, send_group, part_no, part_count, document_ids, stamped_track")
      .eq("lead_id", leadId);
    if (pErr) throw pErr;
    // Only this packet's sends count (a row with no kind is an older referral row).
    const priorRows = (allPriorRows ?? []).filter((r: Record<string, any>) => String(r.kind ?? "referral") === packet);
    const groups = new Map<string, Record<string, any>[]>();
    for (const r of (priorRows ?? []) as Record<string, any>[]) {
      if (r.test_mode !== false) continue;
      const g = groups.get(String(r.send_group)) ?? [];
      g.push(r);
      groups.set(String(r.send_group), g);
    }
    const lastSent = (g: Record<string, any>[]) => g.map((r) => String(r.sent_at)).sort().pop() as string;
    const complete = [...groups.entries()].filter(([, g]) => g.length >= Number(g[0].part_count));
    const incomplete = [...groups.entries()].filter(([, g]) => g.length < Number(g[0].part_count));
    complete.sort((a, b) => lastSent(b[1]).localeCompare(lastSent(a[1])));
    incomplete.sort((a, b) => lastSent(b[1]).localeCompare(lastSent(a[1])));
    const lastComplete = complete[0]?.[1] ?? null;
    const alreadySent = lastComplete
      ? { sent_at: lastSent(lastComplete), sent_by: lastComplete[0].sent_by, part_count: Number(lastComplete[0].part_count) }
      : null;

    // The track says "referral sent" but the log has no real send: an older manual advance. WARN only - never blocks. A
    // stamp that only an owner TEST send made is not a warning.
    const stampedByTestOnly = (priorRows ?? []).some((r: Record<string, any>) => r.test_mode === true && r.stamped_track === true);
    const trackStamp = isWrap ? track.wrap_submitted_at : track.referral_sent_at;
    const referralMarkedSent = trackStamp && !alreadySent && !stampedByTestOnly
      ? { at: trackStamp }
      : null;

    // Resume only a send whose logged emails are exactly what this plan would send for those emails.
    const sameAsPlan = (rows: Record<string, any>[]) => {
      const sorted = [...rows].sort((a, b) => Number(a.part_no) - Number(b.part_no));
      return Number(sorted[0].part_count) === N && sorted.every((r, i) =>
        Number(r.part_no) === i + 1 &&
        JSON.stringify([...(r.document_ids ?? [])].sort()) === JSON.stringify(mails[i].items.map((it) => it.id).sort()));
    };
    let resume: { send_group: string; done: number } | null = null;
    // An unfinished real send that CANNOT be continued (different documents or a different number of emails) does not
    // block anything - it is reported in the preview and a fresh send starts - but nobody is surprised by it.
    let staleUnfinished: { parts_done: number; part_count: number } | null = null;
    if (!plan.test_mode && incomplete.length > 0) {
      const [grp, rows] = incomplete[0];
      if (sameAsPlan(rows)) resume = { send_group: grp, done: rows.length };
      else staleUnfinished = { parts_done: rows.length, part_count: Number(rows[0].part_count) };
    }

    if (action === "preview") {
      return json({
        success: true,
        preview: {
          from: plan.from, to: plan.to, cc: plan.cc, reply_to: plan.reply_to, test_mode: plan.test_mode,
          intended_to: plan.intended_to, intended_cc: plan.intended_cc,
          part_count: N, total_bytes: batches.totalBytes, limit_bytes: batches.limitBytes,
          parts: mails.map((m) => ({
            part_no: m.part_no, subject: m.subject, body: m.text,
            bytes: m.items.reduce((n, it) => n + (it.bytes as number), 0),
            attachments: m.items.map((it) => ({ document_id: it.id, name: it.name, size_bytes: it.bytes })),
          })),
          already_sent: alreadySent,
          referral_marked_sent: referralMarkedSent,
          resume: resume ? { parts_done: resume.done, part_count: N } : null,
          stale_unfinished: staleUnfinished,
          live_enabled: liveEnabled, owner: isOwner(access.userId), packet,
          document_ids: selected.map((d) => String(d.id)),
        },
      });
    }

    // ── SEND ──────────────────────────────────────────────────────────────────────────────────────────────────────
    // (live sending was checked, and the lock taken, above)
    // A RETRY of a send this dialog already made: the id is the send group. Complete -> say so and send nothing; unfinished
    // -> continue exactly that send. This comes BEFORE "already sent", which the same send's own log rows would trip.
    let continuingOwnSend = false;
    const ownRows = (priorRows ?? []).filter((r: Record<string, any>) => String(r.send_group).toLowerCase() === sendId);
    if (ownRows.length > 0) {
      const ownTest = ownRows[0].test_mode === true;
      const ownComplete = ownRows.length >= Number(ownRows[0].part_count);
      if (ownTest !== plan.test_mode) {
        return json({ success: false, error: "This send was started differently. Reload the page and open the send dialog again." });
      }
      if (ownComplete) {
        return json({
          success: true, already_recorded: true, sent_to: plan.to, cc: plan.cc, test_mode: plan.test_mode,
          part_count: Number(ownRows[0].part_count),
        });
      }
      if (ownTest) return json({ success: false, error: "That test send did not finish. Open the send dialog again for a new test." });
      if (!sameAsPlan(ownRows)) {
        return json({ success: false, error: "This send changed since it started. Reload the page and open the send dialog again." });
      }
      resume = { send_group: sendId, done: ownRows.length };
      continuingOwnSend = true;
    }
    if (!plan.test_mode && alreadySent && !continuingOwnSend && payload?.resend !== true) {
      return json({ success: false, already_sent: true, error: `The ${word} was already sent. Confirm Resend to send it again.` });
    }

    // The send group IS the stable send id (so the log, the lock and the Resend key all name the same send); an earlier
    // unfinished send of this lead keeps its own group.
    const sendGroup = resume?.send_group ?? sendId;
    const recorder = isWrap ? "mc_lt_record_wrap_send" : "mc_lt_record_referral_send";
    const argsFor = (k: number) => {
      const m = mails[k - 1];
      return {
        p_lead_id: leadId, p_actor: access.userId,
        p_to: plan.to[0], p_cc: plan.cc, p_reply_to: plan.reply_to, p_subject: m.subject, p_body: m.text,
        p_note: noteResult.note || null,
        p_document_ids: m.items.map((it) => it.id), p_document_names: m.items.map((it) => it.name),
        p_test_mode: plan.test_mode, p_resend: payload?.resend === true,
        p_intended_to: plan.intended_to, p_intended_cc: plan.intended_cc,
        p_send_group: sendGroup, p_part_no: k, p_part_count: N,
      };
    };

    const run = await runParts({
      partCount: N,
      firstPart: (resume?.done ?? 0) + 1,
      // Dry run first: every database rule, nothing written. A refusal stops THIS email from going out.
      check: async (k) => {
        const dry = await supabase.rpc(recorder, { ...argsFor(k), p_resend_message_id: null, p_dry_run: true });
        return dry.error ? { ok: false, error: dry.error.message } : { ok: true };
      },
      send: async (k) => {
        const m = mails[k - 1];
        const idempotencyKey = await sendIdempotencyKey({
          leadId, documentIds: m.items.map((it) => it.id), sendGroup, partNo: k,
          testMode: plan.test_mode, to: plan.to, cc: plan.cc, packet,
        });
        const sendResp = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
          body: JSON.stringify({
            from: plan.from, to: plan.to, ...(plan.cc.length ? { cc: plan.cc } : {}),
            reply_to: plan.reply_to, subject: m.subject, text: m.text,
            attachments: m.items.map((it) => ({ filename: it.name, path: signedById.get(it.id) })),
          }),
        });
        if (sendResp.status === 409) {
          const body409 = await sendResp.json().catch(() => ({} as Record<string, unknown>));
          const name409 = String((body409 as Record<string, unknown>)?.name ?? "");
          if (name409 === "invalid_idempotent_request") {
            // Resend only stores a request it ACCEPTED, and the key is ours alone: this key was already accepted (our
            // attachment link is re-signed per attempt, so the body differs). The email is out; do NOT send it again.
            console.warn(`[mc-referral-send] email ${k} of ${N}: Resend already accepted this send's key; not sending again`);
            return { ok: true, messageId: null };
          }
          if (name409 === "concurrent_idempotent_requests") {
            return { ok: false, error: "the first attempt at this email is still being processed. Wait a minute, then check the Referral sends list before trying again." };
          }
        }
        if (!sendResp.ok) {
          const detail = await sendResp.text().catch(() => "");
          console.error(`[mc-referral-send] Resend failed on email ${k} of ${N}: ${sendResp.status}: ${detail}`);
          return { ok: false, error: `HTTP ${sendResp.status}.${detail ? ` ${detail.slice(0, 300)}` : ""}` };
        }
        const sent = await sendResp.json().catch(() => ({}));
        return { ok: true, messageId: typeof sent?.id === "string" ? sent.id : null };
      },
      record: async (k, messageId) => {
        const rec = await supabase.rpc(recorder, { ...argsFor(k), p_resend_message_id: messageId, p_dry_run: false });
        if (rec.error) {
          console.error(`[mc-referral-send] SENT email ${k} of ${N} (resend id ${messageId}) but the record failed: ${rec.error.message}`);
          return { ok: false, error: rec.error.message };
        }
        return { ok: true, data: rec.data };
      },
    });

    if (!run.ok) {
      const error = partFailureMessage(run);
      console.warn(`[mc-referral-send] stopped at email ${run.failedPart} of ${N} (${run.step}): ${run.error}`);
      // Every email is out and only the FINAL record is missing: report the send as made, with the record error, so
      // nobody sends it again. Anything else is a failure that names the email.
      if (run.allEmailsOut) {
        return json({ success: true, sent_to: plan.to, cc: plan.cc, test_mode: plan.test_mode, part_count: N, resend_message_ids: run.messageIds, record_error: `${error} The ${word} is not marked as sent.` });
      }
      return json({ success: false, failed_part: run.failedPart, part_count: N, part_emailed: run.emailed, error });
    }
    const last = run.last as Record<string, any> | null;
    return json({
      success: true, sent_to: plan.to, cc: plan.cc, test_mode: plan.test_mode, part_count: N,
      resend_message_ids: run.messageIds, log_id: last?.log_id ?? null, stamped: last?.stamped ?? null,
    });
  } catch (e) {
    console.error("[mc-referral-send] unhandled error:", e);
    return json({ success: false, error: (e as Error)?.message || String(e) });
  } finally {
    // Always let go of the lock, on every path (success, refusal, failure, exception).
    if (lock) {
      try {
        const rel = await lock.client.rpc("mc_lt_send_lock_release", { p_lead_id: lock.leadId, p_send_group: lock.sendId });
        if (rel?.error) console.error(`[mc-referral-send] could not release the send lock: ${rel.error.message}`);
      } catch (e) {
        console.error("[mc-referral-send] could not release the send lock:", e);
      }
    }
  }
});
