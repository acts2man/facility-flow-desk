/**
 * Resolver for "who did this" text: (stored value) => a person's name instead of their login email.
 * One shared, cached user_profile read (five minutes). While it loads, or if it fails, values show as stored.
 */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { personNameMapByEmail, personLabel } from "@/lib/personLabel";

export function usePersonLabel(enabled = true) {
  const { data } = useQuery({
    queryKey: ["person-names-by-email"],
    queryFn: async () => {
      const { data: rows, error } = await supabase.from("user_profile").select("email, display_name, first_name, last_name");
      if (error) throw error;
      return personNameMapByEmail(rows || []);
    },
    enabled: !!enabled,
    staleTime: 5 * 60 * 1000,
  });
  const map = data || new Map();
  return (value) => personLabel(value, map);
}
