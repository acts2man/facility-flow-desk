import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { TEAM_LEAD_DOC_TYPES, canOpenLockedDocType } from "@/lib/pinPolicy";
import { PIN_LOCKED_DOC_TYPES } from "@/lib/pinLockedDocTypes";
import { SENSITIVE_DOC_TYPES } from "@/lib/sensitiveDocTypes";
import { STAFF_SENSITIVE_DOC_TYPES } from "@/lib/staffSensitiveDocTypes";

// Owner decision 2026-12-11: Team Leads (compliance_manager) open the documents that carry an SSN
// (Social Security Card, Cheema packet, staff W-9) and never the ones with bank / card numbers
// (resident ACH / Credit Card Form, staff ACH Info). The rule lives in
// public.can_open_pin_locked_doc(); the JS list must match it.

const root = path.resolve(__dirname, "../../..");
const migDir = path.join(root, "supabase/migrations");
const file = fs.readdirSync(migDir).find((f) => f.endsWith("_team_lead_ssn_documents.sql"));
const sql = fs.readFileSync(path.join(migDir, file), "utf8");
const code = sql.replace(/--.*$/gm, "");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const TEAM_LEAD = { can_access: true, can_access_docs: false, has_pin: true };
const DOCS_SEAT = { can_access: true, can_access_docs: true, has_pin: true };
const NO_ACCESS = { can_access: false, can_access_docs: false };

describe("migration text", () => {
  it("is later than the PIN-flag migration and ends with a schema reload", () => {
    expect(file.slice(0, 14) > "20261211060758").toBe(true);
    expect(code.trim().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it("defines the one rule and replaces exactly two functions", () => {
    const defs = [...code.matchAll(/create or replace function\s+public\.(\w+)/gi)].map((m) => m[1]).sort();
    expect(defs).toEqual(["can_open_pin_locked_doc", "staff_sensitive_docs_list", "verify_sensitive_doc_pin"]);
  });

  it("never changes the document allow-list and never names compliance_manager", () => {
    expect(code).not.toMatch(/function\s+public\._can_access_sensitive_docs/i);
    expect(code).not.toMatch(/compliance_manager/);
    expect(code).not.toMatch(/\b(drop|truncate|delete from)\b/i);
  });

  it("the rule is: allow-list, or SSN seat for the SSN-carrying types only", () => {
    expect(code).toMatch(/public\._can_access_sensitive_docs\(\)\s*or \(public\._can_access_ssn\(\)\s*and p_doc_type = any \(array\['social_security_card', 'cheema_packet', 'w9'\]\)\)/);
    expect(code).toMatch(/false\);/); // a NULL / unknown type fails closed
    const rule = code.slice(code.indexOf("create or replace function public.can_open_pin_locked_doc"), code.indexOf("create or replace function public.verify_sensitive_doc_pin"));
    expect(rule).not.toMatch(/'ach/);
  });

  it("the JS list is the SQL list (newest migration that redefines the rule)", () => {
    const newest = fs.readFileSync(path.join(process.cwd(), "supabase/migrations/20261217050000_team_lead_home_director_ach_forms.sql"), "utf8");
    const m = newest.match(/p_doc_type = any \(array\[([^\]]+)\]\)/);
    const sqlTypes = [...m[1].matchAll(/'([a-z0-9_]+)'/g)].map((x) => x[1]);
    expect(sqlTypes.sort()).toEqual([...TEAM_LEAD_DOC_TYPES].sort());
  });

  it("verify reads the type from the document row, never from a caller value", () => {
    const fn = code.slice(code.indexOf("create or replace function public.verify_sensitive_doc_pin"));
    expect(fn).toContain("from staff_sensitive_document d where d.id = p_document_id");
    expect(fn).toContain("from resident_document r where r.id = p_document_id");
    expect(fn).toContain("if not can_open_pin_locked_doc(v_type) then");
    expect(fn).not.toMatch(/p_doc_type/);
    expect(fn).toContain("_check_sensitive_doc_pin(p_pin, p_purpose, p_resident_id, p_document_id)");
  });

  it("the staff list filters rows by type and reports the tabs the caller may use", () => {
    const fn = code.slice(code.indexOf("create or replace function public.staff_sensitive_docs_list"));
    expect(fn).toContain("if not (_can_access_sensitive_docs() or can_open_pin_locked_doc('w9')) then");
    expect(fn).toContain("and can_open_pin_locked_doc(d.doc_type)");
    expect(fn).toContain("'doc_types'");
    expect(fn).not.toContain("'storage_path'");
    expect(fn).not.toContain("'original_file_name'");
  });

  it("closes PUBLIC and anon on the new and both replaced functions", () => {
    expect(code).toMatch(/revoke all on function public\.can_open_pin_locked_doc\(text\) from public;/);
    expect(code).toMatch(/revoke all on function public\.can_open_pin_locked_doc\(text\) from anon;/);
    expect(code).toMatch(/revoke all on function public\.verify_sensitive_doc_pin\(text, text, uuid, uuid\) from anon;/);
    expect(code).toMatch(/revoke all on function public\.staff_sensitive_docs_list\(uuid\) from anon;/);
  });
});

describe("canOpenLockedDocType", () => {
  it("Team Lead: SS Card, Cheema, W-9, ID and (since 2026-12-17) ACH forms yes", () => {
    for (const t of ["social_security_card", "cheema_packet", "w9", "passport", "photo_id"]) expect(canOpenLockedDocType(TEAM_LEAD, t)).toBe(true);
    for (const t of ["ach", "ach_cc_form"]) expect(canOpenLockedDocType(TEAM_LEAD, t)).toBe(true);
    for (const t of [undefined, "other"]) expect(canOpenLockedDocType(TEAM_LEAD, t)).toBe(false);
  });
  it("document seats open every type", () => {
    for (const t of ["social_security_card", "cheema_packet", "w9", "ach", "ach_cc_form"]) {
      expect(canOpenLockedDocType(DOCS_SEAT, t)).toBe(true);
    }
  });
  it("everyone else opens none", () => {
    for (const t of ["social_security_card", "cheema_packet", "w9", "ach", "ach_cc_form"]) {
      expect(canOpenLockedDocType(NO_ACCESS, t)).toBe(false);
      expect(canOpenLockedDocType(null, t)).toBe(false);
    }
  });
  it("every type that a Team Lead may open exists (bank / card forms included since 2026-12-17)", () => {
    const known = new Set([...PIN_LOCKED_DOC_TYPES, ...SENSITIVE_DOC_TYPES, ...STAFF_SENSITIVE_DOC_TYPES]);
    for (const t of TEAM_LEAD_DOC_TYPES) expect(known.has(t)).toBe(true);
    for (const t of ["ach", "ach_cc_form"]) expect(TEAM_LEAD_DOC_TYPES).toContain(t);
  });
});

describe("the edge function and the staff tab", () => {
  const edge = read("supabase/functions/sensitive-doc-access/index.ts");
  it("staff upload asks can_open_pin_locked_doc for the tab's type, with a safe fallback", () => {
    expect(edge).toContain('userDb.rpc("can_open_pin_locked_doc", { p_doc_type: docType })');
    expect(edge).toContain("canOpenType(doc_type)");
    expect(edge).toMatch(/status\?\.can_access_docs \?\? status\?\.can_access/);
    expect(edge).not.toContain("canUnlock");
  });
  it("a PIN-checked upload hands the database a file of that type", () => {
    expect(edge).toContain('checkPin(sent, "upload", null, existing![0].id)');
  });
  it("the resident ACH / Credit Card route is unchanged: PIN check on the document, no Team Lead branch", () => {
    expect(edge).toContain("checkPin(body.pin, action, doc.resident_id, doc.id)");
    expect(edge).toContain('checkPin(form.get("pin"), "upload", resident_id, null)');
    expect(edge).not.toMatch(/compliance_manager/);
  });
  it("the staff tab says No access on a tab the caller may not use", () => {
    const tab = read("src/components/workforce/StaffDocumentsTab.jsx");
    expect(tab).toContain("lockedRes.doc_types");
    expect(tab).toMatch(/!lockedTypesAllowed\.includes\(lockedType\) \? "no_access"/);
    expect(read("src/components/workforce/StaffLockedDocs.jsx")).toContain("docType={d.doc_type}");
  });
});

describe("20261217050000: ACH forms open to the SSN seats", () => {
  const m = fs.readFileSync(path.join(process.cwd(), "supabase/migrations/20261217050000_team_lead_home_director_ach_forms.sql"), "utf8");
  it("a resident upload is asked as ach_cc_form, and the document gate is never widened", () => {
    expect(m).toContain("elsif p_purpose = 'upload' and p_resident_id is not null then");
    expect(m).toContain("v_type := 'ach_cc_form'");
    expect(m).not.toMatch(/create or replace function public\._can_access_sensitive_docs/);
  });
});
