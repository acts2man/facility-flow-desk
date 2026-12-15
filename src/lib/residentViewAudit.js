import { useEffect } from "react";
import { supabase } from "@/lib/supabaseClient";

/**
 * Record that the signed-in person opened a resident's record (one audit_log row, event_category 'access',
 * action 'record_viewed'). The database stamps who and when from the session and keeps at most one row per
 * person + resident + screen every 15 minutes (record_resident_record_view, migration
 * 20261216004000_security_records_and_logging.sql). Fire-and-forget: a logging failure never blocks the page.
 */
export async function logResidentRecordView(residentId, surface) {
  if (!residentId) return;
  try {
    const { error } = await supabase.rpc("record_resident_record_view", {
      p_resident_id: residentId,
      p_surface: surface,
    });
    if (error) console.warn("[residentViewAudit] view not logged (non-fatal):", error.message);
  } catch (err) {
    console.warn("[residentViewAudit] view not logged (non-fatal):", err?.message || err);
  }
}

/** Log once per resident id the component shows. */
export function useResidentRecordViewAudit(residentId, surface) {
  useEffect(() => {
    if (residentId) logResidentRecordView(residentId, surface);
  }, [residentId, surface]);
}
