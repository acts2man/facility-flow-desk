// Reads the overseer page switches through overseer_rules_public() (read-only). Never throws: a missing function, a refusal, an
// error or a malformed answer is `null`, and null keeps every switched page closed (see pageOpen in overseerAccess.js).
//
// The transport is injectable so the hook can be exercised without a database:
//   useOverseerRules({ transport: async () => ({ ok: true, rules: { "page_open.mar_check": "true" } }) })
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";

export const OVERSEER_RULES_KEY = ["overseer-rules-public"];

/** The real call. Any error resolves to null, so it cannot open anything by accident. */
export async function defaultRulesTransport() {
  const { data, error } = await supabase.rpc("overseer_rules_public");
  if (error) return null;
  return data;
}

/** @returns {Promise<object|null>} the `rules` object, or null when the answer is missing, refused or malformed */
export async function fetchOverseerRules(transport = defaultRulesTransport) {
  try {
    const data = await transport();
    if (!data || data.ok === false || !data.rules || typeof data.rules !== "object") return null;
    return data.rules;
  } catch {
    return null;
  }
}

/**
 * @param {{enabled?: boolean, transport?: Function}} [opts]  enabled:false makes no request (rules null)
 * @returns {{rules: object|null, loading: boolean}}  loading is true only until the FIRST answer (or failure) has come back, so a caller can wait
 *   for a real answer instead of treating "not loaded yet" as "closed". `rules` is null while loading, after a failure, and when enabled is false.
 */
export function useOverseerRules({ enabled = true, transport } = {}) {
  const q = useQuery({
    queryKey: OVERSEER_RULES_KEY,
    queryFn: () => fetchOverseerRules(transport),
    enabled,
    staleTime: 60 * 1000,
    retry: false,
  });
  return { rules: enabled ? (q.data ?? null) : null, loading: enabled && q.isLoading };
}
export default useOverseerRules;
