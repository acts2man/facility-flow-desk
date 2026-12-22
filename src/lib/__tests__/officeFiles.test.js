import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { OFFICE_FILE_ROLES, canUseOfficeFiles, canAccess, isOfficeFilesPath } from "@/lib/permissions";

const SQL = fs.readFileSync(path.resolve(process.cwd(), "supabase/migrations/20261222144500_office_files.sql"), "utf8");

describe("Office Files access", () => {
  it("client role list equals the migration's array", () => {
    const m = SQL.match(/any \(array\[([^\]]+)\]/)[1].match(/'([a-z_]+)'/g).map((x) => x.replace(/'/g, ""));
    expect([...OFFICE_FILE_ROLES].sort()).toEqual(m.sort());
  });
  it("only the four roles (primary or backup) open it", () => {
    for (const r of OFFICE_FILE_ROLES) expect(canUseOfficeFiles(r)).toBe(true);
    expect(canUseOfficeFiles("caregiver")).toBe(false);
    expect(canUseOfficeFiles("placement_agent")).toBe(false);
    expect(canUseOfficeFiles("caregiver", ["office_manager"])).toBe(true);
    expect(canAccess("caregiver", "user", "/office-files")).toBe(false);
    expect(isOfficeFilesPath("/Office-Files/")).toBe(true);
  });
  it("migration is secure by default", () => {
    expect(SQL).toMatch(/enable row level security/);
    expect(SQL).toMatch(/revoke all on public\.office_file from public, anon/);
    expect(SQL).toMatch(/revoke truncate, references, trigger, delete/);
    expect(SQL).not.toMatch(/for delete/);
    expect(SQL).toMatch(/'office-files', 'office-files', false/);
  });
});
