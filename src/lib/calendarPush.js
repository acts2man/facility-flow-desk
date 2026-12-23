// Calendar phone notifications (Web Push): the pure rules. The browser calls live in calendarPushApi.js.
//
// A phone shows a notification at the top of its screen the morning of an activity and one hour before it
// (calendar_push_due() in migration 20261224223500 decides when). The phone has to agree once ("Allow"), and an
// iPhone only offers notifications to a web app added to its Home Screen.

/** What this browser can do, in the words the screen shows. */
export function pushSupport(env) {
  const e = env || {};
  if (!e.hasServiceWorker || !e.hasPushManager || !e.hasNotification) {
    if (e.isIos && !e.isStandalone) return { ok: false, reason: "ios_home_screen" };
    return { ok: false, reason: "unsupported" };
  }
  if (e.permission === "denied") return { ok: false, reason: "blocked" };
  return { ok: true, reason: null };
}

export function readEnv(win) {
  const w = win || (typeof window !== "undefined" ? window : null);
  if (!w) return {};
  const nav = w.navigator || {};
  const ua = String(nav.userAgent || "");
  const isIos = /iPad|iPhone|iPod/.test(ua) || (nav.platform === "MacIntel" && Number(nav.maxTouchPoints) > 1);
  const isStandalone = !!(nav.standalone || (w.matchMedia && w.matchMedia("(display-mode: standalone)").matches));
  return {
    hasServiceWorker: "serviceWorker" in nav,
    hasPushManager: "PushManager" in w,
    hasNotification: "Notification" in w,
    permission: "Notification" in w ? w.Notification.permission : "default",
    isIos,
    isStandalone,
  };
}

export const SUPPORT_MESSAGE = {
  ios_home_screen: "On an iPhone, first open the CRM in Safari, tap Share, then Add to Home Screen. Open the CRM from that icon and turn notifications on there.",
  unsupported: "This browser cannot show notifications. Try Chrome on Android, or the CRM added to an iPhone's Home Screen.",
  blocked: "Notifications are blocked for the CRM on this phone. Allow them in the phone's settings for this site, then try again.",
};

/** The phone wants the key as bytes; the server hands it over as base64url text. */
export function base64UrlToBytes(s) {
  const clean = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** What push_subscribe needs out of the browser's subscription. */
export function subscriptionParts(sub) {
  const j = sub && typeof sub.toJSON === "function" ? sub.toJSON() : sub || {};
  const keys = j.keys || {};
  return { endpoint: j.endpoint || "", p256dh: keys.p256dh || "", auth: keys.auth || "" };
}

/** A notification's ?date= link opens the calendar on that day; anything else is ignored. */
export function dateFromSearch(search) {
  const m = /(?:^|[?&])date=(\d{4}-\d{2}-\d{2})(?:&|$)/.exec(String(search || ""));
  if (!m) return null;
  const [y, mo, d] = m[1].split("-").map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? m[1] : null;
}

export function devicesLabel(n) {
  const k = Number(n) || 0;
  if (k === 0) return "Off";
  return k === 1 ? "On for 1 phone or browser" : `On for ${k} phones or browsers`;
}

export const PUSH_SW_URL = "/push-sw.js";
export const PUSH_SW_SCOPE = "/push-sw/";

/** Where this browser remembers whose CRM login turned its notifications on. */
export const PUSH_OWNER_KEY = "crm.calendarPush.owner";

/**
 * A phone's notifications belong to the login that turned them on. When nobody is signed in, or a different login
 * is signed in, the phone must stop getting that person's notifications ("forget"). A subscription with no recorded
 * owner is forgotten too, because we cannot tell whose it is.
 */
export function phonePushAction({ hasSubscription, ownerId, userId }) {
  if (!hasSubscription) return "keep";
  if (!userId || !ownerId || ownerId !== userId) return "forget";
  return "keep";
}

/** What the page says after Send a test: when it comes and that the person must leave the CRM to see it. */
export function testSentMessage(res) {
  const secs = Number(res?.delay) > 0 ? Number(res.delay) : 15;
  const where = Number(res?.devices) > 1 ? `your ${res.devices} phones` : "your phone";
  return {
    title: `Test coming to ${where} in ${secs} seconds`,
    description: "Go to your Home Screen or lock your phone now. A phone does not show the CRM's notifications while the CRM is open on the screen.",
  };
}
