import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  CLASSIFICATIONS, TIN_TYPES, PORTAL_ERROR_TEXT, missingItems, reachLabel, nameKey,
  taxInfoTokenFromPath, validateTin,
} from "@/lib/taxInfoRequests";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const SQL = read("supabase/migrations/20261231124500_tax_info_request_links.sql");
const TS = read("supabase/functions/_shared/taxInfoW9.ts");
const FN = read("supabase/functions/tax-info-portal/index.ts");
const PAGE = read("src/pages/TaxInfoPage.jsx");

describe("tax info links: lists agree", () => {
  it("classifications match the SQL CHECK and the edge function", () => {
    const sql = /tax_classification\s+text not null check \(tax_classification in\s*\(([^)]*)\)/.exec(SQL)[1]
      .match(/'([a-z_]+)'/g).map((s) => s.slice(1, -1));
    const ts = /CLASSIFICATIONS = \[([^\]]*)\]/.exec(TS)[1].match(/"([a-z_]+)"/g).map((s) => s.slice(1, -1));
    expect(CLASSIFICATIONS.map((c) => c.value)).toEqual(sql);
    expect(ts).toEqual(sql);
  });
  it("TIN types match the SQL CHECK", () => {
    const sql = /tax_id_type\s+text not null check \(tax_id_type in \(([^)]*)\)\)/.exec(SQL)[1]
      .match(/'([a-z]+)'/g).map((s) => s.slice(1, -1));
    expect(TIN_TYPES.map((t) => t.value)).toEqual(sql);
  });
  it("every error the database or function returns has plain words on the page", () => {
    const codes = new Set([
      ...[...SQL.matchAll(/'error', '([a-z_]+)'/g)].map((m) => m[1]),
      ...[...FN.matchAll(/error: "([a-z_]+)"/g)].map((m) => m[1]),
      "link_closed", "name_mismatch",
    ]);
    // office-only codes are handled on the 1099 Filing page, not the public page
    for (const office of ["vendor_not_found", "not_waiting", "note_required", "changed_since", "method_not_allowed", "bad_request", "unknown_action", "unreadable_response"]) codes.delete(office);
    for (const c of codes) expect(PORTAL_ERROR_TEXT[c], c).toBeTruthy();
  });
});

describe("tax info links: safety properties in the code", () => {
  it("tables are closed and portal functions are service_role only", () => {
    expect(SQL).toMatch(/alter table public\.tax_info_request\s+enable row level security/);
    expect(SQL).toMatch(/alter table public\.tax_info_submission enable row level security/);
    expect(SQL).toMatch(/revoke all on public\.tax_info_request\s+from public, anon, authenticated/);
    for (const f of ["tax_info_portal_open\\(text\\)", "tax_info_portal_check_name\\(text, text\\)", "tax_info_portal_submit\\(jsonb\\)"]) {
      expect(SQL).toMatch(new RegExp(`revoke all on function public\\.${f} from public, anon, authenticated`));
      expect(SQL).toMatch(new RegExp(`grant execute on function public\\.${f} to service_role;`));
    }
    expect(SQL).toMatch(/'tax-info-w9', 'tax-info-w9', false/);
    expect(SQL).not.toMatch(/create policy/i);
  });
  it("the function never echoes the outcome or stored data to the public page", () => {
    expect(FN).toMatch(/return json\(\{ ok: true \}\);\s*\}\);\s*$/);
    expect(FN).not.toMatch(/tax_id_last4|legal_name:\s*v\./);
  });
  it("the page shows nothing stored and sends nothing by itself", () => {
    expect(PAGE).not.toMatch(/from ["']@\/(api|lib)\/(supabaseClient|base44Client|supabaseEntities)/);
    expect(SQL).not.toMatch(/net\.http_post|cron\.schedule|communication_message/);
  });
});

describe("tax info links: rules", () => {
  it("token path", () => {
    const t = "a".repeat(48);
    expect(taxInfoTokenFromPath(`/tax-info/${t}`)).toBe(t);
    expect(taxInfoTokenFromPath(`/tax-info/${t}/`)).toBe(t);
    expect(taxInfoTokenFromPath(`/tax-info/${"a".repeat(40)}`)).toBeNull();
    expect(taxInfoTokenFromPath(`/tax-info/${t.toUpperCase()}`)).toBeNull();
  });
  it("TIN checks mirror the database", () => {
    expect(validateTin("ssn", "223-45-6789")).toBeNull();
    expect(validateTin("ein", "12-3456780")).toBeNull();
    expect(validateTin("itin", "912-70-1234")).toBeNull();
    expect(validateTin("ssn", "111111111")).toBe("tin_invalid");
    expect(validateTin("ssn", "123456789")).toBe("tin_invalid");
    expect(validateTin("ssn", "12345")).toBe("tin_invalid");
    expect(validateTin("ssn", "666123456")).toBe("ssn_invalid");
    expect(validateTin("ssn", "912345678")).toBe("ssn_invalid");
    expect(validateTin("ssn", "223004567")).toBe("ssn_invalid");
    expect(validateTin("ssn", "223450000")).toBe("ssn_invalid");
    expect(validateTin("itin", "223456789")).toBe("itin_invalid");
    expect(validateTin("", "223456789")).toBe("tin_type_required");
  });
  it("name key folds accents and punctuation like the SQL", () => {
    expect(nameKey("García-López")).toBe("garcialopez");
    expect(nameKey(" O'Neil ")).toBe("oneil");
  });
  it("missing items and reach", () => {
    expect(missingItems({ has_tin: true, has_legal_name: true, has_address: false, has_w9: false })).toEqual(["mailing address", "W-9"]);
    expect(reachLabel({})).toMatch(/paper W-9/);
    expect(reachLabel({ has_login: true, has_email: true })).toBe("Has a CRM login");
  });
});
