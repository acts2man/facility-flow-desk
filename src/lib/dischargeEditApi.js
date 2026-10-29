// ── Edit discharge / Do Not Readmit — the only client calls ─────────────────
//
// Every write goes through a database function (migration
// 20261029132011_discharge_edit_and_do_not_readmit.sql). Nothing here writes a
// table directly.
//
//   edit_resident_discharge      — date / type / reason, the latest stay, and
//                                  (when the old date was not blank) the
//                                  assignment + billing profile END DATES the
//                                  original discharge wrote. One transaction.
//                                  Never invoices, never re-activates billing,
//                                  never touches a bed, hold, PNI or payout.
//   set_resident_do_not_readmit  — reason required; who/when stamped server-side.
//   clear_resident_do_not_readmit — Executive Director / App Manager only;
//                                  writes an Administrative note.

import { supabase } from "@/lib/supabaseClient";

async function call(fn, args) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}

export function editResidentDischarge({ residentId, dischargeDate, dischargeType, reason }) {
  return call("edit_resident_discharge", {
    p_resident_id: residentId,
    p_discharge_date: dischargeDate,
    p_discharge_type: dischargeType,
    p_reason: reason?.trim() ? reason.trim() : null,
  });
}

export function setResidentDoNotReadmit({ residentId, reason }) {
  return call("set_resident_do_not_readmit", {
    p_resident_id: residentId,
    p_reason: reason?.trim() || "",
  });
}

export function clearResidentDoNotReadmit({ residentId, reason }) {
  return call("clear_resident_do_not_readmit", {
    p_resident_id: residentId,
    p_reason: reason?.trim() || "",
  });
}

// Query keys a discharge edit or a flag change can move.
export function invalidateAfterDischargeEdit(qc, residentId) {
  qc.invalidateQueries({ queryKey: ["residents"] });
  qc.invalidateQueries({ queryKey: ["resident", residentId] }); // mobile detail
  qc.invalidateQueries({ queryKey: ["resident-stays", residentId] });
  qc.invalidateQueries({ queryKey: ["resident-assignments", residentId] });
  qc.invalidateQueries({ queryKey: ["billing-profiles", residentId] });
  qc.invalidateQueries({ queryKey: ["resident-notes", residentId] });
  qc.invalidateQueries({ queryKey: ["resident-tasks", residentId] });
}
