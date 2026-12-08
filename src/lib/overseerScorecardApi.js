// Overseer scorecard calls. This file is the ONLY caller of the scorecard functions (a test enforces it).
// Every call returns the RPC's jsonb, or { ok:false, error } on any failure.
// The transport is injectable so the screens can be exercised without a database: a transport is
// (name, args) => Promise<jsonb>. Production uses the Supabase client, loaded on first use.

const NOT_AVAILABLE = "Not available yet.";
const NO_ACCESS = "You do not have access to this.";

function normalizeError(error) {
  if (!error) return { ok: false, error: NOT_AVAILABLE };
  if (error.code === "42501") return { ok: false, error: NO_ACCESS };
  const msg = String(error.message || "");
  if (error.code === "42883" || error.code === "PGRST202" || /could not find the function|does not exist/i.test(msg)) {
    return { ok: false, error: NOT_AVAILABLE };
  }
  return { ok: false, error: msg || "Something went wrong. Please try again." };
}

async function supabaseTransport(name, args) {
  const { supabase } = await import("@/lib/supabaseClient");
  const { data, error } = await supabase.rpc(name, args);
  if (error) return normalizeError(error);
  return data;
}

let transport = supabaseTransport;

/** Tests only: swap the transport. Pass null to restore the Supabase one. */
export function setScorecardTransport(fn) {
  transport = typeof fn === "function" ? fn : supabaseTransport;
}

async function rpc(name, args) {
  try {
    const data = await transport(name, args);
    if (data && typeof data === "object") return data;
    return { ok: false, error: NOT_AVAILABLE };
  } catch (e) {
    return normalizeError(e);
  }
}

export const rulesPublic = () => rpc("overseer_rules_public", {});
export const scorecardItemsList = (kind = null) => rpc("scorecard_items_list", { p_kind: kind });
export const scorecardStart = (facilityId, kind, weekStart, clientKey) =>
  rpc("scorecard_start", { p_facility_id: facilityId || null, p_kind: kind, p_week_start: weekStart, p_client_key: clientKey });
// p_notes is optional on the server: left out (or null) it leaves the saved notes alone, '' clears them.
// It is only put on the call when there is something to say about the notes.
export const scorecardSave = (scorecardId, answers, notes) => {
  const args = { p_scorecard_id: scorecardId, p_answers: answers };
  if (typeof notes === "string") args.p_notes = notes;
  return rpc("scorecard_save", args);
};
export const scorecardGet = (scorecardId) => rpc("scorecard_get", { p_scorecard_id: scorecardId });
export const scorecardSubmit = (scorecardId) => rpc("scorecard_submit", { p_scorecard_id: scorecardId });

function newId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}
export const newScorecardClientKey = newId;
