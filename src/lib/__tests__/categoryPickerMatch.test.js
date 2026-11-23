import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  CATEGORY_LABEL_SEPARATOR,
  MATCH_TIER,
  categoryLabel,
  codeSortKey,
  dedupeCategories,
  findJumpTarget,
  matchTier,
  moveHighlight,
  normalizeQuery,
  prepareCategories,
  sortByCode,
} from "@/lib/categoryPickerMatch";

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

// The live expense_category list, read from production on 2026-11-23:
// 45 rows, all active, all codes distinct and numeric, 100 … 3720.
const LIVE = [
  ["100", "Food & Groceries"], ["110", "Resident Supplies"], ["120", "Activities & Recreation"],
  ["150", "Worker Advances (Repayable)"], ["200", "Utilities"], ["210", "Maintenance & Repairs"],
  ["220", "Cleaning & Janitorial"], ["225", "Small Equipment & Furnishings"], ["226", "Capital Equipment"],
  ["230", "Laundry & Linen"], ["240", "Transportation"], ["245", "Travel & Lodging"],
  ["250", "Landscaping & Grounds"], ["260", "Bed Lease Facility Payouts"], ["320", "Contract Labor"],
  ["330", "Staff Training & Continuing Education"], ["400", "Office Supplies"], ["410", "Software & Subscriptions"],
  ["420", "Marketing & Advertising"], ["430", "Professional Services"], ["500", "Insurance"],
  ["510", "Rent / Lease"], ["520", "Licensing & Fees"], ["530", "Taxes & Government"],
  ["540", "Bad Debt Expense"], ["550", "Bank & Merchant Fees"], ["560", "Consulting Fees"],
  ["600", "MasterCare Recup Rev"], ["610", "MC Long-Term Rev"], ["620", "Private Pay Rev"],
  ["630", "Alta/CalAIM/ASC Rev"], ["640", "ILS/Kaiser/Sutter Rev"], ["650", "Bed Lease Rev"],
  ["660", "Placement Fee Income"], ["670", "Consulting Fee Income"], ["900", "Intercompany Transfers"],
  ["910", "Intercompany Loans"], ["920", "Owner Draw / Owner Contribution"], ["950", "Reimbursable - Employee"],
  ["960", "Reimbursable - Resident"], ["970", "Customer Refunds & Allowances"], ["999", "Uncategorized / Unknown"],
  ["3700", "Contractor Welfare - Meals"], ["3710", "Contractor Welfare - Gifts (non-cash)"],
  ["3720", "Contractor Welfare - Gift Cards/Cash (1099 reportable)"],
].map(([code, name]) => ({ id: `cat-${code}`, code, name, active: true }));

// Server order is a TEXT sort on `code` (the column is text), which is what
// filterAll("ExpenseCategory", {active:true}, "code") actually returns.
const asServerOrdered = () => [...LIVE].sort((a, b) => a.code.localeCompare(b.code));

const idFor = (code) => `cat-${code}`;

describe("categoryLabel", () => {
  it('renders "CODE - Name"', () => {
    expect(categoryLabel({ code: "200", name: "Utilities" })).toBe("200 - Utilities");
  });
  it("keeps the separator the screen already used (a plain hyphen)", () => {
    expect(CATEGORY_LABEL_SEPARATOR).toBe(" - ");
  });
  it("falls back to the name alone when a row has no code", () => {
    expect(categoryLabel({ code: null, name: "Utilities" })).toBe("Utilities");
    expect(categoryLabel({ code: "  ", name: "Utilities" })).toBe("Utilities");
  });
  it("is safe on nothing", () => {
    expect(categoryLabel(null)).toBe("");
  });
});

describe("ordering", () => {
  it("sorts numerically, so 3700 lands after 999 (text order would not)", () => {
    const codes = sortByCode(asServerOrdered()).map((c) => c.code);
    expect(codes[0]).toBe("100");
    expect(codes.slice(-4)).toEqual(["999", "3700", "3710", "3720"]);
    // Proof the input really was in the wrong (text) order to begin with.
    const textCodes = asServerOrdered().map((c) => c.code);
    expect(textCodes.indexOf("3700")).toBeLessThan(textCodes.indexOf("400"));
  });

  it("puts every one of the 45 live rows in ascending numeric order", () => {
    const nums = prepareCategories(asServerOrdered()).map((c) => Number(c.code));
    expect(nums).toHaveLength(45);
    expect(nums).toEqual([...nums].sort((a, b) => a - b));
  });

  it("keeps blank/missing codes first, as the old inline comparator did", () => {
    const out = sortByCode([{ id: "b", code: "100" }, { id: "a", code: null }]);
    expect(out.map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("is deterministic for a non-numeric code instead of comparing NaN", () => {
    const out = sortByCode([{ id: "x", code: "ABC" }, { id: "y", code: "100" }]);
    expect(out.map((c) => c.id)).toEqual(["y", "x"]);
  });

  it("is stable for equal codes", () => {
    const out = sortByCode([
      { id: "first", code: "200" }, { id: "second", code: "200" }, { id: "third", code: "200" },
    ]);
    expect(out.map((c) => c.id)).toEqual(["first", "second", "third"]);
  });
});

describe("dedupeCategories", () => {
  it("collapses a repeated code+name, keeping the first", () => {
    const out = dedupeCategories([
      { id: "a", code: "200", name: "Utilities" },
      { id: "b", code: "200", name: "utilities" },
      { id: "c", code: "210", name: "Maintenance & Repairs" },
    ]);
    expect(out.map((c) => c.id)).toEqual(["a", "c"]);
  });
  it("keeps all 45 live rows (no accidental collapsing)", () => {
    expect(dedupeCategories(LIVE)).toHaveLength(45);
  });
});

describe("normalizeQuery", () => {
  it("trims and lowercases", () => {
    expect(normalizeQuery("  OffICE  ")).toBe("office");
  });
  it("treats blank and nothing as not-searching", () => {
    expect(normalizeQuery("   ")).toBe("");
    expect(normalizeQuery(undefined)).toBe("");
    expect(normalizeQuery(null)).toBe("");
  });
});

describe("matchTier: prefix beats contains", () => {
  const utilities = { code: "200", name: "Utilities" };
  it("code prefix is the strongest", () => {
    expect(matchTier(utilities, "200")).toBe(MATCH_TIER.CODE_PREFIX);
    expect(matchTier(utilities, "2")).toBe(MATCH_TIER.CODE_PREFIX);
  });
  it("name prefix beats a mere contains", () => {
    expect(matchTier({ code: "400", name: "Office Supplies" }, "office")).toBe(MATCH_TIER.NAME_PREFIX);
    expect(MATCH_TIER.NAME_PREFIX).toBeLessThan(MATCH_TIER.CODE_CONTAINS);
    expect(MATCH_TIER.NAME_PREFIX).toBeLessThan(MATCH_TIER.NAME_CONTAINS);
  });
  it("falls back to contains on the code", () => {
    expect(matchTier({ code: "3700", name: "Contractor Welfare - Meals" }, "70")).toBe(MATCH_TIER.CODE_CONTAINS);
  });
  it("falls back to contains on the name", () => {
    expect(matchTier(utilities, "tili")).toBe(MATCH_TIER.NAME_CONTAINS);
  });
  it("is case-insensitive", () => {
    expect(matchTier(utilities, "utilities")).toBe(MATCH_TIER.NAME_PREFIX);
    expect(matchTier(utilities, "UTIL")).toBe(MATCH_TIER.NAME_PREFIX);
  });
  it("returns null for no match and for an empty query", () => {
    expect(matchTier(utilities, "zzz")).toBeNull();
    expect(matchTier(utilities, "")).toBeNull();
  });
});

describe("findJumpTarget: the behaviour the accountant asked for", () => {
  const rows = prepareCategories(asServerOrdered());

  it('typing "200" jumps to 200 - Utilities', () => {
    const hit = findJumpTarget(rows, "200");
    expect(hit?.id).toBe(idFor("200"));
    expect(categoryLabel(rows[hit.index])).toBe("200 - Utilities");
  });

  it('typing "office" jumps to 400 - Office Supplies', () => {
    const hit = findJumpTarget(rows, "office");
    expect(hit?.id).toBe(idFor("400"));
    expect(categoryLabel(rows[hit.index])).toBe("400 - Office Supplies");
  });

  it("is case- and whitespace-insensitive for the same two cases", () => {
    expect(findJumpTarget(rows, "  OFFICE ")?.id).toBe(idFor("400"));
    expect(findJumpTarget(rows, " 200 ")?.id).toBe(idFor("200"));
  });

  it("prefers a code that STARTS with the text over one that contains it", () => {
    // "370" starts 3700; it also appears inside nothing else, so pair it with a
    // case that has both: "20" starts 200/210/…/260 and is inside 120 and 920.
    const hit = findJumpTarget(rows, "20");
    expect(hit.tier).toBe(MATCH_TIER.CODE_PREFIX);
    expect(hit.id).toBe(idFor("200"));
  });

  it("prefers a name that STARTS with the text over one that contains it", () => {
    // "lease" starts "Lease"? no row does; use "rent": 510 "Rent / Lease"
    // starts with it, while "Current"-style contains matches must lose.
    const hit = findJumpTarget(rows, "rent");
    expect(hit.tier).toBe(MATCH_TIER.NAME_PREFIX);
    expect(hit.id).toBe(idFor("510"));
  });

  it("ties go to the lowest code, so the answer is deterministic", () => {
    // Several names start with "c": 220 Cleaning, 226 Capital, 320 Contract…
    expect(findJumpTarget(rows, "c")?.id).toBe(idFor("220"));
    // Several codes start with "2".
    expect(findJumpTarget(rows, "2")?.id).toBe(idFor("200"));
  });

  it("returns null for no match, so the caller leaves the list alone", () => {
    expect(findJumpTarget(rows, "zzzzz")).toBeNull();
    expect(findJumpTarget(rows, "4000")).toBeNull();
  });

  it("returns null for an empty query (opening the list changes nothing)", () => {
    expect(findJumpTarget(rows, "")).toBeNull();
    expect(findJumpTarget(rows, "   ")).toBeNull();
  });

  it("is safe on an empty list", () => {
    expect(findJumpTarget([], "200")).toBeNull();
    expect(findJumpTarget(null, "200")).toBeNull();
  });

  it("finds every live row by its own full code and by its own full name", () => {
    rows.forEach((c) => {
      expect(findJumpTarget(rows, c.code)?.id, `code ${c.code}`).toBe(c.id);
      const byName = findJumpTarget(rows, c.name);
      expect(byName, `name ${c.name}`).not.toBeNull();
      // A full name is unique in the live data, so it must land on that row.
      expect(byName.id, `name ${c.name}`).toBe(c.id);
    });
  });
});

describe("moveHighlight: arrow keys over the full list", () => {
  const rows = prepareCategories(asServerOrdered());

  it("moves down and up one row", () => {
    expect(moveHighlight(rows, idFor("200"), 1)).toBe(idFor("210"));
    expect(moveHighlight(rows, idFor("200"), -1)).toBe(idFor("150"));
  });

  it("never wraps past either end", () => {
    expect(moveHighlight(rows, rows[0].id, -1)).toBe(rows[0].id);
    expect(moveHighlight(rows, rows[rows.length - 1].id, 1)).toBe(rows[rows.length - 1].id);
  });

  it("with nothing highlighted, Down takes the first and Up the last", () => {
    expect(moveHighlight(rows, null, 1)).toBe(rows[0].id);
    expect(moveHighlight(rows, null, -1)).toBe(rows[rows.length - 1].id);
    expect(moveHighlight(rows, "not-a-real-id", 1)).toBe(rows[0].id);
  });

  it("is safe on an empty list", () => {
    expect(moveHighlight([], null, 1)).toBeNull();
    expect(moveHighlight(null, null, 1)).toBeNull();
  });

  it("can walk the whole list from the top and stop at the bottom", () => {
    let id = rows[0].id;
    for (let i = 0; i < rows.length + 5; i += 1) id = moveHighlight(rows, id, 1);
    expect(id).toBe(rows[rows.length - 1].id);
  });
});

// ─── Guards: this PR must stay a display/search change ──────────────────────
describe("the picker is display-only and is wired into Expense Coding", () => {
  const picker = read("src/components/common/CategoryPicker.jsx");
  const rules = read("src/lib/categoryPickerMatch.js");
  const page = read("src/pages/ExpenseCoding.jsx");

  it("never filters the rendered rows by the query", () => {
    // The list is mapped straight off `rows`. If a future edit introduces a
    // query-filtered list, this fails.
    expect(picker).toMatch(/rows\.map\(/);
    expect(picker).not.toMatch(/rows\s*\.\s*filter\s*\(/);
    expect(picker).not.toMatch(/filtered/i);
  });

  it("writes nothing: no entity calls, no supabase client, no money fields", () => {
    [picker, rules].forEach((src) => {
      expect(src).not.toMatch(/base44/);
      expect(src).not.toMatch(/\.(create|update|delete)\(/);
      expect(src).not.toMatch(/supabase/i);
      expect(src).not.toMatch(/amount|invoice|balance|payout/i);
    });
  });

  it("hands back the category id unchanged", () => {
    expect(picker).toMatch(/onChange\(id\)/);
  });

  it("replaced all three Expense Coding category dropdowns", () => {
    // Three CategoryPicker call sites: AllocationRow, census split, BulkCodeBar.
    expect(page.match(/<CategoryPicker/g) || []).toHaveLength(3);
    // And no category <Select> is left behind on this page.
    expect(page).not.toMatch(/expense_category_id\s*\|\|\s*""\}\s*onValueChange/);
    expect(page).not.toMatch(/dedupedCategories/);
  });

  it("still saves into expense_category_id from the allocation row", () => {
    expect(page).toMatch(/onChange=\{v => onChange\(\{ \.\.\.alloc, expense_category_id: v \}\)\}/);
  });

  it("stops Escape from bubbling out to the coding modal's Dialog", () => {
    expect(picker).toMatch(/stopPropagation/);
  });

  it("opens ready to type", () => {
    expect(picker).toMatch(/autoFocus/);
  });

  it('shows a "No match" hint rather than emptying the list', () => {
    expect(picker).toContain("No match");
  });

  it("hardcodes no person's name (the picker is about codes, not people)", () => {
    // Asserted without spelling any name out: these two files must not
    // reference a user, a staff row or an actor at all.
    [picker, rules].forEach((src) => {
      expect(src).not.toMatch(/user_profile|auth\.uid|assigned_to|staff_id|full_name/);
    });
  });
});
