// calendar-push: the rules, kept apart from the network so they can be tested (rules.test.ts).
import { isPrivateSubject } from "../_shared/privateTaskEmail.ts";

export type Device = { id: string; endpoint: string; p256dh: string; auth: string };
export type DueReminder = {
  entry_id: string; user_id: string; kind: "morning" | "hour"; starts_at: string;
  title: string; body: string; url: string; devices: Device[] | null;
};

// Who is asking. The scheduled job may only send what is due; everyone else must be a signed-in person.
export type Caller = { kind: "cron" } | { kind: "user" } | { kind: "refused"; status: number; reason: string };

export function decideCaller(i: {
  action: string; cronToken: string; bodyToken: unknown; bearer: string; anonKey: string; serviceKey: string;
  safeEqual: (a: string, b: string) => boolean;
}): Caller {
  if (i.action === "send_due" || i.action === "send_tasks") {
    if (i.cronToken && typeof i.bodyToken === "string" && i.safeEqual(i.bodyToken, i.cronToken)) return { kind: "cron" };
    return { kind: "refused", status: 401, reason: "not_allowed" };
  }
  if (i.action !== "init" && i.action !== "test") return { kind: "refused", status: 400, reason: "unknown_action" };
  if (!i.bearer || i.bearer === i.anonKey || i.bearer === i.serviceKey) return { kind: "refused", status: 401, reason: "not_signed_in" };
  return { kind: "user" };
}

// What the phone shows. The text comes from calendar_push_due (kind of activity, time, place); never a title, note or
// resident name, because it shows on a locked screen.
export function payloadFor(r: Pick<DueReminder, "entry_id" | "kind" | "starts_at" | "title" | "body" | "url">): string {
  return JSON.stringify({
    title: r.title, body: r.body, url: safeUrl(r.url),
    tag: `cal-${r.entry_id}-${r.kind}-${r.starts_at}`,
  });
}

export type TaskPush = { id: string; user_id: string; body: string; url: string; devices: Device[] | null };

// A task notification: one of the general sentences from privateTaskEmail.ts, or nothing at all.
// Internal Chat uses the same queue with ONE fixed sentence (chat_push_on_message) and opens Communications.
export const CHAT_SENTENCE = "You have a new chat message. Open the CRM.";

export const CHAT_MENTION_SENTENCE = "You were mentioned in a chat. Open the CRM.";

export function taskPayload(t: Pick<TaskPush, "id" | "body" | "url">): string | null {
  if (t.body === CHAT_SENTENCE || t.body === CHAT_MENTION_SENTENCE) {
    return JSON.stringify({ title: "Chat", body: t.body, url: "/communications", tag: `chat-${t.id}` });
  }
  if (!isPrivateSubject(t.body)) return null;
  const url = safeUrl(t.url);
  return JSON.stringify({ title: "Tasks", body: t.body, url: url.startsWith("/tasks") ? url : "/tasks", tag: `task-${t.id}` });
}

export function testPayload(): string {
  return JSON.stringify({
    title: "Phone notifications are on",
    body: "This is a test. Task alerts and calendar reminders will show here.",
    url: "/my-calendar", tag: "cal-test",
  });
}

// only a path inside the CRM, never another site
export function safeUrl(u: unknown): string {
  const s = typeof u === "string" ? u : "";
  return s.startsWith("/") && !s.startsWith("//") ? s : "/my-calendar";
}

// how a send ended, for calendar_push_record: 2xx delivered, 404/410 gone, anything else a failure (0 = never answered)
export function statusOf(err: unknown): number {
  if (err === null || err === undefined) return 201;
  const r = (err as { response?: { status?: unknown } }).response;
  const st = r && typeof r.status === "number" ? r.status : 0;
  return st;
}

export function isUsableDevice(d: unknown): d is Device {
  const x = d as Device;
  return !!x && typeof x.id === "string" && typeof x.endpoint === "string" && x.endpoint.startsWith("https://")
    && typeof x.p256dh === "string" && typeof x.auth === "string";
}
