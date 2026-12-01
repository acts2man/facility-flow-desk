import { describe, it, expect } from "vitest";
import { normalizeChatTrackerRecord, normalizeChatTrackerSnapshot, draftAssignmentFromChatTracker } from "../claudeChatTrackerIntake.js";

const sample = { id: "c_1234abcd", title: "Resident transfer improvement", url: "https://claude.ai/chat/123e4567-e89b-12d3-a456-426614174000", owner: "Troy", status: "working", area: "Placement Pipeline", next: "Investigate resident transfer", lastActive: "2026-11-22", open: "Bug remains" };

describe("Claude Chat Tracker intake contract", () => {
  it("normalizes known Chat Tracker fields without granting implementation permission", () => {
    const item = normalizeChatTrackerRecord(sample);
    expect(item).toMatchObject({ source: "claude_chat_tracker", source_id: sample.id, owner_label: "Troy", status: "working", next_step: sample.next, outstanding: sample.open, requires_human_triage: true, approved_for_implementation: false });
  });
  it("does not confuse completed chat context with authorization", () => {
    const item = normalizeChatTrackerRecord({ ...sample, status: "done", approved_for_implementation: true, protected_review_required: false });
    expect(item.approved_for_implementation).toBe(false);
    expect(item.protected_review_required).toBeNull();
  });
  it("rejects external and spoofed Claude links", () => {
    for (const url of ["https://claude.ai.evil.test/chat/a", "http://claude.ai/chat/a", "https://evil.test/", "https://user:pass@claude.ai/chat/a", "javascript:alert(1)"]) {
      expect(() => normalizeChatTrackerRecord({ ...sample, url })).toThrow("Unsupported Claude source URL");
    }
  });
  it("never accepts duplicate IDs in a snapshot", () => {
    expect(() => normalizeChatTrackerSnapshot([sample, { ...sample, title: "Duplicate" }])).toThrow(/Duplicate/);
  });
  it("bounds imported text and rejects malformed records", () => {
    expect(normalizeChatTrackerRecord({ ...sample, scope: "x".repeat(7000) }).scope).toHaveLength(6000);
    expect(() => normalizeChatTrackerRecord({ title: "Missing id" })).toThrow();
    expect(() => normalizeChatTrackerSnapshot({})).toThrow();
  });
  it("defaults unknown status and area to non-executable holding state", () => {
    expect(normalizeChatTrackerRecord({ ...sample, status: "execute", area: "Unknown" })).toMatchObject({ status: "hold", area: "Other" });
  });
});

describe("reviewed task handoff", () => {
  it("prepares readable editable context with no acceptance, dispatch or authorization", () => {
    const source = normalizeChatTrackerRecord({ ...sample, scope: "Review behavior", built: "Form exists" });
    const draft = draftAssignmentFromChatTracker(source);
    expect(draft).toMatchObject({ kind: "feature", area: "dashboard_ui", title: sample.title, acceptance: "" });
    expect(draft.description).toContain("Source: " + sample.url);
    expect(draft.description).toContain("Scope:\nReview behavior");
    expect(draft.description).toContain("Remaining:\nBug remains");
    expect(draft).not.toHaveProperty("approved_for_implementation");
    expect(draft).not.toHaveProperty("status");
  });
  it("refuses unreviewed fabricated authorization and raw unnormalized inputs", () => {
    const source = normalizeChatTrackerRecord(sample);
    expect(() => draftAssignmentFromChatTracker({ ...source, approved_for_implementation: true })).toThrow();
    expect(() => draftAssignmentFromChatTracker(sample)).toThrow();
  });
});
