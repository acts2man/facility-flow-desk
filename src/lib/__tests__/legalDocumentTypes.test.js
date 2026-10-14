import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { DOCUMENT_TYPES, documentTypeLabel } from "../legalCases.js";

const root = path.resolve(__dirname, "../../..");
const MIGRATIONS_DIR = path.join(root, "supabase/migrations");
const stripSqlComments = (sql) => sql.replace(/--.*$/gm, "");

/** Values in the LATEST migration that (re)defines legal_document's document_type CHECK. */
function latestCheckValues() {
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  let last = null;
  for (const f of files) {
    const sql = stripSqlComments(fs.readFileSync(path.join(MIGRATIONS_DIR, f), "utf8"));
    const named = sql.match(/add constraint legal_document_document_type_check\s+check\s*\(\s*document_type in\s*\(([^)]*)\)/i);
    const inline = sql.match(/create table public\.legal_document\b[\s\S]*?document_type\s+text not null check \(document_type in\s*\(([^)]*)\)/i);
    const m = named || inline;
    if (m) last = { file: f, values: [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]) };
  }
  return last;
}

const ORIGINAL_SEVEN = ["complaint_summons", "discovery", "attorney_invoice", "settlement_agreement",
  "correspondence", "court_order", "other"];

describe("Lawsuit document types", () => {
  it("code list and the latest migration CHECK hold the same 17 values", () => {
    const latest = latestCheckValues();
    expect(latest.file).toBe("20261014210223_legal_document_more_types.sql");
    const code = DOCUMENT_TYPES.map((t) => t.value);
    expect(code).toHaveLength(17);
    expect(new Set(code).size).toBe(17);
    expect(latest.values).toHaveLength(17);
    expect([...latest.values].sort()).toEqual([...code].sort());
  });

  it("keeps every original value", () => {
    const code = DOCUMENT_TYPES.map((t) => t.value);
    for (const v of ORIGINAL_SEVEN) expect(code).toContain(v);
    expect(documentTypeLabel("complaint_summons")).toBe("Complaint / summons");
  });

  it("dropdown order and labels are as agreed", () => {
    expect(DOCUMENT_TYPES.map((t) => t.label)).toEqual([
      "Complaint / summons", "Cross-complaint / summons", "Answer", "Proof of service",
      "Default / judgment papers", "Motion / brief / declaration", "Case management",
      "Tentative ruling", "Minute order", "Court order", "Substitution of attorney", "Notice",
      "Discovery", "Attorney invoice", "Settlement agreement", "Correspondence", "Other",
    ]);
  });
});
