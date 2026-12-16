/**
 * Maintenance requests: the one database call the New task dialog makes for the
 * "Maintenance" task type.
 *
 * A Maintenance task goes to the Maintenance Primary. The browser cannot call
 * overseer__repair_owner() (an internal helper), so it asks
 * public.maintenance_request_owner() (migration 20261208003000), which returns that
 * person's user id: the active Primary of the Maintenance group, else the oldest
 * active executive director, else NULL.
 *
 * Nothing here writes. The task itself is written by the Tasks page like any other.
 */
import { supabase } from "@/lib/supabaseClient";

export const MAINTENANCE_NO_OWNER_MESSAGE =
  "No Maintenance Primary is set, so this task was not created. Ask an administrator to set the Primary on the Maintenance group, then try again.";

/** The user id the task will be assigned to, or null when the database finds nobody. Throws if the call itself fails. */
export async function getMaintenanceRequestOwner() {
  const { data, error } = await supabase.rpc("maintenance_request_owner");
  if (error) throw new Error(`Could not look up the Maintenance Primary: ${error.message}`);
  return typeof data === "string" && data ? data : null;
}
