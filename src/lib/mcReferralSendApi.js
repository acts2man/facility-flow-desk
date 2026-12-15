/**
 * MasterCare Long-Term referral and Wrap packet emails - every call the card makes, in one place. `packet` is
 * "referral" (default) or "wrap"; the same edge function sends both.
 *
 * NOTHING HERE TOUCHES A TABLE. mc_lt_send_log is RLS-on with no policy and no grant to any client role
 * (migration 20261201012000), so the log is read only through the SECURITY DEFINER reader below, and the email is sent
 * only by the edge function mc-referral-send (route `mcReferralSend` in src/api/base44Client.js).
 * `mcReferralSendApi.test.js` fails if this file names any other RPC, route or table.
 *
 * The edge function answers HTTP 200 with { success, error? } for every business outcome, so a refusal arrives as
 * data, not a thrown error; helpers here turn `success:false` into a thrown Error carrying the server's own sentence.
 * A failure to even reach the function still throws as usual.
 */
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";

function must(resp) {
  const data = resp?.data;
  if (!data || data.success !== true) {
    const err = new Error(data?.error || "The referral email could not be prepared.");
    err.alreadySent = data?.already_sent === true;
    err.inProgress = data?.in_progress === true;
    throw err;
  }
  return data;
}

/**
 * What a send would send, exactly as the server resolved it: { from, to, cc, reply_to, subject, body, attachment,
 * already_sent, live_enabled, test_mode, ... }. Sends and writes nothing.
 */
export async function previewReferral({ leadId, note, testMode, documentId, packet = "referral" }) {
  const resp = await base44.functions.invoke("mcReferralSend", {
    action: "preview",
    packet,
    lead_id: leadId,
    note: note || "",
    test_mode: !!testMode,
    document_id: documentId || undefined,
  });
  return must(resp).preview;
}

/**
 * Send it. `resend` must be true to send again after a real send. `sendId` is the stable id of THIS send (newSendId(),
 * made once per dialog opening and again whenever the owner test box changes): the same id retried can never email twice. Resolves with the server's answer
 * ({ sent_to, cc, test_mode, already_recorded?, record_error? ... }); throws with the server's sentence when it refuses.
 */
export async function sendReferral({ leadId, note, testMode, documentId, documentIds, resend, sendId, packet = "referral" }) {
  const resp = await base44.functions.invoke("mcReferralSend", {
    action: "send",
    packet,
    lead_id: leadId,
    note: note || "",
    test_mode: !!testMode,
    document_id: documentId || undefined,
    // Wrap packet: the exact documents the preview showed; the server refuses a different set.
    document_ids: Array.isArray(documentIds) ? documentIds : undefined,
    resend: !!resend,
    send_id: sendId,
  });
  return must(resp);
}

/** The lead's send log, newest first, as an array. */
export async function fetchSendLog(leadId) {
  const { data, error } = await supabase.rpc("mc_lt_send_log_list", { p_lead_id: leadId });
  if (error) throw error;
  return Array.isArray(data?.sends) ? data.sends : [];
}
