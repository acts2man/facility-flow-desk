import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  STAFF_SENSITIVE_DOC_TYPES,
  STAFF_LOCKED_TABS,
  staffLockedDocType,
} from "@/lib/staffSensitiveDocTypes";
import { isPinLockedDocType } from "@/lib/pinLockedDocTypes";
import { TEAM_LEAD_DOC_TYPES } from "@/lib/pinPolicy";

const root = join(__dirname, "..", "..", "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const MIGRATION = "supabase/migrations/20261111143000_staff_sensitive_documents.sql";
const ID_MIGRATION = "supabase/migrations/20261216084500_staff_id_documents_locked.sql";
const quoted = (s, q) => (s.match(new RegExp(`${q}([^${q}]+)${q}`, "g")) || []).map((x) => x.slice(1, -1));

// The staff doc types live in three places that can't import each other
// (React, Deno edge function, SQL CHECK). This keeps them identical.
describe("staff PIN-locked document types", () => {
  const ui = [...STAFF_SENSITIVE_DOC_TYPES].sort();

  it("edge function list matches", () => {
    const m = read("supabase/functions/sensitive-doc-access/index.ts")
      .match(/STAFF_DOC_TYPES = new Set\(\[([^\]]*)\]\)/);
    expect(m).toBeTruthy();
    expect(quoted(m[1], '"').sort()).toEqual(ui);
  });

  it("SQL doc_type CHECK matches (newest migration that sets it)", () => {
    const m = read(ID_MIGRATION).match(/add constraint staff_sensitive_document_doc_type_check\s+check \(doc_type = any \(array\[([^\]]*)\]\)\)/);
    expect(m).toBeTruthy();
    expect(quoted(m[1], "'").sort()).toEqual(ui);
  });

  it("the newest SQL rule lists exactly TEAM_LEAD_DOC_TYPES (bank / card forms included since 2026-12-17)", () => {
    const sql = read("supabase/migrations/20261217030000_team_lead_home_director_ach_forms.sql");
    const m = sql.match(/_can_access_ssn\(\)\s*and p_doc_type = any \(array\[([^\]]+)\]\)/);
    expect(m).toBeTruthy();
    expect(quoted(m[1], "'").sort()).toEqual([...TEAM_LEAD_DOC_TYPES].sort());
  });

  it("the list function offers every staff tab type", () => {
    const sql = read(ID_MIGRATION);
    const m = sql.match(/unnest\(array\[([^\]]*)\]\) t/);
    expect(m).toBeTruthy();
    expect(quoted(m[1], "'").sort()).toEqual(ui);
  });

  it("passport, photo ID and SS card are locked tabs Team Leads and Home Directors may open (owner 2026-12-16)", () => {
    expect(STAFF_LOCKED_TABS["Passport"]).toBe("passport");
    expect(STAFF_LOCKED_TABS["Photo ID"]).toBe("photo_id");
    expect(STAFF_LOCKED_TABS["Social Security Card"]).toBe("social_security_card");
    expect(TEAM_LEAD_DOC_TYPES).toContain("social_security_card");
    expect(TEAM_LEAD_DOC_TYPES).toContain("passport");
    expect(TEAM_LEAD_DOC_TYPES).toContain("photo_id");
    expect(TEAM_LEAD_DOC_TYPES).toContain("ach"); // opened to Team Leads / Home Directors 2026-12-17
  });

  it("every locked tab maps to a known type and exists on the Documents card", () => {
    const tabs = read("src/components/workforce/StaffDocumentsTab.jsx");
    for (const [label, type] of Object.entries(STAFF_LOCKED_TABS)) {
      expect(ui).toContain(type);
      expect(tabs).toContain(`"${label}",`);
      expect(staffLockedDocType(label)).toBe(type);
    }
    expect(staffLockedDocType("Time Cards")).toBeNull();
  });

  it("staff types are not mixed into the resident locked types", () => {
    for (const t of ui) expect(isPinLockedDocType(t)).toBe(false);
  });
});

describe("staff PIN-locked storage is private", () => {
  const sql = read(MIGRATION);

  it("bucket is private and has no storage policy", () => {
    expect(sql).toMatch(/'staff-sensitive-documents', 'staff-sensitive-documents', false/);
    expect(sql).not.toMatch(/on storage\.objects/i);
  });

  it("browsers get no grants on the file table; the log is read-only", () => {
    expect(sql).toContain("revoke all on public.staff_sensitive_document       from anon, authenticated;");
    expect(sql).toContain("grant select on public.staff_sensitive_doc_access_log to authenticated;");
    // Statements only: strip "-- ..." comment text first.
    const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(code).not.toMatch(/grant (insert|update|delete|all)[^;]*staff_sensitive/i);
  });

  it("the list never returns a file name or storage path", () => {
    const fn = sql.slice(sql.indexOf("create or replace function public.staff_sensitive_docs_list"));
    expect(fn).not.toContain("'original_file_name'");
    expect(fn).not.toContain("'storage_path'");
  });
});

describe("staff upload PIN rule (edge function)", () => {
  const src = read("supabase/functions/sensitive-doc-access/index.ts");

  it("only the first file on a tab skips the PIN", () => {
    expect(src).toContain("const firstSave = (existing?.length ?? 0) === 0;");
    expect(src).toContain("if (!firstSave) {");
    expect(src).toContain('return fail("PIN_REQUIRED")');
  });

  it("view and delete always check the PIN", () => {
    const fn = src.slice(src.indexOf("const staffViewOrDelete"), src.indexOf("const contentType"));
    expect(fn).toContain("checkPin(body.pin, action, null, doc.id)");
  });
});

describe("staff locked list shows the uploader's name", () => {
  const sql = read("supabase/migrations/20261111161500_staff_sensitive_docs_list_uploader_name.sql");
  const ui = read("src/components/workforce/StaffLockedDocs.jsx");

  it("returns a name from the profile, still no file name or path", () => {
    expect(sql).toContain("'uploaded_by_name'");
    expect(sql).toContain("left join user_profile p on p.id = d.uploaded_by");
    expect(sql).not.toContain("'original_file_name'");
    expect(sql).not.toContain("'storage_path'");
    expect(sql).toContain("if not _can_access_sensitive_docs() then");
  });

  it("the page shows the name and falls back to the email", () => {
    expect(ui).toContain("d.uploaded_by_name || displayLoginEmail(d.uploaded_by_email)");
  });
});
