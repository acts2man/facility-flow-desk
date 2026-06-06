import { describe, it, expect } from "vitest";
import {
  visibleNoteTypes, writableNoteTypes, hasAnyNoteAccess,
  usersWithReadAccess, canSoftDeleteNote,
} from "@/lib/notesAccess";

describe("visible / writable note types", () => {
  it("caregiver sees and writes only care", () => {
    expect(visibleNoteTypes("caregiver")).toEqual(["care"]);
    expect(writableNoteTypes("caregiver")).toEqual(["care"]);
  });
  it("placement_agent has none", () => {
    expect(visibleNoteTypes("placement_agent")).toEqual([]);
    expect(hasAnyNoteAccess("placement_agent")).toBe(false);
  });
  it("accounting_manager has all five", () => {
    expect(visibleNoteTypes("accounting_manager")).toHaveLength(5);
    expect(hasAnyNoteAccess("accounting_manager")).toBe(true);
  });
  it("compliance_manager has none", () => {
    expect(hasAnyNoteAccess("compliance_manager")).toBe(false);
  });
});

describe("usersWithReadAccess — assignee dropdown filtering", () => {
  const users = [
    { id: "u1", functional_role: "caregiver" },
    { id: "u2", assigned_role: "accounting_manager" },
    { id: "u3", role: "placement_agent" },
    { id: "u4", functional_role: "compliance_manager" },
    { id: "u5", functional_role: "home_director" },
  ];

  it("care: caregiver + full-access roles, never placement/compliance", () => {
    const ids = usersWithReadAccess(users, "care").map(u => u.id);
    expect(ids).toContain("u1");
    expect(ids).toContain("u2");
    expect(ids).toContain("u5");
    expect(ids).not.toContain("u3");
    expect(ids).not.toContain("u4");
  });

  it("billing_general: excludes caregiver", () => {
    const ids = usersWithReadAccess(users, "billing_general").map(u => u.id);
    expect(ids).toEqual(["u2", "u5"]);
  });

  it("billing_collections: only full-access roles", () => {
    const ids = usersWithReadAccess(users, "billing_collections").map(u => u.id);
    expect(ids).toEqual(["u2", "u5"]);
  });

  it("handles non-array input", () => {
    expect(usersWithReadAccess(null, "care")).toEqual([]);
  });
});

describe("canSoftDeleteNote — deletion policy", () => {
  const now = new Date("2026-05-30T12:00:00Z").getTime();
  const freshNote = { author_user_id: "author1", created_date: "2026-05-30T11:30:00Z" }; // 30 min old
  const oldNote = { author_user_id: "author1", created_date: "2026-05-30T09:00:00Z" };   // 3 h old

  it("author can delete own note within 1 hour", () => {
    expect(canSoftDeleteNote("caregiver", freshNote, "author1", now)).toBe(true);
    expect(canSoftDeleteNote("accounting_manager", freshNote, "author1", now)).toBe(true);
  });

  it("author cannot delete own note after 1 hour", () => {
    expect(canSoftDeleteNote("caregiver", oldNote, "author1", now)).toBe(false);
    expect(canSoftDeleteNote("accounting_manager", oldNote, "author1", now)).toBe(false);
  });

  it("non-author within window cannot delete", () => {
    expect(canSoftDeleteNote("accounting_manager", freshNote, "someone_else", now)).toBe(false);
  });

  it("app_manager and executive_director can delete any note any time", () => {
    expect(canSoftDeleteNote("app_manager", oldNote, "someone_else", now)).toBe(true);
    expect(canSoftDeleteNote("executive_director", oldNote, "someone_else", now)).toBe(true);
  });

  it("returns false for missing note", () => {
    expect(canSoftDeleteNote("app_manager", null, "x", now)).toBe(false);
  });
});
