import { base44 } from "@/api/base44Client";

/**
 * Record one `face_sheet_generated` row in the universal audit_log.
 *
 * audit_log is append-only and has NO insert grant for `authenticated` — every
 * row is written server-side (record_audit_event() for table mutations). A face
 * sheet is a PHI *access* event, not a mutation, so it goes through the
 * dedicated SECURITY DEFINER RPC `record_face_sheet_access`
 * (supabase/migrations/20260730100000_face_sheet_audit_event.sql), which
 * resolves the acting user from auth.uid() exactly the way the mutation
 * recorder does. The client cannot spoof the actor or the timestamp.
 *
 * Fire-and-forget, mirroring logActivity(): a logging failure must never block
 * or blank out the document the caller is rendering.
 *
 * @param {{ residentId: string }} params
 */
export async function logFaceSheetGenerated({ residentId }) {
  if (!residentId) return;
  try {
    await base44.functions.invoke("recordFaceSheetAccess", { resident_id: residentId });
  } catch (err) {
    console.warn("[faceSheetAudit] face_sheet_generated audit write failed (non-fatal):", err?.message || err);
  }
}
