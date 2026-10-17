import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  nextReviewDate, isDueForReview, isReviewOverdue, settlementSummary, totalPaid, filterCases,
  makeLegalAuthorLabel, SYSTEM_AUTHOR_LABEL, STAGES, stageLabel, MOVABLE_STAGES,
  STRATEGY_MAX_CHARS, canSaveStrategy, matchesCaseSearch, withCaseNumbers,
} from "@/lib/legalCases";
import { CASE_FIELDS } from "@/lib/legalCasesData";
import { isLegalTask, withLegalTaskVisibility, inSharedLegalQueue, legalCaseHref } from "@/lib/legalTasks";

describe("nextReviewDate (mirrors public.legal_next_review_date)", () => {
  // 2026-10-12 is a Monday.
  it("weekly Monday from a Monday → the following Monday", () => {
    expect(nextReviewDate("2026-10-12", 7, 1)).toBe("2026-10-19");
  });
  it("weekly Monday from a Wednesday → the coming Monday", () => {
    expect(nextReviewDate("2026-10-08", 7, 1)).toBe("2026-10-12");
  });
  it("weekly Monday from a Sunday → tomorrow", () => {
    expect(nextReviewDate("2026-10-11", 7, 1)).toBe("2026-10-12");
  });
  it("every 14 days on Monday → the Monday about two weeks out", () => {
    expect(nextReviewDate("2026-10-12", 14, 1)).toBe("2026-10-26");
    expect(nextReviewDate("2026-10-08", 14, 1)).toBe("2026-10-19");
  });
  it("no weekday → plain day count", () => {
    expect(nextReviewDate("2026-10-08", 10, null)).toBe("2026-10-18");
  });
  it("crosses month and year boundaries", () => {
    expect(nextReviewDate("2026-12-30", 7, 1)).toBe("2027-01-04");
  });
});

describe("due / overdue", () => {
  it("due is today or earlier; overdue is strictly earlier", () => {
    expect(isDueForReview("2026-10-08", "2026-10-08")).toBe(true);
    expect(isReviewOverdue("2026-10-08", "2026-10-08")).toBe(false);
    expect(isReviewOverdue("2026-10-07", "2026-10-08")).toBe(true);
    expect(isDueForReview("2026-10-09", "2026-10-08")).toBe(false);
    expect(isDueForReview(null, "2026-10-08")).toBe(false);
  });
});

describe("settlementSummary — the brief's example", () => {
  const legalCase = { settlement_total: 90000, settlement_lump_sum: 36000, settlement_installment_amount: 3000, settlement_installment_count: 18 };
  const payments = [
    { payment_type: "settlement_lump_sum", amount: 36000 },
    ...Array.from({ length: 17 }, () => ({ payment_type: "settlement_installment", amount: 3000 })),
    { payment_type: "attorney_fee", amount: 1250 },
  ];
  it("90,000 total; 87,000 paid; 3,000 remaining; 1 installment left", () => {
    expect(settlementSummary(legalCase, payments)).toEqual({
      total: 90000, paidSoFar: 87000, remaining: 3000, installmentsPaid: 17, installmentsLeft: 1,
    });
  });
  it("total falls back to lump + amount x count when no total is entered", () => {
    expect(settlementSummary({ ...legalCase, settlement_total: null }, payments).total).toBe(90000);
  });
  it("total paid counts every payment type", () => {
    expect(totalPaid(payments)).toBe(88250);
  });
  it("no settlement fields → null (the Money tab hides the block)", () => {
    expect(settlementSummary({}, payments)).toBeNull();
  });
});

describe("filterCases", () => {
  const rows = [
    { id: 1, nickname: "a", stage: "discovery", llc_id: "LLC-0001", next_review_date: "2026-10-05" },
    { id: 2, nickname: "b", stage: "tracking", llc_id: "LLC-0002", next_review_date: "2026-10-12" },
    { id: 3, nickname: "c", stage: "resolved", llc_id: "LLC-0001", next_review_date: null },
  ];
  const today = "2026-10-08";
  it("hides resolved cases unless the Resolution stage is chosen", () => {
    expect(filterCases(rows, { today }).map((r) => r.id)).toEqual([1, 2]);
    expect(filterCases(rows, { stage: "resolved", today }).map((r) => r.id)).toEqual([3]);
  });
  it("filters by LLC and by due-for-review", () => {
    expect(filterCases(rows, { llcId: "LLC-0002", today }).map((r) => r.id)).toEqual([2]);
    expect(filterCases(rows, { dueOnly: true, today }).map((r) => r.id)).toEqual([1]);
  });
});

describe("case number search", () => {
  const today = "2026-10-08";
  const row = { id: 1, nickname: "Elm St slip", legal_name: "Doe v. Oak Care LLC", case_number: "24CV017266", stage: "discovery" };
  it("matches the case number case-insensitively and ignoring spaces", () => {
    expect(matchesCaseSearch(row, "24CV017266")).toBe(true);
    expect(matchesCaseSearch(row, "24cv017266")).toBe(true);
    expect(matchesCaseSearch(row, " 24 cv 017266 ")).toBe(true);
    expect(matchesCaseSearch(row, "017266")).toBe(true);
    expect(matchesCaseSearch(row, "25CV")).toBe(false);
  });
  it("matches caption and nickname; blank matches all; missing case number is safe", () => {
    expect(matchesCaseSearch(row, "oak care")).toBe(true);
    expect(matchesCaseSearch(row, "elm st")).toBe(true);
    expect(matchesCaseSearch(row, "")).toBe(true);
    expect(matchesCaseSearch({ ...row, case_number: null }, "24CV")).toBe(false);
  });
  it("filterCases applies search and still hides resolved cases by default", () => {
    const rows = [row, { ...row, id: 2, case_number: "24CV999999", stage: "resolved" }];
    expect(filterCases(rows, { search: "24cv", today }).map((r) => r.id)).toEqual([1]);
    expect(filterCases(rows, { search: "24cv999999", stage: "resolved", today }).map((r) => r.id)).toEqual([2]);
  });
  it("withCaseNumbers joins case_number onto summary rows by id", () => {
    const out = withCaseNumbers([{ id: "a" }, { id: "b" }], [{ id: "a", case_number: "24CV017266" }]);
    expect(out).toEqual([{ id: "a", case_number: "24CV017266" }, { id: "b", case_number: null }]);
  });
});

describe("makeLegalAuthorLabel", () => {
  const users = {
    u1: { id: "u1", email: "Builder@Example.com", first_name: "Bea", last_name: "Builder" },
    u2: { id: "u2", email: "exec@example.com", first_name: "Ed", last_name: "Exec" },
    u3: { id: "u3", email: "it@example.com", display_name: "IT Desk" },
  };
  const roles = [
    { user_email: "builder@example.com", assigned_role: "app_manager" },
    { user_email: "it@example.com", assigned_role: "it_department" },
  ];
  const label = makeLegalAuthorLabel(users, roles);
  it("a system-role author (any email case) renders as CRM Admin", () => {
    expect(label("u1")).toBe(SYSTEM_AUTHOR_LABEL);
    expect(SYSTEM_AUTHOR_LABEL).toBe("CRM Admin");
    expect(label("u3")).toBe("CRM Admin");
  });
  it("everyone else keeps their normal name", () => {
    expect(label("u2")).toBe("Ed Exec");
  });
  it("an id it cannot resolve never guesses a name", () => {
    expect(label("missing")).toBe("Unknown");
    expect(label(null)).toBe("—");
  });
});

describe("stages", () => {
  it("five steps in order; Resolution is not a Move-stage target", () => {
    expect(STAGES.map((s) => s.value)).toEqual(["tracking", "served", "discovery", "mediation", "resolved"]);
    expect(MOVABLE_STAGES.map((s) => s.value)).not.toContain("resolved");
    expect(stageLabel("served")).toBe("Formally served");
  });
});

describe("lawsuit review task in the Tasks module", () => {
  const legal = { id: "t1", task_type: "legal_case", status: "pending", source_entity_id: "c1", assigned_to: null };
  const other = { id: "t2", task_type: "task", status: "pending", assigned_to: "x" };
  it("is hidden from a viewer who may not see lawsuits", () => {
    expect(withLegalTaskVisibility([legal, other], false)).toEqual([other]);
    expect(withLegalTaskVisibility([legal, other], true)).toEqual([legal, other]);
  });
  it("is in the shared queue of every lawsuit seat while open, and of no one else", () => {
    expect(inSharedLegalQueue(legal, true)).toBe(true);
    expect(inSharedLegalQueue(legal, false)).toBe(false);
    expect(inSharedLegalQueue({ ...legal, status: "approved" }, true)).toBe(false);
    expect(inSharedLegalQueue(other, true)).toBe(false);
  });
  it("links to its case", () => {
    expect(isLegalTask(legal)).toBe(true);
    expect(legalCaseHref(legal, { log: true })).toBe("/lawsuits/c1?log=1");
  });
});

// ── Our strategy ─────────────────────────────────────────────────────────────

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const MIGRATIONS_DIR = "supabase/migrations";
const STRATEGY_MIGRATION = `${MIGRATIONS_DIR}/20261012192323_lawsuit_our_strategy.sql`;
const stripSqlComments = (sql) => sql.replace(/--.*$/gm, "");
const STRATEGY_COLUMNS = /our_strategy|strategy_updated_at|strategy_updated_by/;

/** The LATEST definition of a view/function across every migration file. */
function latestDefinition(re) {
  const files = fs.readdirSync(path.join(root, MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
  let last = null;
  for (const f of files) {
    const code = stripSqlComments(read(`${MIGRATIONS_DIR}/${f}`));
    const all = code.match(re);
    if (all) last = { file: f, body: all[all.length - 1] };
  }
  return last;
}

describe("Our strategy — client rules", () => {
  it("limit is 5000 and matches the migration's CHECK and RPC", () => {
    expect(STRATEGY_MAX_CHARS).toBe(5000);
    const sql = stripSqlComments(read(STRATEGY_MIGRATION));
    expect(sql).toMatch(/check \(our_strategy is null or char_length\(our_strategy\) <= 5000\)/);
    expect(sql).toMatch(/char_length\(v_text\) > 5000/);
  });
  it("Save is disabled when unchanged (ignoring outer whitespace) or over the limit", () => {
    expect(canSaveStrategy("plan", "plan")).toBe(false);
    expect(canSaveStrategy("  plan \n", "plan")).toBe(false);
    expect(canSaveStrategy("", null)).toBe(false);
    expect(canSaveStrategy("new plan", "plan")).toBe(true);
    expect(canSaveStrategy("plan", null)).toBe(true);
    expect(canSaveStrategy("", "plan")).toBe(true); // clearing is a save
    expect(canSaveStrategy("x".repeat(5000), null)).toBe(true);
    expect(canSaveStrategy("x".repeat(5001), null)).toBe(false);
  });
  it("updateCase can never send the strategy columns", () => {
    for (const c of CASE_FIELDS) expect(STRATEGY_COLUMNS.test(c), c).toBe(false);
  });
});

describe("Our strategy — the page saves only through the RPC", () => {
  const card = read("src/components/lawsuits/OurStrategyCard.jsx");
  const data = read("src/lib/legalCasesData.js");
  it("the card saves with setStrategy and never writes a table directly", () => {
    expect(card).toMatch(/setStrategy\(\{ caseId: legalCase\.id, strategy: draft \}\)/);
    expect(card).not.toMatch(/supabase|base44|\.from\(|\.update\(|\.insert\(|\.rpc\(/);
    expect(card).not.toMatch(/updateCase/);
  });
  it("setStrategy calls legal_case_set_strategy and nothing else", () => {
    const fn = /export async function setStrategy[\s\S]*?\n}/.exec(data)[0];
    expect(fn.match(/\.rpc\("([a-z_]+)"/g)).toEqual(['.rpc("legal_case_set_strategy"']);
    expect(fn).not.toMatch(/\.from\(/);
  });
  it("the case page renders the card above the tabs", () => {
    const page = read("src/pages/LawsuitDetail.jsx");
    const at = page.indexOf("<OurStrategyCard legalCase={c} />");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(page.indexOf("<Tabs "));
    // Not inside the `!resolved &&` action block: visible on resolved cases too.
    expect(page.slice(page.lastIndexOf("{!resolved && (", at), at)).toMatch(/\)\}/);
  });
  it("no other src file writes or reads the strategy RPC / columns", () => {
    const allowed = new Set([
      "src/components/lawsuits/OurStrategyCard.jsx", "src/lib/legalCasesData.js",
      "src/lib/legalCases.js", // the limit constant + its comment
    ]);
    const walk = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]);
    const hits = walk("src")
      .filter((f) => /\.(jsx?|tsx?)$/.test(f) && !f.includes("__tests__"))
      .filter((f) => /legal_case_set_strategy|our_strategy|strategy_updated_(at|by)/.test(read(f)));
    for (const f of hits) expect(allowed.has(f), f).toBe(true);
  });
});

describe("Our strategy — migration", () => {
  const code = stripSqlComments(read(STRATEGY_MIGRATION));
  const rpc = /create or replace function public\.legal_case_set_strategy\([\s\S]*?\$\$([\s\S]*?)\$\$/.exec(code);
  it("the RPC is SECURITY INVOKER and checks is_legal_exec() before anything else", () => {
    expect(rpc).toBeTruthy();
    expect(rpc[0]).toMatch(/security invoker/);
    expect(rpc[0]).not.toMatch(/security definer/);
    const body = rpc[1].split(/\bbegin\b/)[1].trim();
    expect(body.startsWith("if not public.is_legal_exec() then")).toBe(true);
    expect(body).toMatch(/raise exception 'Not authorized\.' using errcode = '42501'/);
  });
  it("the RPC refuses over 5000 characters and a missing case, trims, stores blank as NULL", () => {
    expect(rpc[1]).toMatch(/too long \(5000 characters max\)/);
    expect(rpc[1]).toMatch(/'Case not found\.' using errcode = 'P0002'/);
    expect(rpc[1]).toMatch(/nullif\(regexp_replace\(coalesce\(p_strategy, ''\), '\^\\s\+\|\\s\+\$', '', 'g'\), ''\)/);
    expect(rpc[1]).toMatch(/strategy_updated_by = auth\.uid\(\)/);
  });
  it("the RPC turns the legal_case_rpc flag on only for the write, then off", () => {
    const on = rpc[1].indexOf("set_config('app.legal_case_rpc', 'on', true)");
    const upd = rpc[1].indexOf("update public.legal_case");
    const off = rpc[1].indexOf("set_config('app.legal_case_rpc', 'off', true)");
    expect(on).toBeGreaterThan(rpc[1].indexOf("is_legal_exec"));
    expect(on).toBeLessThan(upd);
    expect(upd).toBeLessThan(off);
  });
  it("execute: revoked from public and anon, granted to authenticated only", () => {
    expect(code).toMatch(/revoke all on function public\.legal_case_set_strategy\(uuid, text\) from public, anon;/);
    expect(code).toMatch(/grant execute on function public\.legal_case_set_strategy\(uuid, text\) to authenticated;/);
    expect(code).not.toMatch(/grant[^;]*\bto\s+anon\b/i);
  });
  it("the stamp trigger refuses a direct change of all three columns without the flag", () => {
    const stamp = latestDefinition(/create or replace function public\.legal_stamp_actor\(\)[\s\S]*?\n\$\$;/g);
    expect(stamp.file).toBe(path.basename(STRATEGY_MIGRATION));
    for (const col of ["our_strategy", "strategy_updated_at", "strategy_updated_by"]) {
      expect(stamp.body).toMatch(new RegExp(`new\\.${col}\\s+is distinct from old\\.${col}`));
      expect(stamp.body).toMatch(new RegExp(`new\\.${col}\\s+:= null;`)); // blank on insert
    }
    // The earlier guard (stage / task / resolution) is still there.
    expect(stamp.body).toMatch(/new\.stage is distinct from old\.stage/);
  });
  it("legal_audit never stores the strategy text", () => {
    const audit = latestDefinition(/create or replace function public\.legal_audit_write\(\)[\s\S]*?\n\$\$;/g);
    expect(audit.file).toBe(path.basename(STRATEGY_MIGRATION));
    expect(audit.body).toMatch(/to_jsonb\(old\) - 'our_strategy'/);
    expect(audit.body).toMatch(/to_jsonb\(new\) - 'our_strategy'/);
  });
  it("the strategy is not in legal_case_summary or review_due_items()", () => {
    const view = latestDefinition(/create (?:or replace )?view public\.legal_case_summary[\s\S]*?;/g);
    const rdi = latestDefinition(/create or replace function public\.review_due_items\(\)[\s\S]*?\n\$\$;/g);
    expect(view && rdi).toBeTruthy();
    expect(STRATEGY_COLUMNS.test(view.body)).toBe(false);
    expect(STRATEGY_COLUMNS.test(rdi.body)).toBe(false);
    expect(view.body).not.toMatch(/\bc\.\*/); // explicit column list, so a new column never leaks in
  });
  it("touches no existing row and redefines no access predicate", () => {
    expect(code).not.toMatch(/\bupdate public\.legal_case\b(?![\s\S]*?where id = p_case_id)/);
    expect((code.match(/\bupdate public\.legal_case\b/g) || []).length).toBe(1); // only inside the RPC
    expect(code).not.toMatch(/\binsert into public\.legal_case\b|\bdelete from\b/);
    expect(code).not.toMatch(/create or replace function public\.(is_legal_exec|is_exec_projects_access|is_licensing_access)\b/);
    expect(code).not.toMatch(/create (or replace )?view|function public\.review_due_items/);
  });
});
