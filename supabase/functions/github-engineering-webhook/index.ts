// github-engineering-webhook - receives the CRM GitHub App's webhook deliveries and reflects a handful of VERIFIED facts into the linked
// AI Developer thread (assignment accepted, investigating, waiting for clarification, plan proposed, protected review, development underway,
// tests passed / failed, draft PR ready). It never trusts free text, never posts back to GitHub and holds no Anthropic credential.
//
// Deploy by hand WITHOUT Supabase JWT verification (GitHub cannot send one; the HMAC below is the authentication):
//   supabase functions deploy github-engineering-webhook --no-verify-jwt
// Secrets: GITHUB_WEBHOOK_SECRET (the same value as in the GitHub App's webhook settings). SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are provided.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { handleWebhook } from "../_shared/githubHandoffHandlers.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  if (Number(req.headers.get("content-length") ?? "0") > 1_000_000) return new Response("payload too large", { status: 413 });
  const raw = await req.text();
  // The service-role client is created lazily, only after the signature has been verified.
  let svcClient: ReturnType<typeof createClient> | null = null;
  const svc = { rpc: (fn: string, args: Record<string, unknown>) => (svcClient ??= createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } })).rpc(fn, args) };
  const r = await handleWebhook({
    secret: Deno.env.get("GITHUB_WEBHOOK_SECRET"),
    applyEvent: async (delivery, event, action, summary) => {
      const { data, error } = await svc.rpc("ai_dev_gh_apply_event", { p_delivery: delivery, p_event: event, p_action: action, p_summary: summary });
      if (error) { console.error("apply_event failed", error.code); throw error; }
      return data;
    },
  }, raw, req.headers);
  // An ignored delivery is answered 202 and is otherwise invisible: log the (non-sensitive) reason so a silent drop can be diagnosed.
  if (r.status === 202) console.log("webhook ignored:", String((r.body as any)?.ignored ?? "").slice(0, 80));
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
});
