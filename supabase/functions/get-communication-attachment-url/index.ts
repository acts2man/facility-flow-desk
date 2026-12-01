// get-communication-attachment-url
//
// Returns a short-lived SIGNED download link for one communication attachment.
// Called by the thread view (GHLThreadPanel) when someone clicks an attachment.
//
// Why this file exists: the copy that was live (v74) had verify_jwt = false and
// no check of its own, used the service-role key, and answered with
// getPublicUrl() under the key "signed_url". Anyone who knew an attachment id
// could ask for the link without logging in. This version:
//   * requires a signed-in user (a real user JWT - the anon key and the
//     service-role key are refused), and
//   * returns createSignedUrl() (1 hour), not a public URL, so it keeps working
//     unchanged when the communication-attachments bucket is made private.
//
// Scope, by the owner's decision (2026-11-24): "no anonymous links" only. There
// is no per-inbox / per-role check here; any signed-in user who has an
// attachment id can get a link, which matches the storage policy
// comm_attachments_auth_all. Do not add role scoping without a new decision.
//
// Deploy by hand with JWT verification ON (the default: `supabase functions deploy
// get-communication-attachment-url`, WITHOUT --no-verify-jwt). The platform then turns away any request that carries
// no valid login before this code runs. The public (anon) key is itself a valid JWT, so it passes that platform check;
// the code below therefore ALSO refuses the anon key and the service-role key by name, and asks Auth who the token
// belongs to. Both locks stay on. Not declared in supabase/config.toml, so a merge does NOT deploy it.
//
// A signed-out or expired session now gets the platform's own 401 ("Invalid JWT") instead of { error: "unauthorized" }.
// Both callers (GHLThreadPanel, ResidentDocumentsTab) already do nothing when no signed_url comes back.
//
// Response shape is unchanged for callers: { signed_url } on success and
// { error } (HTTP 200) for not-found, as before. Unauthenticated callers get
// HTTP 401 { error: "unauthorized" }.

import { createClient } from "npm:@supabase/supabase-js@2";

const BUCKET = "communication-attachments";
const SIGNED_URL_SECONDS = 60 * 60; // 1 hour, as the UI comment promises

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Content-Type": "application/json",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: CORS });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const URL_ = Deno.env.get("SUPABASE_URL")!;
  const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
  const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  // 1. Must be a signed-in user. The anon key is itself a valid JWT, so reject
  //    it (and the service key) explicitly, then ask Auth who the token belongs to.
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!jwt || jwt === ANON || jwt === SVC) return json({ error: "unauthorized" }, 401);

  const userDb = createClient(URL_, ANON, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false },
  });
  const { data: userData } = await userDb.auth.getUser(jwt);
  if (!userData?.user) return json({ error: "unauthorized" }, 401);

  try {
    const { attachment_id } = await req.json();
    if (!attachment_id) return json({ error: "missing attachment_id" });

    const admin = createClient(URL_, SVC, { auth: { persistSession: false } });
    const { data: row, error } = await admin
      .from("communication_attachment")
      .select("storage_path")
      .eq("id", attachment_id)
      .maybeSingle();
    if (error || !row?.storage_path) return json({ error: "not_found" });

    const { data: signed, error: signErr } = await admin.storage
      .from(BUCKET)
      .createSignedUrl(row.storage_path, SIGNED_URL_SECONDS);
    if (signErr || !signed?.signedUrl) return json({ error: "sign_failed" });

    return json({ signed_url: signed.signedUrl });
  } catch (e) {
    return json({ error: String(e) });
  }
});
