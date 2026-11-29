/**
 * Posting a mixed invoice/PNI check with "Cash — not deposited" means both
 * portions of the ONE physical check were cashed and retained. It is not an
 * invoice-only flag. The database's existing PNI cash-allocation trigger
 * handles PNI rows when all three cash columns are stamped.
 *
 * This module holds only the pure decision and payload helpers; it never
 * writes a payment or alters a balance.
 */
import { ENVELOPE_CASH_TAKEN_BY } from "./cashNotDeposited";

export function pniCashNeedsBank({ cashNotDeposited = false } = {}) {
  return !cashNotDeposited;
}

/** The envelope pickup workflow is payment-only; a mixed PNI check must use
 * an actual cash custodian rather than silently skipping PNI pickup. */
export function pniCashCustodyValid({
  cashNotDeposited = false, hasPni = false,
  cashTakenBy = null, cashDisposition = null,
} = {}) {
  if (!cashNotDeposited || !hasPni) return true;
  return Boolean(cashTakenBy && cashTakenBy !== ENVELOPE_CASH_TAKEN_BY &&
    (cashDisposition === "owner_draw" || cashDisposition === "1099"));
}

/** Only the PNI cash fields are returned. Unflagged PNI creation remains
 * identical to the current code, including DB defaults. */
export function pniCashFields({
  cashNotDeposited = false, cashTakenBy = null, cashDisposition = null,
} = {}) {
  if (!cashNotDeposited) return {};
  if (!pniCashCustodyValid({
    cashNotDeposited, hasPni: true, cashTakenBy, cashDisposition,
  })) throw new Error("Select a named cash custodian for the PNI portion");
  return {
    cash_not_deposited: true,
    cash_taken_by: cashTakenBy,
    cash_disposition: cashDisposition,
  };
}
