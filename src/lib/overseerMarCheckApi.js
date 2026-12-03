// MAR check calls (S7). Every call returns the RPC's jsonb, or { ok:false, error } on any failure
// (including an RPC that does not exist yet). The transport is swappable so tests can run the whole screen
// against a contract-shaped stub (src/lib/__fixtures__/marcheckStubTransport.js). A transport is
// async (name, args) => ({ data, error }), the shape of supabase.rpc.
const NOT_AVAILABLE = "Not available yet.";
const NO_ACCESS = "You do not have access to this.";

let transportOverride = null;
/** Tests only. Pass null to go back to the real database client. */
export function setMarCheckTransport(t) { transportOverride = t || null; }

async function defaultTransport(name, args) {
  const { supabase } = await import("@/lib/supabaseClient");
  return supabase.rpc(name, args);
}

export function normalizeError(error) {
  if (!error) return { ok: false, error: NOT_AVAILABLE };
  if (error.code === "42501") return { ok: false, error: NO_ACCESS };
  const msg = String(error.message || "");
  if (error.code === "42883" || error.code === "PGRST202" || /could not find the function|does not exist/i.test(msg)) {
    return { ok: false, error: NOT_AVAILABLE };
  }
  return { ok: false, error: msg || "Something went wrong. Please try again." };
}

async function rpc(name, args) {
  try {
    const { data, error } = await (transportOverride || defaultTransport)(name, args);
    if (error) return normalizeError(error);
    if (data && typeof data === "object") return data;
    return { ok: false, error: NOT_AVAILABLE };
  } catch (e) {
    return normalizeError(e);
  }
}

export const marCheckItemsList = () => rpc("mar_check_items_list");
/** facilityId null = the Practice home. weekStart is the Monday, 'YYYY-MM-DD'. */
export const marCheckStart = (facilityId, weekStart, clientKey) =>
  rpc("mar_check_start", { p_facility_id: facilityId || null, p_week_start: weekStart, p_client_key: clientKey });
/**
 * answers = [{ resident_id, status, note, issues: [{ item_code, medication_name?, days?, note? }] }]
 * (a Yes sends no issues key; a flagged resident sends the full list, which replaces what was saved).
 */
export const marCheckSave = (marCheckId, answers) =>
  rpc("mar_check_save", { p_mar_check_id: marCheckId, p_answers: answers });
export const marCheckSubmit = (marCheckId) => rpc("mar_check_submit", { p_mar_check_id: marCheckId });
export const marCheckGet = (marCheckId) => rpc("mar_check_get", { p_mar_check_id: marCheckId });
/** The picker: the active residents of one home as [{ id, name }]. A null home is Practice (three sample residents). */
export const marCheckHomeResidents = (facilityId) => rpc("mar_check_home_residents", { p_facility_id: facilityId || null });
