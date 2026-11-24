import { describe, it, expect } from "vitest";
import { normalizeChatTrackerRecord, draftAssignmentFromChatTracker } from "../claudeChatTrackerIntake.js";
import { chatToInboxRow, inboxEditableSummary, storedProjectToDraftSource } from "../claudeProjectInbox.js";

const sample = { id: "c_alpha_123", title: "Improve task board", url: "https://claude.ai/chat/a1",
  status: "working", area: "Tasks & Alerts", scope: "Display tasks", built: "Initial grid", open: "Filter remains", next: "Review filter" };

describe("persistent Claude project inbox", () => {
  it("maps only normalized, unapproved chat context", () => {
    const row = chatToInboxRow(normalizeChatTrackerRecord(sample));
    expect(row).toMatchObject({ source: "claude_chat_tracker", source_id: sample.id, chat_status: "working" });
    expect(row).not.toHaveProperty("approved_for_implementation");
    expect(row).not.toHaveProperty("imported_by");
    expect(row).not.toHaveProperty("updated_at");
  });
  it("refuses raw input and attempts to mark source approved", () => {
    expect(() => chatToInboxRow(sample)).toThrow();
    expect(() => chatToInboxRow({ ...normalizeChatTrackerRecord(sample), approved_for_implementation: true })).toThrow();
  });
  it("updates only editable summaries, not authorization or source identity", () => {
    const row = { ...chatToInboxRow(normalizeChatTrackerRecord(sample)), imported_by: "someone-else", approved_for_implementation: true };
    const editable = inboxEditableSummary(row);
    expect(editable).toHaveProperty("next_step", sample.next);
    for (const key of ["source", "source_id", "imported_by", "approved_for_implementation", "updated_at"]) {
      expect(editable).not.toHaveProperty(key);
    }
  });
  it("returns saved records to the existing human-reviewed draft path", () => {
    const row = { ...chatToInboxRow(normalizeChatTrackerRecord(sample)) };
    const source = storedProjectToDraftSource(row);
    expect(source).toMatchObject({ status: "working", requires_human_triage: true, approved_for_implementation: false });
    const draft = draftAssignmentFromChatTracker(source);
    expect(draft.acceptance).toBe("");
    expect(draft.description).toContain("Review filter");
  });
  it("rejects unknown saved source", () => {
    expect(() => storedProjectToDraftSource({ source: "support_ticket" })).toThrow();
  });
});
