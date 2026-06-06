import { base44 } from "@/api/base44Client";

/**
 * Log a key system action to the ActivityLog entity.
 * Fire-and-forget — no await needed at call sites.
 */
export async function logActivity({ action_type, entity_type, entity_id, description, user_email }) {
  try {
    await base44.entities.ActivityLog.create({
      action_type,
      entity_type,
      entity_id,
      description: description || "",
      user_email: user_email || "",
    });
  } catch {
    // Non-blocking — never crash the UI due to logging failures
  }
}