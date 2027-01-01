import { describe, it, expect } from "vitest";
import fs from "node:fs";
import {
  describeRule, validateRuleValue, flattenFolderTree, folderPath, canNestUnder, RULE_FIELDS, MAX_FOLDER_DEPTH,
} from "../sharedFolders";

const rows = [
  { id: "c", name: "Invoices", parent_id: "a" },
  { id: "a", name: "MasterCare", parent_id: null },
  { id: "b", name: "Anthem", parent_id: null },
  { id: "d", name: "Lost", parent_id: "missing" },
];

describe("shared folder rules", () => {
  it("describes each rule in plain words", () => {
    expect(describeRule({ match_field: "from_domain", match_value: "mastercareplan.com" })).toBe("From anyone at @mastercareplan.com");
    expect(describeRule({ match_field: "from_email", match_value: "a@b.com" })).toBe("From a@b.com");
    expect(describeRule({ match_field: "subject_contains", match_value: "invoice" })).toBe('Subject contains "invoice"');
  });
  it("validates like the database", () => {
    expect(validateRuleValue("from_domain", "@MasterCarePlan.com")).toBe("");
    expect(validateRuleValue("from_domain", "nodot")).not.toBe("");
    expect(validateRuleValue("from_email", "x@y.org")).toBe("");
    expect(validateRuleValue("from_email", "x")).not.toBe("");
    expect(validateRuleValue("subject_contains", "a")).not.toBe("");
    expect(validateRuleValue("subject_contains", "ab")).toBe("");
    expect(validateRuleValue("other", "ab")).not.toBe("");
  });
  it("lists the same fields the database allows", () => {
    const sql = fs.readFileSync("supabase/migrations/20270104124500_shared_inbox_folders_and_rules.sql", "utf8");
    for (const f of RULE_FIELDS) expect(sql).toContain(`'${f.id}'`);
    expect(sql).toContain(`depth`);
  });
});

describe("folder tree", () => {
  it("orders children under parents and never drops a row", () => {
    const out = flattenFolderTree(rows);
    expect(out.map((r) => `${r.depth}:${r.name}`)).toEqual(["0:Anthem", "0:Lost", "0:MasterCare", "1:Invoices"]);
  });
  it("builds a path and limits nesting", () => {
    expect(folderPath(rows, "c")).toBe("MasterCare / Invoices");
    expect(canNestUnder({ depth: MAX_FOLDER_DEPTH - 2 })).toBe(true);
    expect(canNestUnder({ depth: MAX_FOLDER_DEPTH - 1 })).toBe(false);
  });
});
