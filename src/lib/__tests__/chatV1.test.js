import { describe, it, expect, vi } from "vitest";
vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }));
import { parseChatNotes, mentionQuery, mentionMatches, applyMention, seenByLine, safeFileName } from "@/lib/chatV1";

describe("chatV1 helpers", () => {
  it("parses notes and survives bad json", () => {
    expect(parseChatNotes({ notes: '{"participant_ids":["a"],"participant_names":["Ann"],"is_group":true}' })).toEqual({ ids: ["a"], names: ["Ann"], isGroup: true });
    expect(parseChatNotes({ notes: "nope" })).toEqual({ ids: [], names: [], isGroup: false });
  });
  it("finds and applies a mention", () => {
    expect(mentionQuery("hi @Bo")).toBe("Bo");
    expect(mentionQuery("hi there")).toBeNull();
    const people = [{ id: 1, name: "Bob Bb" }, { id: 2, name: "Cy Cc" }];
    expect(mentionMatches("bo", people)).toEqual([people[0]]);
    expect(applyMention("hi @Bo", "Bob Bb")).toBe("hi @Bob Bb ");
  });
  it("seen-by line", () => {
    const rows = [{ name: "Bob", last_read_at: "2027-01-02T10:00:00Z" }, { name: "Cy", last_read_at: null }];
    expect(seenByLine(rows, "2027-01-02T09:00:00Z")).toBe("Seen by Bob");
    expect(seenByLine([rows[0], { name: "Dee", last_read_at: "2027-01-02T12:00:00Z" }], "2027-01-02T09:00:00Z")).toBe("Seen by everyone");
    expect(seenByLine(rows, "2027-01-02T11:00:00Z")).toBe("");
  });
  it("safe names", () => { expect(safeFileName("a b/c.pdf")).toBe("a_b_c.pdf"); });
});

describe("Enter in the chat box", () => {
  it("sends on a computer and starts a new line on a touch screen", async () => {
    const { enterSends } = await import("@/lib/chatV1");
    expect(enterSends({ matchMedia: () => ({ matches: true }) })).toBe(false);
    expect(enterSends({ matchMedia: () => ({ matches: false }) })).toBe(true);
  });
});
