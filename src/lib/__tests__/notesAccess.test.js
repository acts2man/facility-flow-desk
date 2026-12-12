import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  visibleNoteTypes, writableNoteTypes, hasAnyNoteAccess,
  usersWithReadAccess, canSoftDeleteNote, canRestoreNote, canEditNote, NOTE_DELETE_RESTORE_OVERRIDE_ROLES,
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
    // The author window applies to everyone, Accounting Manager included.
    expect(canSoftDeleteNote("accounting_manager", freshNote, "author1", now)).toBe(true);
  });

  it("author cannot delete own note after 1 hour", () => {
    expect(canSoftDeleteNote("caregiver", oldNote, "author1", now)).toBe(false);
    expect(canSoftDeleteNote("home_director", oldNote, "author1", now)).toBe(false);
  });

  it("non-author within window cannot delete", () => {
    expect(canSoftDeleteNote("home_director", freshNote, "someone_else", now)).toBe(false);
    expect(canSoftDeleteNote("caregiver", freshNote, "someone_else", now)).toBe(false);
  });

  it("app_manager, executive_director and admin can delete any note any time", () => {
    expect(canSoftDeleteNote("app_manager", oldNote, "someone_else", now)).toBe(true);
    expect(canSoftDeleteNote("executive_director", oldNote, "someone_else", now)).toBe(true);
    expect(canSoftDeleteNote("admin", oldNote, "someone_else", now)).toBe(true);
  });

  // Owner decision 2026-12-11: Accounting Manager is NOT a delete / restore override.
  it("accounting_manager cannot delete someone else's note, or her own after 1 hour", () => {
    expect(canSoftDeleteNote("accounting_manager", oldNote, "someone_else", now)).toBe(false);
    expect(canSoftDeleteNote("accounting_manager", freshNote, "someone_else", now)).toBe(false);
    expect(canSoftDeleteNote("accounting_manager", oldNote, "author1", now)).toBe(false);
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

describe("canRestoreNote — restore policy", () => {
  const note = { author_user_id: "author1" };

  it("the author may restore their own note at any time", () => {
    expect(canRestoreNote("caregiver", note, "author1")).toBe(true);
    expect(canRestoreNote("accounting_manager", note, "author1")).toBe(true);
  });

  it("app_manager, executive_director and admin may restore anyone's note", () => {
    for (const r of ["app_manager", "executive_director", "admin"]) {
      expect(canRestoreNote(r, note, "someone_else")).toBe(true);
    }
  });

  it("accounting_manager and every other role may NOT restore someone else's note", () => {
    for (const r of ["accounting_manager", "compliance_manager", "home_director", "home_admin", "office_manager",
      "resident_services_coordinator", "placement_agent", "caregiver", null, undefined]) {
      expect(canRestoreNote(r, note, "someone_else")).toBe(false);
    }
    expect(canRestoreNote("app_manager", null, "x")).toBe(false);
  });
});

describe("delete / restore override list matches the database", () => {
  const sqlWithComments = fs.readFileSync(
    path.resolve(__dirname, "../../../supabase/migrations/20261211140500_notes_delete_gate_and_close_delete_policy.sql"),
    "utf8",
  );
  const sql = sqlWithComments.replace(/^\s*--.*$/gm, "");
  const lists = [...sql.matchAll(/v_role in \(([^)]*)\)/g)].map((m) => m[1].match(/'([a-z_]+)'/g).map((x) => x.replace(/'/g, "")));

  it("note_soft_delete and note_restore each carry exactly the JS list", () => {
    expect(lists).toHaveLength(2);
    for (const l of lists) expect([...l].sort()).toEqual([...NOTE_DELETE_RESTORE_OVERRIDE_ROLES].sort());
  });

  it("the migration drops the open FOR ALL policy and creates no DELETE policy on the three note tables", () => {
    for (const t of ["resident_note", "care_note", "note_follow_up"]) {
      expect(sql).toMatch(new RegExp(`drop policy if exists authenticated_all on public\\.${t};`));
    }
    expect(sql).not.toMatch(/for delete/i);
    expect(sql).not.toMatch(/for all/i);
    expect(sql).toMatch(/notify pgrst, 'reload schema';/);
  });
});

describe("canEditNote — only App Manager / Executive Director / admin edit someone else's note", () => {
  const now = new Date("2026-12-12T12:00:00Z").getTime();
  const freshNote = { author_user_id: "author1", created_date: "2026-12-12T10:00:00Z", deleted_at: null }; // 2 h old
  const oldNote = { author_user_id: "author1", created_date: "2026-12-10T12:00:00Z", deleted_at: null };   // 48 h old

  it("the author may edit within 24 hours, not after", () => {
    expect(canEditNote("caregiver", freshNote, "author1", now)).toBe(true);
    expect(canEditNote("caregiver", oldNote, "author1", now)).toBe(false);
  });

  it("app_manager, executive_director and admin may edit anyone's note at any age", () => {
    for (const r of ["app_manager", "executive_director", "admin"]) {
      expect(canEditNote(r, oldNote, "someone_else", now)).toBe(true);
      expect(canEditNote(r, freshNote, "someone_else", now)).toBe(true);
    }
  });

  it("accounting_manager may NOT edit someone else's note (owner decision 2026-12-12)", () => {
    expect(canEditNote("accounting_manager", oldNote, "someone_else", now)).toBe(false);
    expect(canEditNote("accounting_manager", freshNote, "someone_else", now)).toBe(false);
    // her own note, inside the author window, is still hers to edit
    expect(canEditNote("accounting_manager", freshNote, "author1", now)).toBe(true);
    expect(canEditNote("accounting_manager", oldNote, "author1", now)).toBe(false);
  });

  it("no other role edits someone else's note; a deleted note is never editable", () => {
    for (const r of ["compliance_manager", "home_director", "home_admin", "office_manager", "placement_agent",
      "resident_services_coordinator", "it_department", "caregiver", "home_overseer", undefined]) {
      expect(canEditNote(r, oldNote, "someone_else", now)).toBe(false);
    }
    expect(canEditNote("app_manager", { ...oldNote, deleted_at: "2026-12-11T00:00:00Z" }, "x", now)).toBe(false);
    expect(canEditNote("app_manager", null, "x", now)).toBe(false);
  });
});

describe("note_edit override list matches the database", () => {
  const sqlWithComments = fs.readFileSync(
    path.resolve(__dirname, "../../../supabase/migrations/20261212052500_note_edit_remove_accounting_manager.sql"),
    "utf8",
  );
  const sql = sqlWithComments.replace(/^\s*--.*$/gm, "");
  const lists = [...sql.matchAll(/v_role in \(([^)]*)\)/g)].map((m) => m[1].match(/'([a-z_]+)'/g).map((x) => x.replace(/'/g, "")));

  it("note_edit carries exactly the same three roles as delete / restore, and not accounting_manager", () => {
    expect(lists).toHaveLength(1);
    expect([...lists[0]].sort()).toEqual([...NOTE_DELETE_RESTORE_OVERRIDE_ROLES].sort());
    expect(sql).not.toMatch(/accounting_manager/);
  });

  it("keeps the author's 24-hour window and the edit_history append, and ends with the schema reload", () => {
    expect(sql).toMatch(/n\.author_user_id = v_uid and now\(\) - n\.created_at <= interval '24 hours'/);
    expect(sql).toMatch(/edit_history = coalesce\(edit_history,'\[\]'::jsonb\) \|\|/);
    expect(sql).toMatch(/notify pgrst, 'reload schema';\s*$/);
  });

  it("touches nothing but note_edit (no policy, table, grant or other function)", () => {
    expect(sql.match(/create or replace function/gi)).toHaveLength(1);
    expect(sql).toMatch(/create or replace function public\.note_edit\(/);
    expect(sql).not.toMatch(/\b(create|alter|drop)\s+(policy|table|trigger)\b|\bgrant\b|\brevoke\b/i);
  });
});
