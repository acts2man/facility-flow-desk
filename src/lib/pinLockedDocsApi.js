// Client calls for PIN-locked resident documents. Status, set-PIN and the exec
// reset are Postgres RPCs (the PIN is hashed and checked there). View, upload
// and delete go through the sensitive-doc-access edge function, which re-checks
// the PIN on the server before it touches the private bucket.
//
// Every function resolves to the server's JSON: { success: true, ... } or
// { error, attempts_remaining?, locked_until? }. Only transport failures throw.
import { supabase } from "@/lib/supabaseClient";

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

export const getSensitiveDocPinStatus = () => rpc("sensitive_doc_pin_status", {});

export const setSensitiveDocPin = (currentPin, newPin) =>
  rpc("set_sensitive_doc_pin", { p_current_pin: currentPin || null, p_new_pin: newPin });

export const adminResetSensitiveDocPin = (userId) =>
  rpc("admin_reset_sensitive_doc_pin", { p_user_id: userId });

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

// One wording for every PIN error, used by every dialog.
export function describePinError(res) {
  switch (res?.error) {
    case "INVALID_PIN":
      return `Incorrect PIN. ${res.attempts_remaining ?? 0} attempt${res.attempts_remaining === 1 ? "" : "s"} remaining.`;
    case "LOCKED":
      return res.locked_until
        ? `Locked after too many wrong PINs. Try again at ${new Date(res.locked_until).toLocaleTimeString()}.`
        : "Locked after too many wrong PINs. Try again in 15 minutes.";
    case "PIN_NOT_SET":
      return "Set your Sensitive Document PIN in your profile first.";
    case "not_authorized":
      return "You don't have permission to open sensitive documents.";
    default:
      return res?.error || "Something went wrong.";
  }
}
