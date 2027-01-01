/**
 * Send for signature (PandaDoc) - every call the screens make. The edge function pandadoc-send does the sending;
 * esign_request is read only through the SECURITY DEFINER reader esign_request_list (the table has no client grant).
 */
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";

function must(resp) {
  const data = resp?.data;
  if (!data || data.success !== true) {
    const err = new Error(data?.error || "Could not reach the signing service.");
    err.alreadySent = data?.already_sent === true;
    throw err;
  }
  return data;
}

/** Which signing spots a generated form has: { document_name, roles_present: [role], spots: {role: [kind]} }. */
export async function previewSignature({ source, documentId, generated }) {
  return must(await base44.functions.invoke("pandadocSend", { action: "preview", source, document_id: documentId, generated: !!generated }));
}

/** The same for a whole packet: several generated forms in ONE request (SignWell only). documentIds = generated_form ids. */
export async function previewPacketSignature({ source, documentIds, packetName }) {
  return must(await base44.functions.invoke("pandadocSend", { action: "preview", source, document_ids: documentIds, packet_name: packetName || undefined }));
}

export async function sendPacketForSignature({ source, documentIds, packetName, recipients, message, resend, sender }) {
  return must(await base44.functions.invoke("pandadocSend", {
    action: "send", source, document_ids: documentIds, packet_name: packetName || undefined, recipients, message: message || undefined, resend: !!resend, sender: sender || undefined,
  }));
}

/** recipients: { resident?, responsible_party?, administrator? } each { name, email }. */
export async function sendForSignature({ source, documentId, recipients, message, resend, generated, sender }) {
  return must(await base44.functions.invoke("pandadocSend", {
    action: "send", source, document_id: documentId, generated: !!generated, recipients, message: message || undefined, resend: !!resend, sender: sender || undefined,
  }));
}

/** Ask PandaDoc where this person's requests stand and file any signed copy: { filed, updated, checked, note }. */
export async function checkSignedCopies({ residentId, leadId }) {
  return must(await base44.functions.invoke("pandadocSend", { action: "sync", resident_id: residentId || undefined, lead_id: leadId || undefined }));
}

/** The signing requests of a resident or a lead, newest first. */
export async function listSignatureRequests({ residentId, leadId }) {
  const { data, error } = await supabase.rpc("esign_request_list", {
    p_resident_id: residentId || null,
    p_lead_id: leadId || null,
  });
  if (error) throw error;
  return data || [];
}

export const STATUS_LABEL = {
  sent: "Waiting for signatures", viewed: "Opened, not signed yet", waiting_approval: "Waiting for approval",
  completed: "Signed", declined: "Declined", expired: "Expired", voided: "Canceled", error: "Problem",
};

/** The generated admission forms on file for a resident or a lead (they are not in Documents): [{ id, form, label, file_url, created_at }]. */
export async function listGeneratedForms({ residentId, leadId }) {
  const data = must(await base44.functions.invoke("generateAdmissionDocument", { action: "list", resident_id: residentId || undefined, lead_id: leadId || undefined }));
  return data.forms || [];
}
