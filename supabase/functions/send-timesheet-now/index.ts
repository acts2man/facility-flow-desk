// send-timesheet-now — issue ONE shift's timesheet link on demand (BUILD 5).
//
// The hourly `issue-timesheet-links` dispatcher only picks up shifts ~15 hours
// out, so a caregiver added to the board INSIDE that window would get nothing.
// The Scheduling board calls this function ("Send the timesheet now?") to issue
// the link immediately for a single shift.
//
// Security: the dispatcher is guarded by a secret cron_token that must NOT reach
// the browser. This function instead authenticates the CALLER (any signed-in CRM
// user) with their JWT, then proxies server-side to the dispatcher using the
// token from an environment secret. It never exposes the token to the client.
//
// Deploy (not applied automatically):
//   supabase functions deploy send-timesheet-now
//   supabase secrets set TIMESHEET_CRON_TOKEN=<the issue-timesheet-links cron_token>
// The dispatcher already treats `only_shift_ids` as a window bypass and is
// idempotent (skips when a link already exists), so repeat clicks are safe.

import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);

  const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
  const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
  const CRON_TOKEN = Deno.env.get("TIMESHEET_CRON_TOKEN");

  // Authenticate the caller with their bearer token — only signed-in users may
  // trigger a send.
  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return json({ ok: false, error: "unauthorized" }, 401);
  const authed = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: authHeader } } });
  const { data: userData, error: userErr } = await authed.auth.getUser();
  if (userErr || !userData?.user) return json({ ok: false, error: "unauthorized" }, 401);

  let body: any = {};
  try { body = await req.json(); } catch { /* empty */ }
  const shiftId = body?.schedule_assignment_id;
  if (!shiftId || typeof shiftId !== "string") return json({ ok: false, error: "missing_schedule_assignment_id" }, 400);

  if (!CRON_TOKEN) return json({ ok: false, error: "not_configured", detail: "TIMESHEET_CRON_TOKEN is not set" }, 500);

  // Proxy to the dispatcher for this single shift. only_shift_ids bypasses the
  // 15-hour window; the dispatcher stays the single source of send/idempotency.
  const resp = await fetch(`${SUPABASE_URL}/functions/v1/issue-timesheet-links`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ANON_KEY}` },
    body: JSON.stringify({ cron_token: CRON_TOKEN, only_shift_ids: [shiftId] }),
  });
  const result = await resp.json().catch(() => ({}));
  if (!resp.ok || result?.ok === false) {
    return json({ ok: false, error: "dispatch_failed", detail: result?.error || `status ${resp.status}` }, 502);
  }
  return json({ ok: true, sent: result?.sent ?? 0, skipped: result?.skipped ?? 0, results: result?.results ?? [] });
});
