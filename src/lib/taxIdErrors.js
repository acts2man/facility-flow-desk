/**
 * Shared vocabulary for the PIN-gated tax-id RPCs.
 *
 * Both save_staff_tax_id() and save_vendor_tax_id() return their failures
 * INSIDE data (never thrown), using the same error codes. Every caller branches
 * on res.data.error and runs it through taxIdErrorMessage(), so the wording a
 * user sees is identical whichever screen they came from.
 */
import { PIN_NOT_SET_MESSAGE } from "@/lib/pinPolicy";

// Every tax id — SSN, ITIN and EIN alike — is exactly 9 digits.
export const TAX_ID_DIGITS = 9;

// save_staff_tax_id() stores the ciphertext on the linked VENDOR row, so a
// staff member without one has nowhere to put it. Shown both in the failure
// toast and inline next to the "Also add as Vendor" checkbox that fixes it.
export const VENDOR_REQUIRED_MSG =
  "Create the linked Vendor record first — the encrypted number is stored there.";

/**
 * Turn a save_staff_tax_id() / save_vendor_tax_id() business error into
 * something a human can act on.
 *
 * @param {object} payload - the RPC's jsonb response (res.data).
 * @returns {string} user-facing message.
 */
export function taxIdErrorMessage(payload = {}) {
  switch (payload.error) {
    case "not_authorized":
      return "You are not authorized to save tax IDs.";
    case "PIN_NOT_SET":
      return PIN_NOT_SET_MESSAGE;
    case "LOCKED":
      return "Locked after too many failed PIN attempts. Try again in 15 minutes.";
    case "INVALID_PIN":
      return `Incorrect PIN. ${payload.attempts_remaining ?? 0} attempts remaining.`;
    case "tax_id_type_required":
      return "Select an ID type before saving a tax ID.";
    case "no_linked_vendor":
      return VENDOR_REQUIRED_MSG;
    // save_vendor_tax_id() only: the vendor row disappeared between the form
    // loading it and the save landing (deleted, or never created).
    case "vendor_not_found":
      return "This vendor record no longer exists. Reload the page and try again.";
    default:
      return payload.error || "The tax ID could not be saved.";
  }
}
