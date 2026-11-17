// ai-dev-release - the CRM's authorisation and reporting endpoint for the automatic release gate (see _shared/releaseApi.ts).
// Deploy by hand WITHOUT Supabase JWT verification (the GitHub Actions gate cannot send one; the HMAC is the authentication):
//   supabase functions deploy ai-dev-release --no-verify-jwt
// Secret: RELEASE_GATE_SECRET (the same value as the GitHub Actions secret CARE_HUB_RELEASE_SECRET). SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are provided.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { handleRelease } from "../_shared/releaseApi.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  if (Number(req.headers.get("content-length") ?? "0") > 20_000) return new Response("payload too large", { status: 413 });
  const raw = await req.text();
  // The service-role client is created lazily, only after the signature has been verified.
  let svcClient: ReturnType<typeof createClient> | null = null;
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    svcClient ??= createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    const { data, error } = await svcClient.rpc(fn, args);
    if (error) { console.error(fn, "failed", error.code); throw error; }
    return data;
  };
  const r = await handleRelease({
    secret: Deno.env.get("RELEASE_GATE_SECRET"),
    nowSeconds: () => Math.floor(Date.now() / 1000),
    authorize: (ref, pr, head, lease) => rpc("ai_dev_gh_release_authorize", { p_ref: ref, p_pr: pr, p_head_sha: head, p_lease: lease }),
    record: (ref, phase, head, merge, detail) => rpc("ai_dev_gh_release_record", { p_ref: ref, p_phase: phase, p_head_sha: head, p_merge_sha: merge, p_detail: detail }),
  }, raw, req.headers);
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
});
