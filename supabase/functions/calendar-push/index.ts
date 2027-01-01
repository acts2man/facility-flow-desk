// calendar-push: phone notifications for the calendar (Web Push).
//   * send_due  - pg_cron every 5 minutes (body.cron_token = the CRON_TOKEN function secret). Sends the reminders that
//                 calendar_push_due() says are due: the morning of an activity and one hour before it. Then it sends the
//                 task notifications waiting in task_push_queue (crm-send-messages queues one per task email); a
//                 problem there is reported and never touches the calendar reminders, which have already gone.
//   * send_tasks - same cron token. Sends ONLY the waiting task / chat notifications, right away: the chat trigger calls it
//                 (pg_net) the moment a message is saved, so a phone buzzes in seconds. send_due stays as the backup.
//   * init      - a signed-in calendar user, the first time anyone turns notifications on: makes the signing key (kept in
//                 Vault through push_vapid_init) and returns the public half the phone needs.
//   * test      - a signed-in calendar user: sends a test notification to their own phones, 15 seconds later (an iPhone
//                 shows nothing from a Home Screen web app while it is open, so the person leaves the CRM first).
// verify_jwt is ON (supabase/config.toml). Who may use it is decided by the database (push_status() refuses anyone who
// cannot open the calendar), asked with the caller's own token.
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import * as webpush from "jsr:@negrel/webpush@0.5.0";
import { bearerToken, safeEqual } from "../_shared/crmSendAuth.ts";
import { decideCaller, type Device, type DueReminder, isUsableDevice, payloadFor, statusOf, taskPayload, type TaskPush, testPayload } from "./rules.ts";

const TEST_DELAY_SECONDS = 15;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// identifies the CRM to the phone makers' push services (they use it only to contact the sender about problems)
const CONTACT = "https://sacseniorcarecrm.com";

type Keys = { publicKey: string; vapid: webpush.ExportedVapidKeys };

async function loadKeys(svc: SupabaseClient, create: boolean): Promise<Keys | null> {
  const { data, error } = await svc.rpc("push_vapid_get");
  if (error) throw new Error("push_vapid_get: " + error.message);
  let row = data as { public?: string; private?: string } | null;
  if (!row && create) {
    const made = await webpush.generateVapidKeys({ extractable: true });
    const exported = await webpush.exportVapidKeys(made);
    const appKey = await webpush.exportApplicationServerKey(made);
    const st = await svc.rpc("push_vapid_init", { p_public: appKey, p_private: JSON.stringify(exported) });
    if (st.error) throw new Error("push_vapid_init: " + st.error.message);
    row = st.data as { public?: string; private?: string } | null;
  }
  if (!row?.public || !row?.private) return null;
  return { publicKey: row.public, vapid: JSON.parse(row.private) as webpush.ExportedVapidKeys };
}

// one message to one phone. A new application server per message: its encryption key is used for that message only.
async function sendOne(vapidKeys: CryptoKeyPair, d: Device, payload: string, ttl: number): Promise<number> {
  try {
    const server = await webpush.ApplicationServer.new({ contactInformation: CONTACT, vapidKeys });
    const sub = server.subscribe({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } });
    await sub.pushTextMessage(payload, { ttl, urgency: webpush.Urgency.High });
    return statusOf(null);
  } catch (e) {
    return statusOf(e);
  }
}

async function sendToDevices(svc: SupabaseClient, vapidKeys: CryptoKeyPair, devices: unknown, payload: string, ttl: number,
  rec: { entry: string | null; user: string | null; kind: string | null; starts: string | null }) {
  const list = (Array.isArray(devices) ? devices : []).filter(isUsableDevice);
  const results: { id: string; status: number }[] = [];
  for (const d of list) results.push({ id: d.id, status: await sendOne(vapidKeys, d, payload, ttl) });
  const r = await svc.rpc("calendar_push_record", {
    p_entry: rec.entry, p_user: rec.user, p_kind: rec.kind, p_starts_at: rec.starts, p_results: results,
  });
  if (r.error) console.error("calendar_push_record", r.error.message);
  return { devices: list.length, delivered: results.filter((x) => x.status >= 200 && x.status < 300).length };
}

// the task notifications waiting to go out. Never throws: the calendar part of the run is already done.
async function sendTaskPushes(svc: SupabaseClient, vapidKeys: CryptoKeyPair) {
  const out = { sent: 0, delivered: 0, error: undefined as string | undefined };
  try {
    const { data, error } = await svc.rpc("task_push_take", { p_limit: 50 });
    if (error) throw new Error(error.message);
    for (const t of (data ?? []) as TaskPush[]) {
      const payload = taskPayload(t);
      if (!payload) continue; // not one of the allowed sentences
      const res = await sendToDevices(svc, vapidKeys, t.devices, payload, 4 * 3600,
        { entry: null, user: null, kind: null, starts: null });
      out.sent++; out.delivered += res.delivered;
      const r = await svc.rpc("task_push_record", { p_id: t.id, p_devices: res.devices, p_delivered: res.delivered });
      if (r.error) console.error("task_push_record", r.error.message);
    }
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
    console.error("task pushes", out.error);
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, reason: "method_not_allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const svc = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const action = String(body.action ?? "");
  const authHeader = req.headers.get("Authorization") || "";
  const caller = decideCaller({
    action, cronToken: Deno.env.get("CRON_TOKEN") ?? "", bodyToken: body.cron_token,
    bearer: bearerToken(authHeader), anonKey, serviceKey, safeEqual,
  });
  if (caller.kind === "refused") return json({ ok: false, reason: caller.reason }, caller.status);

  try {
    if (caller.kind === "cron") {
      const keys = await loadKeys(svc, true);
      if (!keys) return json({ ok: false, reason: "no_key" }, 500);
      const vapidKeys = await webpush.importVapidKeys(keys.vapid, { extractable: false });
      if (action === "send_tasks") return json({ ok: true, tasks: await sendTaskPushes(svc, vapidKeys) });
      const { data, error } = await svc.rpc("calendar_push_due", { p_now: new Date().toISOString(), p_limit: 200 });
      if (error) return json({ ok: false, reason: "due_failed", message: error.message }, 500);
      let sent = 0, delivered = 0, skipped = 0;
      for (const r of (data ?? []) as DueReminder[]) {
        const claim = await svc.rpc("calendar_push_claim", {
          p_entry: r.entry_id, p_user: r.user_id, p_kind: r.kind, p_starts_at: r.starts_at,
        });
        if (claim.error || claim.data !== true) { skipped++; continue; }
        // a reminder that is not delivered within the hour is no use
        const res = await sendToDevices(svc, vapidKeys, r.devices, payloadFor(r), r.kind === "hour" ? 3600 : 4 * 3600,
          { entry: r.entry_id, user: r.user_id, kind: r.kind, starts: r.starts_at });
        sent++; delivered += res.delivered;
      }
      const tasks = await sendTaskPushes(svc, vapidKeys);
      return json({ ok: true, reminders: sent, delivered, skipped, tasks });
    }

    // a signed-in person: the database decides whether they may use calendar notifications at all
    const asCaller = createClient(url, anonKey, {
      global: { headers: { Authorization: authHeader } }, auth: { persistSession: false, autoRefreshToken: false },
    });
    const st = await asCaller.rpc("push_status");
    if (st.error) return json({ ok: false, reason: "not_allowed" }, 403);
    const { data: who } = await asCaller.auth.getUser();
    const uid = who?.user?.id;
    if (!uid) return json({ ok: false, reason: "not_signed_in" }, 401);

    if (action === "init") {
      const keys = await loadKeys(svc, true);
      if (!keys) return json({ ok: false, reason: "no_key" }, 500);
      return json({ ok: true, public_key: keys.publicKey });
    }

    // test: the caller's own phones only. It goes out TEST_DELAY_SECONDS later, because an iPhone does not show a
    // notification from a Home Screen web app while that app is open: the person leaves the CRM, then it arrives.
    const keys = await loadKeys(svc, false);
    if (!keys) return json({ ok: false, reason: "no_key", message: "Turn notifications on first." });
    const vapidKeys = await webpush.importVapidKeys(keys.vapid, { extractable: false });
    const { data: devices, error } = await svc.rpc("push_devices_of", { p_user: uid });
    if (error) return json({ ok: false, reason: "devices_failed" }, 500);
    const list = Array.isArray(devices) ? devices : [];
    if (!list.length) return json({ ok: true, devices: 0, delivered: 0, delay: 0 });
    const later = (async () => {
      await new Promise((r) => setTimeout(r, TEST_DELAY_SECONDS * 1000));
      try {
        await sendToDevices(svc, vapidKeys, list, testPayload(), 600, { entry: null, user: null, kind: null, starts: null });
      } catch (e) {
        console.error("calendar-push test", e instanceof Error ? e.message : String(e));
      }
    })();
    // keep the function alive after answering (the page may already be in the background)
    // deno-lint-ignore no-explicit-any
    const rt = (globalThis as any).EdgeRuntime;
    if (rt && typeof rt.waitUntil === "function") rt.waitUntil(later); else await later;
    return json({ ok: true, devices: list.length, delay: TEST_DELAY_SECONDS });
  } catch (e) {
    console.error("calendar-push", e instanceof Error ? e.message : String(e));
    return json({ ok: false, reason: "error" }, 500);
  }
});
