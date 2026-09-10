import { base44 } from "@/api/base44Client";

/**
 * The LLC a PNI (personal-needs) ledger row is stamped with.
 *
 * WHY THIS EXISTS. pni_transaction.llc_id was being left NULL by two of the
 * three UI insert paths (Add PNI Deposit / Purchase, and the deposit-match
 * posting path). ReconcileDepositDialog scopes its candidates to the bank
 * deposit's llc_id, and a NULL row escaped that scope — a Legacy Lane
 * (LLC-0006) resident's reimbursement was offered against an Abundant Peace
 * (LLC-0002) deposit. Reconciling it would have linked one company's money to
 * another company's bank deposit.
 *
 * THE RULE. The RESIDENT is the authority: `resident.llc_id` (the `LLC-NNNN`
 * text code) and nothing else — not the LLC selected on the page, not a
 * facility, not the placement chain, not the payer or the bank deposit. A PNI
 * transaction always has a resident, so it always has exactly one answer. When
 * the resident record carries no LLC the save is BLOCKED with an error naming
 * the resident; a NULL is never written (the database refuses it too — see
 * migration 20260910120000_pni_transaction_llc_id_required.sql).
 *
 * This is deliberately NOT resolveResidentLlc(): that helper walks
 * Assignment → Bed → Room → Facility and is right for invoices, where the
 * home the resident occupied for the billed period is what matters. A PNI
 * balance belongs to the resident, not to a stay, and the live backfill that
 * repaired the NULL rows used resident.llc_id — this keeps new rows consistent
 * with it.
 */

/** Display name for error text — never leaks an id when a name is available. */
export function pniResidentLabel(resident, residentId) {
  const name = `${resident?.first_name || ""} ${resident?.last_name || ""}`.trim() || resident?.full_name || "";
  if (name) return name;
  return residentId ? `resident ${residentId}` : "this resident";
}

/**
 * Pure: the LLC code on a resident row, or null when it is missing / blank.
 * @param {object|null|undefined} resident  A resident row (any shape carrying llc_id).
 * @returns {string|null}
 */
export function residentLlcCode(resident) {
  const raw = resident?.llc_id;
  const code = typeof raw === "string" ? raw.trim() : "";
  return code || null;
}

/**
 * Pure: the inline error shown when a PNI save is blocked for lack of an LLC.
 * @param {object|null|undefined} resident
 * @param {string|undefined} residentId
 */
export function missingResidentLlcMessage(resident, residentId) {
  return `${pniResidentLabel(resident, residentId)} has no LLC on their resident record, so this PNI transaction can't be saved. Set the resident's LLC first, then try again.`;
}

/**
 * Resolve the LLC to stamp on a pni_transaction row, or throw.
 *
 * Reads the resident FRESH by id so a stale or partial `resident` object passed
 * around the UI can never supply the answer; the optional `fallbackResident`
 * is consulted only if that read fails (offline, transient) and is itself a
 * Resident row the same client loaded earlier.
 *
 * @param {string} residentId
 * @param {object|null} [fallbackResident]
 * @returns {Promise<string>} the `LLC-NNNN` code — never null.
 * @throws {Error} with a message naming the resident when no LLC is recorded.
 */
export async function requireResidentLlcId(residentId, fallbackResident = null) {
  if (!residentId) throw new Error(missingResidentLlcMessage(fallbackResident, residentId));
  let fresh = null;
  try {
    const rows = await base44.entities.Resident.filter({ id: residentId });
    fresh = rows?.[0] || null;
  } catch (e) {
    console.warn("[pniResidentLlc] resident read failed, using the row already loaded:", e?.message);
  }
  const resident = fresh || fallbackResident || null;
  const llcId = residentLlcCode(resident);
  if (!llcId) throw new Error(missingResidentLlcMessage(resident, residentId));
  return llcId;
}
