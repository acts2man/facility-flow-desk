import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";

// Resolves `user_profile.display_role_label` — the DISPLAY-ONLY per-user role
// label override — for a byline whose author is known by user id.
//
// WHY A SEPARATE READ AND NOT AN EXTENDED SELECT:
// the two places that already resolve an author's NAME from a user id do it
// through Postgres RPCs that return a fixed jsonb shape — `note_assignable_users()`
// (the notes feed) and `list_impersonation_candidates()` (the View-As picker).
// Neither carries display_role_label, and widening them is a SQL change, which
// is out of scope here. Everywhere else the column rides along on the existing
// user_profile read (the entity adapter selects *), so those call sites pass
// `row.display_role_label` straight to displayRoleFor() and never touch this hook.
//
// This is ONE narrow read for the whole page, never one per row: every caller
// shares ROLE_LABEL_OVERRIDES_KEY, so React Query dedupes them into a single
// request and serves the rest from cache. Two columns only — this hook needs
// nothing else off the profile row and must not pull the rest of it down.
//
// Fails open in every direction. A rejected request, an unknown user, or a
// database that does not have the column yet all yield null, and displayRoleFor()
// then renders the normal role label. Nothing here gates access: the resolved
// string is display text and must never be branched on.
export const ROLE_LABEL_OVERRIDES_KEY = ["role-label-overrides"];

export function useRoleLabelOverrides({ enabled = true } = {}) {
  const { data: overrides } = useQuery({
    queryKey: ROLE_LABEL_OVERRIDES_KEY,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("user_profile")
        .select("id, display_role_label");
      // Errors are swallowed on purpose — a missing column or a denied read
      // must degrade to "no overrides", never break a byline.
      if (error) return {};
      const map = {};
      for (const row of data || []) {
        const label = typeof row?.display_role_label === "string"
          ? row.display_role_label.trim()
          : "";
        if (row?.id && label) map[row.id] = label;
      }
      return map;
    },
    staleTime: 5 * 60 * 1000,
    retry: false,
    enabled,
  });

  return useCallback(
    (userId) => (userId && overrides ? overrides[userId] ?? null : null),
    [overrides],
  );
}
