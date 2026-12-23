import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { DROPBOX_IMPORT_ROLES, canUseDropboxImport, canAccess, isDropboxImportPath } from "@/lib/permissions";

const SQL = fs.readFileSync(path.resolve(process.cwd(), "supabase/migrations/20261224171500_dropbox_import_files.sql"), "utf8");

describe("Dropbox import access", () => {
  it("client role list equals the migration's array", () => {
    const m = SQL.match(/any \(array\[([^\]]+)\]/)[1].match(/'([a-z_]+)'/g).map((x) => x.replace(/'/g, ""));
    expect([...DROPBOX_IMPORT_ROLES].sort()).toEqual(m.sort());
  });
  it("only executive_director and app_manager open it, by primary role", () => {
    expect(canUseDropboxImport("executive_director")).toBe(true);
    expect(canUseDropboxImport("app_manager")).toBe(true);
    for (const r of ["office_manager", "accounting_manager", "home_director", "compliance_manager", "caregiver", null]) expect(canUseDropboxImport(r)).toBe(false);
    expect(canAccess("office_manager", "user", "/dropbox-import")).toBe(false);
    expect(isDropboxImportPath("/Dropbox-Import/")).toBe(true);
  });
  it("migration is secure by default, private, and deletable only through the gate", () => {
    expect(SQL).toMatch(/enable row level security/);
    expect(SQL).toMatch(/revoke all on public\.dropbox_import_file from public, anon/);
    expect(SQL).toMatch(/revoke truncate, references, trigger on public\.dropbox_import_file/);
    expect(SQL).toMatch(/'dropbox-import', 'dropbox-import', false/);
    expect(SQL).toMatch(/for delete to authenticated using \(public\.can_use_dropbox_import\(\)\)/);
  });
});
