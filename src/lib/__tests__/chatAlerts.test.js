import { describe, it, expect } from "vitest";
import { shouldAlertChat, chatOpenPath, CHAT_ALERT_TITLE, CHAT_ALERT_BODY } from "@/lib/chatAlerts";

const me = { id: "u1", email: "me@x.com" };
const thread = { id: "t1", source_channel: "internal", assigned_to: "u9",
  notes: JSON.stringify({ participant_ids: ["u1", "u9"] }) };
const msg = { direction: "internal", thread_id: "t1", from_email: "other@x.com", body: "Mrs Smith fell" };

describe("chat alerts", () => {
  it("alerts a participant for someone else's message", () => {
    expect(shouldAlertChat({ message: msg, thread, user: me })).toBe(true);
  });
  it("not for own message, non-participant, or a non-internal message", () => {
    expect(shouldAlertChat({ message: { ...msg, from_email: "ME@x.com" }, thread, user: me })).toBe(false);
    expect(shouldAlertChat({ message: msg, thread, user: { id: "u2", email: "z@x.com" } })).toBe(false);
    expect(shouldAlertChat({ message: { ...msg, direction: "inbound" }, thread, user: me })).toBe(false);
    expect(shouldAlertChat({ message: msg, thread: null, user: me })).toBe(false);
  });
  it("not for the open chat unless the tab is hidden", () => {
    expect(shouldAlertChat({ message: msg, thread, user: me, activeThreadId: "t1" })).toBe(false);
    expect(shouldAlertChat({ message: msg, thread, user: me, activeThreadId: "t1", tabHidden: true })).toBe(true);
  });
  it("texts carry no message content", () => {
    expect(`${CHAT_ALERT_TITLE} ${CHAT_ALERT_BODY}`).not.toMatch(/smith|fell|resident/i);
    expect(chatOpenPath("a b")).toBe("/communications?tab=conversations&thread=a%20b");
  });
});
