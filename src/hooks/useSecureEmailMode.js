import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { parseSecureMode, SECURE_EMAIL_MODE_KEY } from "@/lib/secureEmail";

/** "off" | "test" | "on". An unreadable setting hides the box; the send function still decides. */
export function useSecureEmailMode(enabled = true) {
  const { data } = useQuery({
    queryKey: ["app-config", SECURE_EMAIL_MODE_KEY],
    enabled,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const { data: row, error } = await supabase
        .from("app_config").select("value").eq("key", SECURE_EMAIL_MODE_KEY).maybeSingle();
      if (error) throw error;
      return row?.value ?? null;
    },
  });
  return parseSecureMode(data);
}
