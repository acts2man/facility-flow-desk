/**
 * user_profile id -> display name, for "who did this" stamps.
 *
 * The MasterCare Long-Term track stores actors as user ids (the database stamps
 * them through effective_actor_uuid()), so a screen that shows who recorded
 * something needs this map. Shared, cached for five minutes, and never
 * required: a failed lookup leaves the map empty and the caller falls back to
 * "a team member" rather than printing a raw uuid.
 *
 * Mirrors useUploaderNames(), which maps by EMAIL for document uploaders.
 *
 * `enabled` is the CALLER'S GATE and it is not optional in spirit: this hook
 * reads `user_profile`, so a caller that mounts on every page must pass false
 * when it is not going to show a name. With it false nothing is requested and
 * the map comes back empty.
 */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";

/** Build the id -> name map from user_profile rows. */
export function userNameMapById(rows = []) {
  const map = new Map();
  for (const r of rows) {
    if (!r?.id) continue;
    const full = `${r.first_name ?? ""} ${r.last_name ?? ""}`.trim();
    const name = String(r.display_name ?? "").trim() || full || String(r.email ?? "").trim();
    if (name) map.set(r.id, name);
  }
  return map;
}

export function useUserNamesById(enabled = false) {
  const { data } = useQuery({
    queryKey: ["user-names-by-id"],
    queryFn: async () => {
      const { data: rows, error } = await supabase
        .from("user_profile")
        .select("id, display_name, first_name, last_name, email");
      if (error) throw error;
      return userNameMapById(rows || []);
    },
    enabled: !!enabled,
    staleTime: 5 * 60 * 1000,
  });
  return data || new Map();
}
