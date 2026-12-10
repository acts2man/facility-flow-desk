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
  it("placement_agent has all five (owner decision 2026-11-12)", () => {
    expect(visibleNoteTypes("placement_agent")).toHaveLength(5);
    expect(hasAnyNoteAccess("placement_agent")).toBe(true);
  });
  it("accounting_manager has all five", () => {
    expect(visibleNoteTypes("accounting_manager")).toHaveLength(5);
    expect(hasAnyNoteAccess("accounting_manager")).toBe(true);
  });
  it("compliance_manager (Team Lead) has all five (owner decision 2026-12-10)", () => {
    expect(visibleNoteTypes("compliance_manager")).toHaveLength(5);
    expect(writableNoteTypes("compliance_manager")).toHaveLength(5);
    expect(hasAnyNoteAccess("compliance_manager")).toBe(true);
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

  it("care: caregiver + full-access roles + placement + compliance (Team Lead)", () => {
    const ids = usersWithReadAccess(users, "care").map(u => u.id);
    expect(ids).toContain("u1");
    expect(ids).toContain("u2");
    expect(ids).toContain("u5");
    expect(ids).toContain("u3");
    // Team Lead reads every type as of 2026-12-10, so she is now an eligible
    // follow-up assignee too.
    expect(ids).toContain("u4");
  });

  it("billing_general: excludes caregiver", () => {
    const ids = usersWithReadAccess(users, "billing_general").map(u => u.id);
    expect(ids).toEqual(["u2", "u3", "u4", "u5"]);
  });

  it("billing_collections: full-access roles + placement + compliance", () => {
    const ids = usersWithReadAccess(users, "billing_collections").map(u => u.id);
    expect(ids).toEqual(["u2", "u3", "u4", "u5"]);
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

  // accounting_manager is an override role (owner-confirmed 2026-11-01; added in
  // PR #296), so the "ordinary user" cases below use roles with no override.
  it("author cannot delete own note after 1 hour", () => {
    expect(canSoftDeleteNote("caregiver", oldNote, "author1", now)).toBe(false);
    expect(canSoftDeleteNote("home_director", oldNote, "author1", now)).toBe(false);
  });

  it("non-author within window cannot delete", () => {
    expect(canSoftDeleteNote("home_director", freshNote, "someone_else", now)).toBe(false);
    expect(canSoftDeleteNote("caregiver", freshNote, "someone_else", now)).toBe(false);
  });

  it("app_manager, executive_director, admin and accounting_manager can delete any note any time", () => {
    expect(canSoftDeleteNote("app_manager", oldNote, "someone_else", now)).toBe(true);
    expect(canSoftDeleteNote("executive_director", oldNote, "someone_else", now)).toBe(true);
    expect(canSoftDeleteNote("admin", oldNote, "someone_else", now)).toBe(true);
    expect(canSoftDeleteNote("accounting_manager", oldNote, "someone_else", now)).toBe(true);
  });

  // The 2026-12-10 note grant is view + add only. Reading every type must NOT
  // have made a Team Lead a note deleter.
  it("compliance_manager (Team Lead) is NOT a delete override role", () => {
    expect(canSoftDeleteNote("compliance_manager", oldNote, "someone_else", now)).toBe(false);
    expect(canSoftDeleteNote("compliance_manager", freshNote, "someone_else", now)).toBe(false);
    expect(canSoftDeleteNote("compliance_manager", oldNote, "author1", now)).toBe(false);
    // The universal author window still applies to her own brand-new note.
    expect(canSoftDeleteNote("compliance_manager", freshNote, "author1", now)).toBe(true);
  });

  it("returns false for missing note", () => {
    expect(canSoftDeleteNote("app_manager", null, "x", now)).toBe(false);
  });
});
