// The one place the browser calls the ai-dev-github edge function (preview / send / refresh). The caller's own session JWT authorises everything.
import { supabase } from "@/lib/supabaseClient";

export async function callHandoff(body) {
  const { data, error } = await supabase.functions.invoke("ai-dev-github", { body });
  if (error) {
    let detail = null; try { detail = await error.context?.json?.(); } catch { /* not json */ }
    const e = new Error(detail?.error || error.message || "Request failed"); e.detail = detail; throw e;
  }
  return data;
}
