import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PIN_LOCKED_DOC_TYPES, isPinLockedDocType } from "@/lib/pinLockedDocTypes";
import { PIN_LENGTH } from "@/lib/pinPolicy";
import { SENSITIVE_DOC_TYPES } from "@/lib/sensitiveDocTypes";

const root = join(__dirname, "..", "..", "..");
const read = (p) => readFileSync(join(root, p), "utf8");

// The locked-type list lives in three places that can't import each other
// (React, Deno edge function, SQL trigger). This keeps them identical.
describe("PIN-locked document types", () => {
  const ui = [...PIN_LOCKED_DOC_TYPES].sort();

  it("edge function list matches", () => {
    const src = read("supabase/functions/sensitive-doc-access/index.ts");
    const m = src.match(/PIN_LOCKED_TYPES = new Set\(\[([^\]]*)\]\)/);
    expect(m).toBeTruthy();
    expect(m[1].match(/"([^"]+)"/g).map((s) => s.slice(1, -1)).sort()).toEqual(ui);
  });

  it("SQL guard trigger list matches", () => {
    const src = read("supabase/migrations/20261007013041_pin_locked_sensitive_documents.sql");
    const m = src.match(/c_locked_types constant text\[\] := array\[([^\]]*)\]/);
    expect(m).toBeTruthy();
    expect(m[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1)).sort()).toEqual(ui);
  });

  it("ach_cc_form is locked; ordinary and SSN-PIN types are not", () => {
    expect(isPinLockedDocType("ach_cc_form")).toBe(true);
    expect(isPinLockedDocType("lic_602")).toBe(false);
    for (const t of SENSITIVE_DOC_TYPES) expect(isPinLockedDocType(t)).toBe(false);
  });

  it("PIN length is 6 in the UI and in SQL", () => {
    expect(PIN_LENGTH).toBe(6);
    const sql = read("supabase/migrations/20261007013041_pin_locked_sensitive_documents.sql");
    expect(sql).toContain("p_new_pin !~ '^\\d{6}$'");
  });
});
