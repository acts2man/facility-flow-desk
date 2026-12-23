// Calendar phone notifications: the browser and database calls. Rules live in calendarPush.js.
// The signing key and every send stay on the server (edge function calendar-push); the browser only signs this phone up.
import { supabase } from "@/lib/supabaseClient";
import { base64UrlToBytes, PUSH_SW_SCOPE, PUSH_SW_URL, subscriptionParts } from "@/lib/calendarPush";

function fail(message, code) {
  const e = new Error(message || "That did not work.");
  e.code = code;
  return e;
}

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    if (error.code === "PGRST202" || /could not find the function/i.test(error.message || "")) {
      throw fail("Phone notifications are not set up yet.", "PGRST202");
    }
    throw fail(error.message, error.code);
  }
  if (data && data.ok === false) throw fail(data.error, data.code);
  return data;
}

async function invoke(action) {
  const { data, error } = await supabase.functions.invoke("calendar-push", { body: { action } });
  if (error) throw fail("The notification service did not answer. Try again in a minute.");
  if (!data || data.ok === false) throw fail(data?.message || "The notification service did not answer. Try again in a minute.", data?.reason);
  return data;
}

/** { public_key, devices } for the signed-in person; refused (42501) for anyone who cannot open the calendar. */
export const pushStatus = () => rpc("push_status");

async function registration() {
  const existing = await navigator.serviceWorker.getRegistration(PUSH_SW_SCOPE);
  if (existing) return existing;
  return navigator.serviceWorker.register(PUSH_SW_URL, { scope: PUSH_SW_SCOPE });
}

async function activeRegistration() {
  const reg = await registration();
  if (reg.active) return reg;
  const worker = reg.installing || reg.waiting;
  if (worker) {
    await new Promise((resolve) => {
      const done = () => { if (worker.state === "activated" || worker.state === "redundant") resolve(); };
      worker.addEventListener("statechange", done);
      done();
      setTimeout(resolve, 10_000);
    });
  }
  return reg;
}

/** The subscription this browser holds for the CRM, or null. */
export async function currentSubscription() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration(PUSH_SW_SCOPE);
  return reg ? reg.pushManager.getSubscription() : null;
}

/** Ask the phone (once), sign it up, and save it. Returns the person's device count. */
export async function turnOnNotifications() {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw fail(permission === "denied"
      ? "Notifications are blocked for the CRM on this phone. Allow them in the phone's settings, then try again."
      : "The phone did not allow notifications.", "not_granted");
  }
  let key = (await pushStatus())?.public_key;
  if (!key) key = (await invoke("init")).public_key;
  if (!key) throw fail("The notification service did not answer. Try again in a minute.");

  const reg = await activeRegistration();
  let sub = await reg.pushManager.getSubscription();
  const want = base64UrlToBytes(key);
  if (sub) {
    // a subscription made with another key cannot receive the CRM's messages
    const have = sub.options?.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
    if (have && (have.length !== want.length || have.some((b, i) => b !== want[i]))) {
      await sub.unsubscribe();
      sub = null;
    }
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
  const p = subscriptionParts(sub);
  const res = await rpc("push_subscribe", {
    p_endpoint: p.endpoint, p_p256dh: p.p256dh, p_auth: p.auth,
    p_user_agent: typeof navigator !== "undefined" ? navigator.userAgent : null,
  });
  return res?.devices ?? 1;
}

/** Turn this phone off: remove it on the server, then let the phone forget it. */
export async function turnOffNotifications() {
  const sub = await currentSubscription();
  if (!sub) return (await pushStatus())?.devices ?? 0;
  const res = await rpc("push_unsubscribe", { p_endpoint: sub.endpoint });
  try { await sub.unsubscribe(); } catch { /* the server copy is gone, which is what stops the messages */ }
  return res?.devices ?? 0;
}

/** Send a test notification to every phone the person has turned on. */
export async function sendTestNotification() {
  const res = await invoke("test");
  if (!res.devices) throw fail("No phone is turned on yet.", "no_devices");
  if (!res.delivered) throw fail("The phone makers' service did not take the test. Turn notifications off and on again on that phone.", "not_delivered");
  return res;
}
