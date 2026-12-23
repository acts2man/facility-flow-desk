// Client calls for PIN-locked resident documents. Status, set-PIN and the exec
// reset are the app-wide PIN RPCs (getSSNPinStatus / setSSNPin /
// adminResetSSNPin in base44Client; the PIN is hashed and checked in Postgres). View, upload
// and delete go through the sensitive-doc-access edge function, which re-checks
// the PIN on the server before it touches the private bucket.
//
// Every function resolves to the server's JSON: { success: true, ... } or
// { error, attempts_remaining?, locked_until? }. Only transport failures throw.
import { supabase } from "@/lib/supabaseClient";
import { PIN_NOT_SET_MESSAGE, PIN_TOO_SIMPLE_MESSAGE } from "@/lib/pinPolicy";

const EDGE = "sensitive-doc-access";

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data;
}

async function edge(body) {
  const { data, error } = await supabase.functions.invoke(EDGE, { body });
  if (error) throw error;
  return data;
}

export const viewPinLockedDoc = (documentId, pin) =>
  edge({ action: "view", document_id: documentId, pin });

export const deletePinLockedDoc = (documentId, pin) =>
  edge({ action: "delete", document_id: documentId, pin });

export function uploadPinLockedDoc(residentId, file, pin) {
  const form = new FormData();
  form.append("action", "upload");
  form.append("resident_id", residentId);
  form.append("pin", pin);
  form.append("file", file);
  return edge(form);
}

// ── Staff documents (W-9 / ACH Info tabs) ───────────────────────────────────
// Same PIN, same edge function. Upload needs no PIN for the FIRST file on a tab;
// the server decides that, so the PIN is only sent when the page has one.
export const listStaffSensitiveDocs = (staffId) =>
  rpc("staff_sensitive_docs_list", { p_staff_id: staffId });

export function uploadStaffSensitiveDoc(staffId, docType, file, pin) {
  const form = new FormData();
  form.append("action", "upload");
  form.append("staff_id", staffId);
  form.append("doc_type", docType);
  if (pin) form.append("pin", pin);
  form.append("file", file);
  return edge(form);
}

export const viewStaffSensitiveDoc = (documentId, pin) =>
  edge({ action: "view", target: "staff", document_id: documentId, pin });

export const deleteStaffSensitiveDoc = (documentId, pin) =>
  edge({ action: "delete", target: "staff", document_id: documentId, pin });

// One wording for every PIN error, used by every dialog.
export function describePinError(res) {
  switch (res?.error) {
    case "INVALID_PIN":
      return `Incorrect PIN. ${res.attempts_remaining ?? 0} attempt${res.attempts_remaining === 1 ? "" : "s"} remaining.`;
    case "LOCKED":
      return res.locked_until
        ? `Locked after too many wrong PINs. Try again at ${new Date(res.locked_until).toLocaleTimeString()}.`
        : "Locked after too many wrong PINs. Try again in 15 minutes.";
    case "PIN_REQUIRED":
      return "A file is already saved here. Enter your PIN to add another.";
    case "PIN_NOT_SET":
      return PIN_NOT_SET_MESSAGE;
    case "PIN_TOO_SIMPLE":
      return PIN_TOO_SIMPLE_MESSAGE;
    case "file_missing":
      return "The file for this document could not be found. Upload it again.";
    case "not_authorized":
      return "You don't have permission to open sensitive documents.";
    default:
      return res?.error || "Something went wrong.";
  }
}
