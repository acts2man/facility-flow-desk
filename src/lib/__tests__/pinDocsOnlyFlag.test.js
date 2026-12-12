import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { canOpenLockedDocs } from "@/lib/pinPolicy";

// Owner decision 2026-12-11 (option 2): Team Leads (compliance_manager) reveal/edit SSNs with the one PIN and
// can set it, but cannot open PIN-locked documents. sensitive_doc_pin_status() returns can_access (documents OR
// SSN) and can_access_docs (documents ONLY); document screens and the edge function read the second.

const root = path.resolve(__dirname, "../../..");
const migDir = path.join(root, "supabase/migrations");
const file = fs.readdirSync(migDir).find((f) => f.endsWith("_pin_status_docs_flag_team_lead_pin.sql"));
const sql = fs.readFileSync(path.join(migDir, file), "utf8");
const code = sql.replace(/--.*$/gm, "");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

describe("migration text", () => {
  it("is stamped later than the Team Lead SSN gate migration and ends with a schema reload", () => {
    expect(file.slice(0, 14) > "20261210234200").toBe(true);
    expect(code.trim().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it("redefines exactly the two PIN functions and nothing else", () => {
    const defs = [...code.matchAll(/create or replace function\s+public\.(\w+)/gi)].map((m) => m[1]);
    expect(defs.sort()).toEqual(["sensitive_doc_pin_status", "set_sensitive_doc_pin"]);
    expect(code).not.toMatch(/_can_access_sensitive_docs\(\)\s*returns/i);
    expect(code).not.toMatch(/function\s+public\.(verify_sensitive_doc_pin|_can_access_sensitive_docs|_check_sensitive_doc_pin|staff_sensitive_docs_list)/i);
  });

  it("can_access is docs OR ssn, can_access_docs is documents only", () => {
    expect(code).toMatch(/'can_access',\s*\(_can_access_sensitive_docs\(\) or _can_access_ssn\(\)\)/);
    expect(code).toMatch(/'can_access_docs',\s*_can_access_sensitive_docs\(\)\s*,/);
  });

  it("set_sensitive_doc_pin gate accepts docs OR ssn and keeps the PIN rules", () => {
    expect(code).toMatch(/if not \(_can_access_sensitive_docs\(\) or _can_access_ssn\(\)\) then/);
    expect(code).toContain("'^\\d{6}$'");
    expect(code).toContain("_sensitive_doc_pin_is_weak");
    expect(code).toContain("_check_sensitive_doc_pin(");
    expect(code).toContain("'pin_set'");
  });

  it("revokes public/anon on both and never mentions compliance_manager as a docs role", () => {
    expect(code).toMatch(/revoke all on function public\.sensitive_doc_pin_status\(\) from public, anon;/);
    expect(code).toMatch(/revoke all on function public\.set_sensitive_doc_pin\(text, text\) from public, anon;/);
    expect(code).not.toMatch(/compliance_manager/);
    expect(code).not.toMatch(/\b(drop|truncate|delete from)\b/i);
  });
});

describe("canOpenLockedDocs", () => {
  it("Team Lead (can_access true, can_access_docs false) never opens documents", () => {
    expect(canOpenLockedDocs({ can_access: true, can_access_docs: false, has_pin: true })).toBe(false);
  });
  it("docs seats open documents", () => {
    expect(canOpenLockedDocs({ can_access: true, can_access_docs: true })).toBe(true);
  });
  it("falls back to can_access before the migration is applied", () => {
    expect(canOpenLockedDocs({ can_access: true })).toBe(true);
    expect(canOpenLockedDocs({ can_access: false })).toBe(false);
  });
  it("no status means no", () => {
    expect(canOpenLockedDocs(null)).toBe(false);
    expect(canOpenLockedDocs(undefined)).toBe(false);
    expect(canOpenLockedDocs({})).toBe(false);
  });
});

describe("who reads which flag", () => {
  it("document consumers use the docs-only flag", () => {
    // Superseded by the type-aware rule (20261211130500, see teamLeadDocTypes.test.js): the screens ask
    // per type, the edge function asks can_open_pin_locked_doc and only falls back to this flag.
    expect(read("src/components/security/SensitiveDocLink.jsx")).toMatch(/canOpenLockedDocType\(status, documentType\)/);
    expect(read("src/components/security/PinLockedDocActions.jsx")).toMatch(/canOpenLockedDocType\(status,/);
    expect(read("supabase/functions/sensitive-doc-access/index.ts")).toMatch(/status\?\.can_access_docs \?\? status\?\.can_access/);
  });
  it("SSN / credential screens still read can_access", () => {
    for (const p of ["src/components/security/SSNField.jsx"]) {
      if (fs.existsSync(path.join(root, p))) expect(read(p)).toMatch(/can_access/);
    }
  });
});
