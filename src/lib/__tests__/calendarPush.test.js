import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { base64UrlToBytes, dateFromSearch, devicesLabel, pushSupport, subscriptionParts, PUSH_SW_SCOPE, PUSH_SW_URL } from "../calendarPush.js";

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
