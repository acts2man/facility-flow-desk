/**
 * Who is OFFERED the "send the wrap packet" control: a client MIRROR of the gate in the submit-wrap-packet Edge Function
 * (supabase/functions/_shared/wrapPacketAccess.ts, WRAP_PACKET_ROLES), used only to decide what to SHOW. The function
 * decides what is ALLOWED: it refuses every other login with { success: false, error: "Not allowed. ..." }, which the
 * screens would show as an error toast, so a seat the gate refuses is not offered the control (the same approach as the
 * payment receipt, src/lib/paymentReceiptAccess.js). Hiding a control never grants anything.
 *
 * Primary role only, like the gate. compliance_manager (Team Lead) can open both screens that have the control but is
 * deliberately not on the list (leadership decision); it keeps the rest of those screens.
 * src/lib/__tests__/wrapPacketAccessMirror.test.js fails if this list ever differs from the server's.
 *
 * Pass the REAL login's values (actualFunctionalRole / actualUser), not the "view as" ones: the check runs against the
 * real session.
 */

/** Same list as WRAP_PACKET_ROLES in supabase/functions/_shared/wrapPacketAccess.ts. */
export const WRAP_PACKET_SEND_ROLES = Object.freeze([
  "app_manager",
  "executive_director",
  "office_manager",
  "accounting_manager",
  "resident_services_coordinator",
]);

/**
 * @param {{functionalRole?: string|null, platformRole?: string|null}} [seat]
 * @returns {boolean} true when the gate would let this primary role send. A platform admin with no role row counts as
 *   app_manager (what AuthContext and the server both do). Fails closed on missing input.
 */
export function canSendWrapPacket(seat) {
  const { functionalRole, platformRole } = seat || {};
  const role = functionalRole || (platformRole === "admin" ? "app_manager" : null);
  return !!role && WRAP_PACKET_SEND_ROLES.includes(role);
}

export default canSendWrapPacket;
