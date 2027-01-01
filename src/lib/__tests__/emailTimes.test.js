import { describe, it, expect } from "vitest";
import {
  formatEmailDateTime, threadMatchesSearch, findRelatedThreads, describeOffset, parseEmailTimestamp,
} from "../emailTimes";

const NOW = new Date("2026-12-22T20:00:00Z"); // 12:00 PM Pacific

describe("formatEmailDateTime", () => {
  it("always shows date and time in Pacific", () => {
    expect(formatEmailDateTime("2026-12-22T17:41:00Z", NOW)).toBe("Today, 9:41 AM");
    expect(formatEmailDateTime("2026-12-21T17:41:00Z", NOW)).toBe("Yesterday, 9:41 AM");
    expect(formatEmailDateTime("2026-12-10T17:41:00Z", NOW)).toBe("Dec 10, 9:41 AM");
    expect(formatEmailDateTime("2025-12-10T17:41:00Z", NOW)).toBe("Dec 10, 2025, 9:41 AM");
  });
  it("handles postgres style stamps and bad input", () => {
    expect(formatEmailDateTime("2026-12-22 09:41:00-08", NOW)).toBe("Today, 9:41 AM");
    expect(formatEmailDateTime(null, NOW)).toBe("");
    expect(parseEmailTimestamp("nonsense")).toBeNull();
  });
});

describe("threadMatchesSearch", () => {
  const t = { subject: "Your code", last_message_preview: "123456", last_inbound_email: "NoReply@MasterCare.com", last_message_at: "2026-12-22T17:41:00Z" };
  it("matches sender, date, subject, preview, name", () => {
    expect(threadMatchesSearch(t, "Unknown", "mastercare")).toBe(true);
    expect(threadMatchesSearch(t, "Unknown", "dec 22")).toBe(true);
    expect(threadMatchesSearch(t, "Unknown", "12/22")).toBe(true);
    expect(threadMatchesSearch(t, "Unknown", "123456")).toBe(true);
    expect(threadMatchesSearch(t, "Jane Doe", "jane")).toBe(true);
    expect(threadMatchesSearch(t, "Unknown", "zzz")).toBe(false);
    expect(threadMatchesSearch(t, "x", "")).toBe(true);
    // every word, any order (Gmail style), not one exact phrase
    expect(threadMatchesSearch({ subject: "Mastercare received your invoice #Jane Doe Oct" }, "x", "Jane Doe BILL")).toBe(false);
    expect(threadMatchesSearch({ subject: "Mastercare received your invoice #Jane Doe Oct" }, "x", "doe invoice")).toBe(true);
    // a hit inside the message body counts
    expect(threadMatchesSearch({ id: "a", subject: "Mastercare received your invoice #Jane Doe Oct" }, "x", "Jane Doe BILL", new Set(["a"]))).toBe(true);
  });
});

describe("findRelatedThreads", () => {
  const mk = (id, at, email) => ({ id, last_message_at: at, last_inbound_email: email });
  const base = mk("a", "2026-12-22T17:00:00Z", "mc@x.com");
  const list = [
    base,
    mk("b", "2026-12-22T17:03:00Z", "mc@x.com"),
    mk("c", "2026-12-22T16:59:00Z", "other@y.com"),
    mk("d", "2026-12-22T20:30:00Z", "mc@x.com"),
    mk("e", null, "mc@x.com"),
  ];
  it("same sender first, within window, never itself", () => {
    const r = findRelatedThreads(base, list);
    expect(r.map(x => x.thread.id)).toEqual(["b", "c"]);
    expect(r[0].sameSender).toBe(true);
    expect(r[0].minutes).toBe(3);
  });
  it("returns nothing without a time", () => {
    expect(findRelatedThreads({ id: "z" }, list)).toEqual([]);
  });
  it("describes offsets", () => {
    expect(describeOffset(-3)).toBe("3 min before");
    expect(describeOffset(65)).toBe("1 hr 5 min after");
    expect(describeOffset(0)).toBe("same time");
  });
});

describe("one-letter search words", () => {
  it("must stand alone, so J does not match every email", () => {
    const mk = (preview) => ({ id: "t", subject: "", last_message_preview: preview });
    expect(threadMatchesSearch(mk("Payment for J. Doe"), "", "j doe")).toBe(true);
    expect(threadMatchesSearch(mk("Payment for Jane Doe"), "", "j doe")).toBe(false);
  });
});
