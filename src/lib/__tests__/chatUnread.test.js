import { describe, it, expect } from "vitest";
import { chatUnreadTotal, chatUnreadLabel, chatUnreadByThread } from "../chatUnread";

describe("chat unread", () => {
  it("adds counts and ignores junk", () => {
    expect(chatUnreadTotal([{ thread_id: "a", unread: 2 }, { thread_id: "b", unread: 3 }, { unread: -1 }, {}])).toBe(5);
    expect(chatUnreadTotal(null)).toBe(0);
  });
  it("labels", () => {
    expect(chatUnreadLabel(0)).toBeNull();
    expect(chatUnreadLabel(7)).toBe("7");
    expect(chatUnreadLabel(250)).toBe("99+");
  });
  it("maps by thread", () => {
    expect(chatUnreadByThread([{ thread_id: "a", unread: 2 }, { thread_id: "b", unread: 0 }])).toEqual({ a: 2 });
  });
});
