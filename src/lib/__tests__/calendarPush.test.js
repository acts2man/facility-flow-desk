import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { base64UrlToBytes, dateFromSearch, devicesLabel, phonePushAction, testSentMessage, pushSupport, subscriptionParts, PUSH_SW_SCOPE, PUSH_SW_URL } from "../calendarPush.js";

const root = process.cwd();
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const MIG = read("supabase/migrations/20261224223500_calendar_push_reminders.sql");

describe("calendar phone notifications: browser rules", () => {
  it("says what this phone can do", () => {
    const full = { hasServiceWorker: true, hasPushManager: true, hasNotification: true, permission: "default" };
    expect(pushSupport(full)).toEqual({ ok: true, reason: null });
    expect(pushSupport({ ...full, permission: "denied" }).reason).toBe("blocked");
    expect(pushSupport({ hasServiceWorker: true, isIos: true, isStandalone: false }).reason).toBe("ios_home_screen");
    expect(pushSupport({ hasServiceWorker: false }).reason).toBe("unsupported");
  });
  it("turns the server's key into bytes", () => {
    expect(Array.from(base64UrlToBytes("AQID_-8"))).toEqual([1, 2, 3, 255, 239]);
  });
  it("takes the address and keys out of a subscription", () => {
    const sub = { toJSON: () => ({ endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: "P", auth: "A" } }) };
    expect(subscriptionParts(sub)).toEqual({ endpoint: "https://fcm.googleapis.com/x", p256dh: "P", auth: "A" });
    expect(subscriptionParts(null)).toEqual({ endpoint: "", p256dh: "", auth: "" });
  });
  it("opens the day a notification names, and ignores a bad date", () => {
    expect(dateFromSearch("?date=2026-12-28")).toBe("2026-12-28");
    expect(dateFromSearch("?x=1&date=2026-12-28&y=2")).toBe("2026-12-28");
    expect(dateFromSearch("?date=2026-02-30")).toBeNull();
    expect(dateFromSearch("?date=tomorrow")).toBeNull();
    expect(dateFromSearch("")).toBeNull();
  });
  it("counts phones in plain words", () => {
    expect(devicesLabel(0)).toBe("Off");
    expect(devicesLabel(1)).toBe("On for 1 phone or browser");
    expect(devicesLabel(3)).toBe("On for 3 phones or browsers");
  });
});

describe("calendar phone notifications: the pieces stay where they belong", () => {
  it("the push worker has its own scope and never replaces the /sw.js kill switch", () => {
    expect(PUSH_SW_URL).toBe("/push-sw.js");
    expect(PUSH_SW_SCOPE).toBe("/push-sw/");
    const sw = read("public/push-sw.js");
    expect(sw).not.toMatch(/addEventListener\(\s*["']fetch["']/);
    expect(sw).not.toMatch(/caches\./);
    expect(read("public/sw.js")).toMatch(/self\.registration\.unregister\(\)/);
    expect(read("public/_headers")).toMatch(/\/push-sw\.js\n\s+Cache-Control: no-cache, no-store/);
  });
  it("the sender is declared (so a merge deploys it) with the login check on", () => {
    expect(read("supabase/config.toml")).toMatch(/\[functions\.calendar-push\]\nverify_jwt = true/);
  });
  it("the reminder text never reads the title, the notes or a resident", () => {
    const due = MIG.slice(MIG.indexOf("function public.calendar_push_due"), MIG.indexOf("function public.calendar_push_claim"));
    const select = due.slice(due.indexOf("select d.id"));
    expect(select).not.toMatch(/d\.title|d\.notes|resident/);
  });
  it("only accepted people on activities that are not cancelled", () => {
    expect(MIG).toMatch(/cp\.response = 'accepted'/);
    expect(MIG).toMatch(/where e\.cancelled_at is null/);
  });
  it("no key or token is written in the migration", () => {
    expect(MIG).toMatch(/decrypted_secret from vault\.decrypted_secrets where name='timesheet_cron_token'/);
    expect(MIG).not.toMatch(/BEGIN (EC )?PRIVATE KEY|"d":\s*"[A-Za-z0-9_-]{20,}/);
  });
  it("the tables are closed to every client role", () => {
    expect(MIG).toMatch(/revoke all on public\.push_subscription from public, anon, authenticated;/);
    expect(MIG).toMatch(/revoke all on public\.calendar_push_sent from public, anon, authenticated;/);
  });
});

describe("calendar phone notifications: a phone only gets the signed-in person's own reminders", () => {
  it("lets go of the subscription when nobody, or a different login, is signed in", () => {
    const a = "11111111-1111-1111-1111-111111111111";
    const b = "22222222-2222-2222-2222-222222222222";
    expect(phonePushAction({ hasSubscription: true, ownerId: a, userId: a })).toBe("keep");
    expect(phonePushAction({ hasSubscription: true, ownerId: a, userId: b })).toBe("forget");
    expect(phonePushAction({ hasSubscription: true, ownerId: a, userId: null })).toBe("forget");
    expect(phonePushAction({ hasSubscription: true, ownerId: null, userId: a })).toBe("forget");
    expect(phonePushAction({ hasSubscription: false, ownerId: a, userId: b })).toBe("keep");
  });
  it("every sign-in and sign-out checks the owner, and Log out removes the phone on the server first", () => {
    const auth = read("src/lib/AuthContext.jsx");
    const run = auth.slice(auth.indexOf("const runForSession"), auth.indexOf("const runForSession") + 600);
    expect(run).toMatch(/syncPhonePushOwner\(userId\)/);
    expect(auth).toMatch(/releasePhonePushBeforeSignOut\(\)\.finally\(\(\) => base44\.auth\.logout\(true\)\)/);
  });
  it("the owner is recorded before the phone subscribes", () => {
    const api = read("src/lib/calendarPushApi.js");
    const on = api.slice(api.indexOf("export async function turnOnNotifications"));
    expect(on.indexOf("setOwner(who.user.id)")).toBeGreaterThan(0);
    expect(on.indexOf("setOwner(who.user.id)")).toBeLessThan(on.indexOf("pushManager.subscribe"));
  });
  it("the server sends only to the people on the activity who accepted it, on their own phones", () => {
    expect(MIG).toMatch(/cp\.response = 'accepted'/);
    expect(MIG).toMatch(/s\.user_id = d\.uid/);
  });
});

describe("calendar phone notifications: the test on an iPhone", () => {
  it("tells the person to leave the CRM, because a phone does not show it while the CRM is open", () => {
    const one = testSentMessage({ devices: 1, delay: 15 });
    expect(one.title).toBe("Test coming to your phone in 15 seconds");
    expect(one.description).toMatch(/Home Screen or lock your phone/);
    expect(testSentMessage({ devices: 2, delay: 15 }).title).toBe("Test coming to your 2 phones in 15 seconds");
  });
  it("the server sends the test later and keeps running after it answers", () => {
    const fn = read("supabase/functions/calendar-push/index.ts");
    expect(fn).toMatch(/const TEST_DELAY_SECONDS = 15;/);
    expect(fn).toMatch(/EdgeRuntime/);
    expect(fn).toMatch(/waitUntil\(later\)/);
  });
  it("a toast on a phone sits below the status bar, not behind it", () => {
    expect(read("src/components/ui/toast.jsx")).toMatch(/pt-\[max\(1rem,env\(safe-area-inset-top\)\)\]/);
  });
});
