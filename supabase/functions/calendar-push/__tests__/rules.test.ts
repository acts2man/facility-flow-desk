import { describe, expect, it } from "vitest";
import { decideCaller, isUsableDevice, payloadFor, safeUrl, statusOf, taskPayload, testPayload } from "../rules.ts";

const eq = (a: string, b: string) => a === b;
const base = { cronToken: "tok", anonKey: "anon", serviceKey: "svc", safeEqual: eq };

describe("calendar-push: who may call it", () => {
  it("the scheduled run needs the cron token in the body", () => {
    expect(decideCaller({ ...base, action: "send_due", bodyToken: "tok", bearer: "" }).kind).toBe("cron");
    expect(decideCaller({ ...base, action: "send_due", bodyToken: "bad", bearer: "jwt" }).kind).toBe("refused");
    expect(decideCaller({ ...base, action: "send_due", bodyToken: 5, bearer: "" }).kind).toBe("refused");
  });
  it("send_tasks (the chat trigger) needs the same cron token", () => {
    expect(decideCaller({ ...base, action: "send_tasks", bodyToken: "tok", bearer: "" }).kind).toBe("cron");
    expect(decideCaller({ ...base, action: "send_tasks", bodyToken: "bad", bearer: "anon" }).kind).toBe("refused");
  });
  it("refuses the scheduled run when CRON_TOKEN is not set", () => {
    expect(decideCaller({ ...base, cronToken: "", action: "send_due", bodyToken: "", bearer: "" }).kind).toBe("refused");
  });
  it("a signed-in person may make the key or send a test, never with the anon or service key", () => {
    expect(decideCaller({ ...base, action: "test", bodyToken: "", bearer: "jwt" }).kind).toBe("user");
    expect(decideCaller({ ...base, action: "init", bodyToken: "", bearer: "jwt" }).kind).toBe("user");
    expect(decideCaller({ ...base, action: "test", bodyToken: "tok", bearer: "anon" }).kind).toBe("refused");
    expect(decideCaller({ ...base, action: "test", bodyToken: "", bearer: "svc" }).kind).toBe("refused");
    expect(decideCaller({ ...base, action: "test", bodyToken: "", bearer: "" }).kind).toBe("refused");
  });
  it("an unknown action is refused", () => {
    expect(decideCaller({ ...base, action: "send_all", bodyToken: "tok", bearer: "jwt" })).toEqual({ kind: "refused", status: 400, reason: "unknown_action" });
  });
});

describe("calendar-push: what the phone gets", () => {
  it("only a path inside the CRM", () => {
    expect(safeUrl("/my-calendar?date=2026-12-28")).toBe("/my-calendar?date=2026-12-28");
    expect(safeUrl("https://evil.example")).toBe("/my-calendar");
    expect(safeUrl("//evil.example")).toBe("/my-calendar");
    expect(safeUrl(null)).toBe("/my-calendar");
  });
  it("carries the server's text and a tag per reminder", () => {
    const p = JSON.parse(payloadFor({ entry_id: "e1", kind: "hour", starts_at: "2026-12-28T22:00:00+00:00",
      title: "Meeting in 1 hour", body: "Starts at 2:00 PM · Oak", url: "/my-calendar?date=2026-12-28" }));
    expect(p).toEqual({ title: "Meeting in 1 hour", body: "Starts at 2:00 PM · Oak", url: "/my-calendar?date=2026-12-28",
      tag: "cal-e1-hour-2026-12-28T22:00:00+00:00" });
    expect(JSON.parse(testPayload()).url).toBe("/my-calendar");
  });
  it("a task notification is one of the general sentences, or nothing", () => {
    const t = { id: "q1", body: "You have 2 tasks due today. Open the CRM.", url: "/tasks", devices: [] };
    expect(JSON.parse(taskPayload(t)!)).toEqual({ title: "Tasks", body: t.body, url: "/tasks", tag: "task-q1" });
    const c = { id: "c1", body: "You have a new chat message. Open the CRM.", url: "/communications" };
    expect(JSON.parse(taskPayload(c)!)).toEqual({ title: "Chat", body: c.body, url: "/communications", tag: "chat-c1" });
    expect(taskPayload({ ...c, body: `${c.body} Jane Example` })).toBeNull();
    expect(taskPayload({ ...t, body: "Overdue: Refill for Jane Example" })).toBeNull();
    expect(taskPayload({ ...t, body: `${t.body} Jane Example` })).toBeNull();
  });
  it("reads how a send ended", () => {
    expect(statusOf(null)).toBe(201);
    expect(statusOf({ response: { status: 410 } })).toBe(410);
    expect(statusOf(new Error("network"))).toBe(0);
  });
  it("only https phone addresses are used", () => {
    expect(isUsableDevice({ id: "a", endpoint: "https://fcm.googleapis.com/x", p256dh: "k", auth: "a" })).toBe(true);
    expect(isUsableDevice({ id: "a", endpoint: "http://x", p256dh: "k", auth: "a" })).toBe(false);
    expect(isUsableDevice(null)).toBe(false);
  });
});
