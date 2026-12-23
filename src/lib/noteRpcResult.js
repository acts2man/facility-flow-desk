// Reading the outcome of the note_* database functions.
//
// Every note_* function answers a jsonb: { success: true, ... } or { error: '<code>' }. A business refusal is a
// RESULT, not an exception, so `base44.functions.invoke` resolves with it in `r.data`. Since the direct UPDATE on
// resident_note / care_note / note_follow_up was closed (migration 20261212060500), the database is the only place
// these rules are enforced, and a screen that ignores `{ error }` would show "saved" for a change that did not happen.
// Every mutation therefore passes its result through unwrapNoteRpc().

/** Plain-language text for each error code the note_* functions can return. */
export const NOTE_RPC_ERROR_TEXT = {
  not_authorized: "You don't have permission to do that.",
  note_not_found: "This note no longer exists.",
  note_deleted: "This note was deleted and can no longer be changed.",
  follow_up_not_found: "This follow-up no longer exists.",
  follow_up_not_open: "This follow-up is already closed.",
  empty_body: "The note can't be empty.",
  invalid_value: "That value isn't valid.",
  invalid_assignee: "Choose either a person or a role to assign this to.",
  assignee_not_found: "That person or role can't be assigned.",
  manager_approval_required: "A manager's approval is needed before this can be snoozed again.",
  max_snoozes: "This follow-up has reached its snooze limit.",
  approval_not_needed: "This follow-up can still be snoozed without a manager's approval.",
  approval_already_granted: "A manager has already approved one more snooze. Snooze it now.",
  approval_already_requested: "A manager has already been asked. Wait for their answer.",
  no_request_waiting: "There is no snooze request waiting on this follow-up.",
  invalid_decision: "Choose approve or decline.",
  note_too_long: "Keep the note under 500 characters.",
  update_failed: "The change could not be saved. Nothing was changed. Please refresh and try again.",
};

/** The code of a note RPC result, or null when it succeeded. */
export function noteRpcErrorCode(result) {
  const data = result && Object.prototype.hasOwnProperty.call(result, "data") ? result.data : result;
  const code = data && typeof data === "object" ? data.error : null;
  return typeof code === "string" && code ? code : null;
}

/** Throws an Error whose message is the code when the result carries { error }; otherwise returns the result. */
export function unwrapNoteRpc(result) {
  const code = noteRpcErrorCode(result);
  if (code) {
    const err = new Error(code);
    err.code = code;
    throw err;
  }
  return result;
}

/** Friendly text for a thrown error (its message is the code), falling back to the message itself. */
export function noteRpcErrorText(err) {
  const raw = (err && (err.code || err.message)) || "";
  const code = Object.keys(NOTE_RPC_ERROR_TEXT).find((c) => raw === c || raw.includes(c));
  return code ? NOTE_RPC_ERROR_TEXT[code] : raw || "Something went wrong.";
}
