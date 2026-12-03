// Calls overseer_rules_public() (SLICE2 contract v1.3 section 2). Never throws: a missing RPC (S1 not merged), a refusal or any error
// answers null, and null means every page switch is closed (see pageOpen in overseerAccess.js).
//
// The transport is injectable so the hook can be exercised before S1 exists:
//   useOverseerRules({ transport: async () => ({ ok: true, rules: { "page_open.scorecard": "true" } }) })
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";

export const OVERSEER_RULES_KEY = ["overseer-rules-public"];

/** The real call. A missing function (42883 / PGRST202) or any error resolves to null, so it cannot open anything by accident. */
export async function defaultRulesTransport() {
  const { data, error } = await supabase.rpc("overseer_rules_public");
  if (error) return null;
  return data;
}

/** @returns {Promise<object|null>} the `rules` object, or null when the answer is missing, refused or malformed */
export const RULES_TIMEOUT_MS = 6000;

export async function fetchOverseerRules(transport = defaultRulesTransport, timeoutMs = RULES_TIMEOUT_MS) {
  let timer;
  try {
    // A request that never returns must not leave the screen waiting forever: after timeoutMs it answers null (every switch closed).
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
    const data = await Promise.race([Promise.resolve().then(() => transport()), timeout]);
    if (!data || data.ok === false || !data.rules || typeof data.rules !== "object") return null;
    return data.rules;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {{enabled?: boolean, transport?: Function}} [opts]  enabled:false makes no request (rules null)
 * @returns {{loading:boolean, rules:object|null}}
 */
export function useOverseerRules({ enabled = true, transport, timeoutMs } = {}) {
  const q = useQuery({
    queryKey: OVERSEER_RULES_KEY,
    queryFn: () => fetchOverseerRules(transport, timeoutMs),
    enabled,
    staleTime: 60 * 1000,
    retry: false,
  });
  return { loading: enabled && q.isLoading, rules: enabled ? (q.data ?? null) : null };
}
export default useOverseerRules;
