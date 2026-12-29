/**
 * The "Ask the Navigator for an update" email on the MasterCare Long-Term card. The email is built and sent ONLY by the
 * edge function mc-navigator-update (route `mcNavigatorUpdate`); nothing here touches a table. The function answers
 * HTTP 200 with { success, error? }; a refusal is turned into a thrown Error carrying the server's own sentence.
 */
import { base44 } from "@/api/base44Client";

function must(resp) {
  const data = resp?.data;
  if (!data || data.success !== true) throw new Error(data?.error || "The Navigator email could not be prepared.");
  return data;
}

/** True when the card should offer the button: Wrap submitted, not approved, a Navigator email on file. */
export function canAskNavigatorForUpdate(track) {
  return !!(track && track.wrap_submitted_at && !track.wrap_approved_at && String(track.navigator_email ?? "").trim());
}

export async function previewNavigatorUpdate({ leadId, note, testMode }) {
  const resp = await base44.functions.invoke("mcNavigatorUpdate", {
    action: "preview", lead_id: leadId, note: note || "", test_mode: !!testMode,
  });
  return must(resp).preview;
}

export async function sendNavigatorUpdate({ leadId, note, testMode, sendId }) {
  const resp = await base44.functions.invoke("mcNavigatorUpdate", {
    action: "send", lead_id: leadId, note: note || "", test_mode: !!testMode, send_id: sendId,
  });
  return must(resp);
}
