// Placement Payouts, Phase A: the rules the page shows and the guarantees the
// migration makes, pinned against the migration file itself (the database half is
// proven by supabase/tests/placement_payouts/01_rollback_test.sql).
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  NO_FEE_SOURCES, OUTSIDE_COMPANY_SOURCES, LEAD_SOURCE_OPTIONS, SOURCE_GROUP_OUTSIDE, SOURCE_GROUP_NO_FEE,
} from "@/lib/leadCardFields";
import {
  PLACEMENT_PAYEES, PLACEMENT_CUTOFF, PLACEMENT_HOLD_DAYS, PLACEMENT_TOTAL_NO_OUTSIDE_FEE, PLACEMENT_TOTAL_OUTSIDE_FEE,
  LLC_PLACEMENT_PAYEE, COMPANY_STATES, companyStateLabel, nextCompanyState, previousCompanyState, needsTermsPrompt,
  summarizePayouts, groupPayouts, flagReasonLabel, feeStateLabel, ruleLabel, needsReviewReason, snapshotSourceLabel,
  daysLabel, agingLabel, PAID_OUTSIDE_NOTE, COMPANY_TERMS_PROMPT, FLAG_REASONS, feeReasonText, termsConflictText, noteRequired, noteBlocksSubmit,
  PAYEE_MECHANISMS, SPLIT_PAYEES, PLACEMENT_INDIVIDUAL_START, isIndividualEra, payMethodsFor, methodNeedsReference, mechanismLabel, indexPayments, paymentKey, paidSummary, paymentSummaryText,
  suggestedPayerLlc, payerMismatch, homeLine, defaultBankId,
} from "@/lib/placementPayouts";
import { PAYMENT_TYPES, paymentTypeLabel } from "@/lib/paymentsData";
import { canAccess, canViewPayRates } from "@/lib/permissions";
import { buildNavGroups, ALL_NAV_ITEMS } from "@/lib/navConfig";

const root = process.cwd();
const read = (p) => readFileSync(join(root, p), "utf8");
const MIG_NAME = "20261118042615_placement_payouts_phase_a.sql";
const MIG = read(`supabase/migrations/${MIG_NAME}`);
// SQL without comments (so a word in a comment cannot satisfy or break a check).
const SQL = MIG.replace(/--[^\n]*/g, "");
// Phase B: real payments.
const MIG_B_NAME = "20261118054306_placement_payouts_phase_b.sql";
const SQL_B = read(`supabase/migrations/${MIG_B_NAME}`).replace(/--[^\n]*/g, "");
const sqlBodyB = (name) => {
  const i = SQL_B.indexOf(`function public.${name}(`);
  expect(i, `function ${name}`).toBeGreaterThan(-1);
  const m = /\$fn\$|\$\$/.exec(SQL_B.slice(i));
  const delim = m[0];
  const open = i + m.index + delim.length;
  return SQL_B.slice(i, SQL_B.indexOf(delim, open));
};

const sqlBody = (name) => {
  const i = SQL.indexOf(`function public.${name}(`);
  expect(i, `function ${name}`).toBeGreaterThan(-1);
  const end = SQL.indexOf("$fn$;", SQL.indexOf("$fn$", i + 1) + 1);
  return SQL.slice(i, end > 0 ? end : i + 4000);
};

// The rule's source lists live in the NEWEST migration that redefines it.
const newestRuleBody = () => {
  const dir = join(root, "supabase", "migrations");
  const names = readdirSync(dir).filter((n) => n.endsWith(".sql")).sort();
  for (let i = names.length - 1; i >= 0; i--) {
    const sql = read(`supabase/migrations/${names[i]}`).replace(/--[^\n]*/g, "");
    const at = sql.indexOf("function public.placement_payout_rule(");
    if (at < 0) continue;
    const m = /\$fn\$|\$\$/.exec(sql.slice(at));
    const open = at + m.index + m[0].length;
    return sql.slice(at, sql.indexOf(m[0], open));
  }
  throw new Error("no migration defines placement_payout_rule");
};

describe("the SQL rule matches the lead card's source lists", () => {
  const rule = newestRuleBody();
  const lists = [...rule.matchAll(/array\[([^\]]*)\]/g)].map((m) =>
    [...m[1].matchAll(/'((?:[^']|'')*)'/g)].map((x) => x[1].replace(/''/g, "'")));

  it("no-fee list = MasterCare, Self-generated, Call/Walk-in", () => {
    expect(new Set(lists[0])).toEqual(new Set(NO_FEE_SOURCES));
    expect(lists[0].sort()).toEqual(["MasterCare", "Self", "walk_in"]);
  });
  it("outside-company list = every outside source incl. Care First and Other", () => {
    expect(new Set(lists[1])).toEqual(new Set(OUTSIDE_COMPANY_SOURCES));
    expect(lists[1]).toContain("Care First");
    expect(lists[1]).toContain("A Senior Connection (ASC)");
    expect(lists[1]).toContain("A Voice for Seniors");
    expect(lists[1]).toContain("other");
  });
  it("every source the lead form offers is decided one way or the other", () => {
    const covered = new Set([...lists[0], ...lists[1]]);
    for (const o of LEAD_SOURCE_OPTIONS) expect(covered.has(o.value), o.value).toBe(true);
    expect(LEAD_SOURCE_OPTIONS.filter((o) => o.group === SOURCE_GROUP_OUTSIDE).map((o) => o.value).sort()).toEqual([...lists[1]].sort());
    expect(LEAD_SOURCE_OPTIONS.filter((o) => o.group === SOURCE_GROUP_NO_FEE).map((o) => o.value).sort()).toEqual([...lists[0]].sort());
  });
  it("a no-fee source with an outside agent, a blank source and anything else go to needs_review", () => {
    expect(rule).toMatch(/p_source is null or btrim\(p_source\) = '' then 'needs_review'/);
    expect(rule).toMatch(/coalesce\(p_using_agent, false\) then 'needs_review' else 'no_outside_fee'/);
    expect(rule).toMatch(/else 'needs_review'\s+end/);
  });
});

describe("constants the page and the database share", () => {
  it("cutoff, hold days, totals, payees, paying LLC", () => {
    expect(SQL).toMatch(/select date '2026-11-01'/);
    expect(PLACEMENT_CUTOFF).toBe("2026-11-01");
    expect(SQL).toMatch(/placement_payout_hold_days\(\) returns integer\s+language sql immutable set search_path = public as \$\$ select 8 \$\$/);
    expect(PLACEMENT_HOLD_DAYS).toBe(8);
    expect(SQL).toMatch(/when 'no_outside_fee' then 500::numeric when 'outside_fee' then 300::numeric/);
    expect([PLACEMENT_TOTAL_NO_OUTSIDE_FEE, PLACEMENT_TOTAL_OUTSIDE_FEE]).toEqual([500, 300]);
    expect(SQL).toMatch(/payee in \('Mike Her', 'Jose Aranda'\)/);
    expect(SPLIT_PAYEES).toEqual(["Mike Her", "Jose Aranda"]);
    expect(SQL).toContain("'LLC-0014'");
    expect(LLC_PLACEMENT_PAYEE).toBe("LLC-0014");
  });
  it("dates are Pacific, never a bare current_date / now()::date", () => {
    expect(SQL).toMatch(/now\(\) at time zone 'America\/Los_Angeles'/);
    expect(SQL).not.toMatch(/\bcurrent_date\b/i);
    expect(SQL).not.toMatch(/now\(\)::date/i);
  });
});

describe("the migration writes no payment table and opens no door", () => {
  it("never inserts / updates / deletes a payment, vendor or bank table", () => {
    const bad = /\b(insert\s+into|update|delete\s+from)\s+(public\.)?(contractor_payment|check_register|vendor|intercompany_transfer|bank_\w+|accounting_payment|disbursement_entry|payout_run|staff|pni_transaction|accounting_invoice)\b/i;
    expect(SQL).not.toMatch(bad);
    expect(SQL).not.toMatch(/\b(contractor_payment|check_register|intercompany_transfer|disbursement_entry|payout_run)\b/i);
  });
  it("no staff or vendor row is created for Mike or Jose", () => {
    expect(SQL).not.toMatch(/insert\s+into\s+(public\.)?(staff|vendor)\b/i);
  });
  it("has no cron job, no drop, no direct cron/catalog write", () => {
    expect(SQL).not.toMatch(/cron\./i);
    expect(SQL).not.toMatch(/\bdrop\b/i);
  });
  it("every placement_* table: RLS on, grants revoked, no policy, no grant to anon / authenticated", () => {
    const tables = ["placement_payout", "placement_payout_line", "placement_company_terms", "placement_company_item", "placement_fee_item"];
    for (const t of tables) {
      expect(SQL, t).toMatch(new RegExp(`alter table public\\.${t}\\s+enable row level security`));
      expect(SQL, t).toMatch(new RegExp(`revoke all on table public\\.${t}\\s+from public, anon, authenticated, service_role`));
    }
    expect(SQL).not.toMatch(/create policy/i);
    expect(SQL).not.toMatch(/grant\s+(select|insert|update|delete|all)[^;]*\bon\s+(table\s+)?public\.placement_/i);
  });
  it("every client entry point checks can_run_payout() FIRST and is granted to authenticated only", () => {
    const client = ["placement_payout_overview", "placement_payout_confirm_cancelled", "placement_payout_restore",
      "placement_payout_recheck", "placement_company_item_set_state", "placement_company_terms_save",
      "placement_fee_mark_paid", "placement_fee_unmark_paid", "placement_fee_reprice", "placement_payout_backfill"];
    for (const f of client) {
      const body = sqlBody(f);
      expect(body, f).toMatch(/security definer/);
      expect(body, f).toMatch(/if not public\.can_run_payout\(\) then\s+raise exception '[^']+' using errcode = '42501'/);
      expect(SQL, f).toMatch(new RegExp(`grant execute on function public\\.${f}\\([^)]*\\)\\s+to authenticated;`));
      expect(SQL, f).toMatch(new RegExp(`revoke all on function public\\.${f}\\([^)]*\\)\\s+from public, anon;`));
    }
  });
  it("internal functions are revoked from public, anon and authenticated", () => {
    for (const f of ["placement_payout_make_lines", "placement_company_item_make", "placement_fee_profile_scan", "placement_fee_ensure", "placement_payout_evaluate",
      "placement_payout_ensure", "placement_payout_trg_resident", "placement_payout_trg_lead", "placement_payout_sync", "placement_payout_overview_at"]) {
      expect(SQL, f).toMatch(new RegExp(`revoke all on function public\\.${f}\\([^)]*\\)\\s+from public, anon, authenticated;`));
      expect(SQL, f).not.toMatch(new RegExp(`grant execute on function public\\.${f}\\(`));
    }
  });
  it("both triggers only WARN when the payout function fails", () => {
    for (const f of ["placement_payout_trg_resident", "placement_payout_trg_lead"]) {
      const body = sqlBody(f);
      expect(body, f).toMatch(/exception when others then\s+raise warning/);
      expect(body, f).not.toMatch(/raise exception/);
    }
  });
  it("the audit trigger is attached to every table", () => {
    expect((SQL.match(/execute function public\.record_audit_event\(\)/g) || []).length).toBe(5);
  });
  it("the backfill defaults to a dry run and a real run needs explicit lead ids", () => {
    const body = sqlBody("placement_payout_backfill");
    expect(body).toMatch(/p_dry_run boolean default true/);
    expect(body).toMatch(/not p_dry_run and \(p_lead_ids is null or cardinality\(p_lead_ids\) = 0\)/);
    expect(SQL).not.toMatch(/\binsert\s+into\s+public\.placement_payout\s*\([^)]*\)\s*select/i);
  });
  it("the page-open sync only creates records for residents created on/after go-live", () => {
    expect(sqlBody("placement_payout_sync")).toMatch(/r\.created_at >= public\.placement_payout_go_live\(\)/);
    expect(sqlBody("placement_payout_ensure")).toMatch(/not p_force and r\.created_at < public\.placement_payout_go_live\(\)/);
  });
  it("the versions are 14-digit stamps and Phase B sorts after Phase A", () => {
    expect(/^\d{14}_/.test(MIG_NAME)).toBe(true);
    expect(/^\d{14}_/.test(MIG_B_NAME)).toBe(true);
    expect(MIG_NAME.slice(0, 14) < MIG_B_NAME.slice(0, 14)).toBe(true);
    // No other migration shares either version (the deploy keys history on it).
    const names = readdirSync(join(root, "supabase", "migrations")).filter((n) => n.endsWith(".sql"));
    expect(names.filter((n) => n.slice(0, 14) === MIG_NAME.slice(0, 14))).toEqual([MIG_NAME]);
    expect(names.filter((n) => n.slice(0, 14) === MIG_B_NAME.slice(0, 14))).toEqual([MIG_B_NAME]);
  });
});

describe("review fixes: missing discharge date, fee timing, outside-company amount", () => {
  const evaluate = sqlBody("placement_payout_evaluate");
  const ensure = sqlBody("placement_fee_ensure");
  const scan = sqlBody("placement_fee_profile_scan");
  const reprice = sqlBody("placement_fee_reprice");
  const make = sqlBody("placement_company_item_make");

  it("a discharged / deceased resident with NO discharge date is flagged left_date_missing regardless of today", () => {
    expect(evaluate).toMatch(/if r\.discharge_date is null then\s+v_reason := 'left_date_missing';\s+v_key := 'left_date_missing:' \|\| r\.move_in_date;\s+v_missing := true;/);
    // the missing-date branch has no date comparison in front of it
    const before = evaluate.slice(0, evaluate.indexOf("if r.discharge_date is null then"));
    expect(before.slice(-120)).not.toMatch(/v_today|v_ready/);
    expect(SQL).toMatch(/flag_reason in \('left_before_day_8', 'left_date_missing', 'move_in_before_cutoff', 'move_in_removed'\)/);
    expect(FLAG_REASONS.left_date_missing).toMatch(/no discharge date/i);
  });
  it("a real discharge date still flags only EARLIER than the ready date", () => {
    expect(evaluate).toMatch(/v_leave := r\.discharge_date;\s+if v_leave < v_ready then\s+v_reason := 'left_before_day_8';/);
  });

  it("the fee scan counts only active + billing_active + not deleted + not ended-before-move-in profiles", () => {
    expect(scan).toMatch(/bp\.status = 'active'\s+and bp\.billing_active is true\s+and not coalesce\(bp\.is_soft_deleted, false\)\s+and \(bp\.end_date is null or bp\.end_date >= p_move_in\)/);
    expect(scan).toMatch(/'incomplete', \(select coalesce\(bool_or\(billing_setup_complete is not true\), false\) from c\)/);
    expect(scan).toMatch(/'dup', +exists \(select 1 from c where payer_type is not null group by payer_type having count\(\*\) > 1\)/);
  });
  it("the fee is not priced while a counted profile is not setup-complete (stays Waiting for rate), and duplicates go to Needs review", () => {
    const iSetup = ensure.indexOf("(v_scan ->> 'incomplete')::boolean");
    const iBad = ensure.indexOf("(v_scan ->> 'bad')::boolean");
    const iDup = ensure.indexOf("(v_scan ->> 'dup')::boolean");
    const iStamp = ensure.indexOf("state = 'owed'");
    expect(iSetup).toBeGreaterThan(-1);
    expect(iSetup).toBeLessThan(iBad);
    expect(iBad).toBeLessThan(iDup);
    expect(iDup).toBeLessThan(iStamp);
    expect(ensure).toMatch(/elsif \(v_scan ->> 'incomplete'\)::boolean then\s+v_new_state := 'waiting_for_rate'; v_reason := 'profile_setup_incomplete';/);
    expect(ensure).toMatch(/elsif \(v_scan ->> 'dup'\)::boolean then\s+v_new_state := 'needs_review'; v_reason := 'duplicate_payer_type';/);
    // the breakdown is stored on the review row so the reason can be seen
    expect(ensure).toMatch(/breakdown = v_breakdown/);
  });
  it("placement_fee_reprice: payout gate first, Owed only, same counting rules, refuses the same cases, logged", () => {
    expect(reprice).toMatch(/if not public\.can_run_payout\(\) then\s+raise exception '[^']+' using errcode = '42501'/);
    expect(reprice).toMatch(/if fi\.state <> 'owed' then\s+raise exception 'placement_fee_reprice: only an Owed fee can be re-priced/);
    expect(reprice).toContain("placement_fee_profile_scan(p.resident_id, p.move_in_date)");
    for (const msg of ["no active billing profile", "not set up yet (billing setup not complete)", "not a monthly rate", "the combined monthly rate is $0", "share the same payer type"]) {
      expect(reprice).toContain(msg);
    }
    expect(reprice).toMatch(/repriced_at = now\(\), repriced_by = public\.effective_actor_uuid\(\)/);
    // it never touches paid / payment state
    expect(reprice).not.toMatch(/state = 'paid'|paid_on|contractor_payment/);
  });
  it("the outside-company prefill: a specific lead amount wins; saved terms only for 'as per agreement' / no amount", () => {
    const iLead = make.indexOf("if p.agent_payment_type_snapshot = 'other' and p.agent_payment_amount_snapshot is not null then");
    const iTerms = make.indexOf("elsif v_terms_found and t.amount_basis = 'fixed' and t.default_amount is not null then");
    expect(iLead).toBeGreaterThan(-1);
    expect(iLead).toBeLessThan(iTerms);
    expect(SQL).toMatch(/'terms_conflict', \(i\.lead_fee_type = 'other' and i\.lead_fee_amount is not null\s+and t\.amount_basis = 'fixed' and t\.default_amount is not null\s+and t\.default_amount <> i\.lead_fee_amount\)/);
  });
  it("helpers: conflict wording and fee reasons", () => {
    expect(termsConflictText({ terms_conflict: true, lead_fee_amount: 1200, terms_amount: 475 })).toBe("Lead says $1,200.00, saved terms say $475.00");
    expect(termsConflictText({ terms_conflict: false, lead_fee_amount: 1200, terms_amount: 1200 })).toBeNull();
    expect(feeReasonText({ state_reason: "profile_setup_incomplete" })).toMatch(/not set up yet/);
    expect(feeReasonText({ state_reason: "duplicate_payer_type" })).toMatch(/share the same payer type/);
    expect(feeReasonText({ state_reason: null })).toBeNull();
  });
  it("the page offers Re-price only on an Owed fee, and the API calls the gated function", () => {
    const page = read("src/pages/PlacementPayouts.jsx");
    expect(page).toMatch(/f\.state === "owed" && \(\s*<div className="flex flex-wrap gap-2">[\s\S]*?Re-price from active profiles/);
    expect(page.match(/>Re-price from active profiles<\/Button>/g).length).toBe(1);
    expect(read("src/lib/placementPayoutsApi.js")).toMatch(/export const repriceFee = \(id, note\) => \{[\s\S]*?call\("placement_fee_reprice"/);
  });
  it("re-price needs a note: the database refuses a blank one (after the payout gate, before any read)", () => {
    const iGate = reprice.indexOf("can_run_payout()");
    const iNote = reprice.indexOf("p_note !~ '[^[:space:]]'");
    const iRead = reprice.indexOf("select * into fi from public.placement_fee_item");
    expect(iGate).toBeGreaterThan(-1);
    expect(iGate).toBeLessThan(iNote);
    expect(iNote).toBeLessThan(iRead);
    expect(reprice).toMatch(/if p_note is null or p_note !~ '\[\^\[:space:\]\]' then\s+raise exception 'placement_fee_reprice: a note is required \(say why the fee is being re-priced\)' using errcode = '22023';/);
  });
  it("helpers: a blank / whitespace-only note blocks re-price; other dialogs stay optional", () => {
    expect(noteRequired("reprice")).toBe(true);
    for (const k of ["confirm", "restore", "feepaid", "unpay"]) expect(noteRequired(k)).toBe(false);
    for (const blank of [undefined, null, "", "   ", "\t\n "]) expect(noteBlocksSubmit("reprice", blank)).toBe(true);
    expect(noteBlocksSubmit("reprice", "profile rate changed")).toBe(false);
    expect(noteBlocksSubmit("feepaid", "")).toBe(false);
    expect(noteBlocksSubmit("confirm", null)).toBe(false);
  });
  it("the dialog disables its button from the same helper, and the API refuses a blank note before calling", () => {
    const page = read("src/pages/PlacementPayouts.jsx");
    expect(page).toMatch(/<Button data-testid="note-submit" disabled=\{noteBlocksSubmit\(state\?\.kind, note\)\}/);
    expect(page).toMatch(/noteRequired\(state\?\.kind\) \? "Note — required/);
    const api = read("src/lib/placementPayoutsApi.js");
    expect(api).toMatch(/if \(noteBlocksSubmit\("reprice", note\)\) return Promise\.reject\(new Error\("A note is required to re-price a fee\."\)\);\s+return call\("placement_fee_reprice"/);
  });
});

describe("page access = the Payroll tier, no wider", () => {
  const path = "/placement-payouts";
  it.each([
    ["app_manager", true], ["executive_director", true], ["office_manager", true],
    ["accounting_manager", false], ["compliance_manager", false], ["resident_services_coordinator", false],
    ["home_director", false], ["caregiver", false], ["it_department", false], ["placement_coordinator", false],
  ])("%s -> %s, same as /transportation-payouts", (role, allowed) => {
    expect(canAccess(role, "user", path, [], [])).toBe(allowed);
    expect(canAccess(role, "user", path, [], [])).toBe(canAccess(role, "user", "/transportation-payouts", [], []));
    expect(canViewPayRates(role)).toBe(allowed);
  });
  it("is in PAYROLL_PATHS, the nav and the router; the page is wrapped in PayrollAccessGuard", () => {
    expect(read("src/lib/permissions.js")).toMatch(/"\/placement-payouts",/);
    expect(ALL_NAV_ITEMS.some((i) => i.path === path && i.group === "Payroll" && i.label === "Placement Payouts")).toBe(true);
    expect(read("src/AuthenticatedRoutes.jsx")).toMatch(/<Route path="\/placement-payouts" element=\{<PlacementPayouts \/>\} \/>/);
    expect(read("src/pages/PlacementPayouts.jsx")).toMatch(/<PayrollAccessGuard>\s*<PlacementPayoutsContent \/>\s*<\/PayrollAccessGuard>/);
  });
  it("a non-payroll role does not see the nav item", () => {
    for (const role of ["caregiver", "accounting_manager", "home_director", "resident_services_coordinator"]) {
      expect(JSON.stringify(buildNavGroups(role, "user", [], [])), role).not.toContain("Placement Payouts");
    }
    for (const role of ["app_manager", "executive_director", "office_manager"]) {
      expect(JSON.stringify(buildNavGroups(role, "user", [], [])), role).toContain("Placement Payouts");
    }
  });
});

describe("the page and its API only ever call the gated functions", () => {
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const api = strip(read("src/lib/placementPayoutsApi.js"));
  const page = strip(read("src/pages/PlacementPayouts.jsx"));
  it("the API is rpc-only: no table access, no entities, no payment code", () => {
    expect(api).not.toMatch(/\.from\(/);
    expect(api).not.toMatch(/entities\./);
    expect(api).not.toMatch(/contractor_payment|check_register|record_payment|record_contractor|record_transport_payout/i);
    const names = [...api.matchAll(/call\("([a-z_]+)"/g)].map((m) => m[1]).sort();
    expect(names).toEqual(["placement_company_item_set_state", "placement_company_terms_save", "placement_company_vendor_create",
      "placement_company_vendor_set", "placement_fee_mark_paid", "placement_fee_reprice", "placement_fee_unmark_paid",
      "placement_payout_confirm_cancelled", "placement_payout_overview", "placement_payout_pay_options", "placement_payout_recheck",
      "placement_payout_restore", "placement_vendor_search", "record_placement_payout",
      // per-LLC payment info (20261216072500), reference only
      "placement_company_payment_methods", "placement_company_payment_method_save", "placement_company_payment_method_remove"].sort());
    const SQL_PM = read("supabase/migrations/20261216072500_placement_company_payment_methods.sql");
    for (const n of names) expect(SQL + SQL_B + SQL_PM).toContain(`function public.${n}(`);
  });
  it("the page never imports the payment code or base44 entities", () => {
    expect(page).not.toMatch(/base44|supabase\b.*\.from\(|RecordTransportPayout|record_transport_payout|Record Payment/);
    expect(page).not.toMatch(/\.rpc\(/); // all calls go through placementPayoutsApi
  });
  it("Mike and Jose lines are paid only through the Pay dialog; there is no manual Paid marker for them", () => {
    expect(page).not.toMatch(/Mark paid[^<]*Mike|Mike[^<]*Mark paid/);
    expect(page).toMatch(/data-testid="line-pay-btn"/);
    expect(page).not.toMatch(/Recorded in Phase B/);
  });
});

describe("Phase B: record_placement_payout and the paid-lock (SQL)", () => {
  const pay = sqlBodyB("record_placement_payout");
  it("gate, dry-run default, no amount parameter; the amount comes from the row", () => {
    expect(SQL_B).toMatch(/function public\.record_placement_payout\([\s\S]*?p_dry_run boolean default true\)/);
    const sig = SQL_B.slice(SQL_B.indexOf("function public.record_placement_payout("), SQL_B.indexOf(")", SQL_B.indexOf("p_dry_run boolean default true")) + 1);
    expect(sig).not.toMatch(/p_amount/);
    expect(pay).toMatch(/if not public\.can_run_payout\(\) then\s+raise exception 'Not authorized to record placement payouts' using errcode = '42501'/);
    expect(pay).toMatch(/v_amount := v_line\.amount/);
    expect(pay).toMatch(/v_amount := v_item\.amount/);
  });
  it("locks the placement then the row, refreshes the flags on a real run, and stops on any blocker", () => {
    const iPayout = pay.indexOf("from public.placement_payout where id = v_pid for update");
    const iRow = pay.indexOf("from public.placement_payout_line where id = p_id for update");
    const iEval = pay.indexOf("perform public.placement_payout_evaluate(v_pid)");
    const iBlock = pay.indexOf("public.placement_payment_blocker(p_kind, p_id)");
    expect(iPayout).toBeGreaterThan(-1);
    expect(iPayout).toBeLessThan(iRow);
    expect(iRow).toBeLessThan(iEval);
    expect(iEval).toBeLessThan(iBlock);
    expect(pay).toMatch(/if not p_dry_run then\s+perform public\.placement_payout_evaluate\(v_pid\)/);
    expect(pay).toMatch(/pg_advisory_xact_lock\(hashtext\('placement_payout_check:'/);
  });
  it("the payability rules: active, Ready (move-in + hold days, Pacific), not flagged, not linked, not already marked paid", () => {
    const b = sqlBodyB("placement_payment_blocker");
    expect(b).toMatch(/p\.status = 'cancelled'/);
    expect(b).toMatch(/p\.status = 'cancel_review'/);
    expect(b).toMatch(/p\.status <> 'active' or p\.amount_rule = 'needs_review'/);
    expect(b).toMatch(/v_ready := p\.move_in_date \+ public\.placement_payout_hold_days\(\)/);
    expect(b).toMatch(/public\.placement_payout_today\(\) < v_ready/);
    expect(b).toMatch(/placement_payout_pending_flag\(p\.id\)/);
    expect(b).toMatch(/l\.check_register_id is not null or l\.contractor_payment_id is not null/);
    expect(b).toMatch(/i\.state = 'paid' then return 'Already marked paid outside the CRM/);
    expect(b).toMatch(/i\.state <> 'ready_to_pay'/);
  });
  it("Jose / companies: check_register (contractor) + contractor_payment; Mike: check_register ONLY, check_type payment, category 920, exact memo", () => {
    expect(pay).toMatch(/v_cat_code := case when v_mech = 'owner_draw' then '920' else '320' end/);
    expect(pay).toMatch(/v_check_type := case when v_mech = 'owner_draw' then 'payment' else 'contractor' end/);
    expect(pay).toMatch(/v_cat_code := '430'; v_check_type := 'contractor'/);
    expect(pay).toContain("'OWNER DRAW - placement commission - not for 1099-NEC'");
    // the payment insert sits inside the contractor branch only
    expect(pay).toMatch(/if v_mech = 'contractor' then\s+insert into public\.contractor_payment/);
    expect((pay.match(/insert into public\.contractor_payment/g) || []).length).toBe(1);
    expect(pay).toMatch(/'placement_commission', true, v_cr_id, 'recorded', 'payments_ui'/);
    expect(pay).toMatch(/if v_mech = 'contractor' and p_method <> 'ach'/);
    expect(pay).toMatch(/p_llc_id <> public\.placement_pay_llc\(\)/);
    expect(pay).toMatch(/v_bank\.llc_id is distinct from p_llc_id/);
  });
  it("the payees, vendors and mechanisms are the ones Troy named, and match the page's lists", () => {
    expect(SQL_B).toContain("'583909e8-968d-487e-8ab8-cb2643890163'::uuid");
    expect(SQL_B).toContain("'c09acdda-5d4b-41c9-b225-ec7bcd7575ed'::uuid");
    expect(SQL_B).toMatch(/when 'Jose Aranda' then 'contractor' when 'Mike Her' then 'owner_draw'/);
    expect(SQL_B).toMatch(/select 'LLC-0014'::text/);
    expect(Object.keys(PAYEE_MECHANISMS).sort()).toEqual([...PLACEMENT_PAYEES].sort());
    expect(PAYEE_MECHANISMS["Cortney Hunley"]).toBe("contractor");
    expect(PAYEE_MECHANISMS["Jose Aranda"]).toBe("contractor");
    expect(PAYEE_MECHANISMS["Mike Her"]).toBe("owner_draw");
  });
  it("payment_type gains placement_commission (the old values stay) and the Payments page knows the label", () => {
    expect(SQL_B).toMatch(/contractor_payment_payment_type_check[\s\S]*?'transportation'[\s\S]*?'placement_commission'/);
    expect(PAYMENT_TYPES.map((t) => t.value)).toContain("placement_commission");
    expect(paymentTypeLabel("placement_commission")).toBe("Placement commission");
  });
  it("the link columns are guarded: only the Phase B functions set or clear them, linked rows are frozen", () => {
    const g = sqlBodyB("tg_placement_link_guard");
    expect(g).toMatch(/current_setting\('app\.placement_payout_link', true\)/);
    expect(g).toMatch(/errcode = '42501'/);
    expect(g).toMatch(/can''t be deleted/);
    expect(SQL_B).toMatch(/trg_placement_payout_line_link_guard\s+before insert or update or delete on public\.placement_payout_line/);
    expect(SQL_B).toMatch(/trg_placement_company_item_link_guard\s+before insert or update or delete on public\.placement_company_item/);
    // the flag is set only inside record_placement_payout and the release function
    expect((SQL_B.match(/set_config\('app\.placement_payout_link', 'on'/g) || []).length).toBe(2);
  });
  it("one live payment per line / row, a check pays one thing, and the permanent record has no client grant", () => {
    expect(SQL_B).toMatch(/placement_payout_payment_line_live_uidx[\s\S]*?where line_id is not null and released_at is null/);
    expect(SQL_B).toMatch(/placement_payout_payment_item_live_uidx[\s\S]*?where company_item_id is not null and released_at is null/);
    expect(SQL_B).toMatch(/placement_payout_payment_check_uidx[\s\S]*?\(check_register_id\)/);
    expect(SQL_B).toMatch(/alter table public\.placement_payout_payment enable row level security/);
    expect(SQL_B).toMatch(/revoke all on table public\.placement_payout_payment from public, anon, authenticated, service_role/);
    expect(SQL_B).toMatch(/trg_audit_placement_payout_payment/);
  });
  it("the check / payment of a placement payout can't be deleted, edited, voided once cleared, or restored", () => {
    const c = sqlBodyB("tg_check_register_placement_guard");
    expect(c).toMatch(/placement_payout_payment where check_register_id = old\.id/);
    expect(c).toMatch(/can''t be deleted/);
    expect(c).toMatch(/old\.status = 'cleared' or old\.matched_bank_transaction_id is not null or old\.matched_at is not null/);
    expect(c).toMatch(/can''t be restored/);
    const p = sqlBodyB("tg_contractor_payment_placement_guard");
    expect(p).toMatch(/placement_commission payments are recorded only by record_placement_payout/);
    expect(p).toMatch(/old\.status = 'cleared'/);
    expect(p).toMatch(/can''t be restored/);
  });
  it("voiding the payment OR the check voids the pair and releases the link (a company row goes back to Ready to pay)", () => {
    const r = sqlBodyB("placement_release_payment");
    expect(r).toMatch(/set check_register_id = null, contractor_payment_id = null where id = h\.line_id/);
    expect(r).toMatch(/state = 'ready_to_pay'/);
    expect(r).toMatch(/set status = 'voided'/);
    expect(r).toMatch(/set status = 'void'/);
    expect(SQL_B).toMatch(/trg_check_register_placement_void\s+after update of status on public\.check_register/);
    expect(SQL_B).toMatch(/trg_contractor_payment_placement_void\s+after update of status on public\.contractor_payment/);
  });
  it("confirm / restore / recheck / set_state refuse a placement with a recorded payment; reopening a manual Paid needs a note", () => {
    for (const f of ["placement_payout_confirm_cancelled", "placement_payout_restore", "placement_payout_recheck"]) {
      expect(sqlBodyB(f), f).toMatch(/if public\.placement_payout_has_payment\(p\.id\) then/);
    }
    const s = sqlBodyB("placement_company_item_set_state");
    expect(s).toMatch(/i\.check_register_id is not null or i\.contractor_payment_id is not null/);
    expect(s).toMatch(/i\.state = 'paid' and p_state <> 'paid' and nullif\(btrim\(coalesce\(p_note, ''\)\), ''\) is null/);
  });
  it("outside-company vendors: set / pick / search; create takes a NAME only (no tax or W-9 column is written)", () => {
    const c = sqlBodyB("placement_company_vendor_create");
    expect(c).toMatch(/insert into public\.vendor \(name, display_name, created_by_user_id\)/);
    expect(c).not.toMatch(/tax_id|w9|address|payee_type|form_1099/i);
    expect(SQL_B).toMatch(/add column if not exists vendor_id uuid references public\.vendor\(id\)/);
    const q = sqlBodyB("placement_vendor_search");
    expect(q).not.toMatch(/tax_id/);
  });
  it("the placement fee is out of scope: no link column and no Phase B function touches placement_fee_item", () => {
    expect(SQL_B).not.toMatch(/placement_fee_item/);
  });
  it("Phase B writes no row itself: no insert into vendor / payment tables outside the two functions", () => {
    const inserts = [...SQL_B.matchAll(/insert into public\.(\w+)/g)].map((m) => m[1]);
    expect(new Set(inserts)).toEqual(new Set(["check_register", "contractor_payment", "placement_payout_payment", "placement_company_terms", "vendor"]));
  });
});

describe("Phase B: the paying company for an outside-company fee is the home's company", () => {
  const HOME = { facility_id: "f1", label: "#30 Main Home", name: "Main Home", llc_id: "LLC-0009", llc_name: "Loving Legacy Senior Care LLC" };
  const company = { kind: "company_item", id: "i1", home: HOME };
  it("company rows suggest the home's company; Mike / Jose lines always LLC-0014; no home = nothing suggested", () => {
    expect(suggestedPayerLlc(company)).toBe("LLC-0009");
    expect(suggestedPayerLlc({ kind: "company_item", id: "i2", home: null })).toBe("");
    expect(suggestedPayerLlc({ kind: "company_item", id: "i3" })).toBe("");
    expect(suggestedPayerLlc({ kind: "line", id: "l1", mechanism: "contractor", home: HOME })).toBe("LLC-0014");
    expect(suggestedPayerLlc({ kind: "line", id: "l2", mechanism: "owner_draw" }, "LLC-0014")).toBe("LLC-0014");
    expect(suggestedPayerLlc(null)).toBe("");
  });
  it("a different payer warns (names the home and its company); the home's own company, a line, a missing home or a blank choice do not", () => {
    expect(payerMismatch(company, "LLC-0014")).toEqual({ homeLabel: "#30 Main Home", homeLlc: "LLC-0009", homeLlcName: "Loving Legacy Senior Care LLC" });
    expect(payerMismatch(company, "LLC-0009")).toBeNull();
    expect(payerMismatch(company, "")).toBeNull();
    expect(payerMismatch({ kind: "company_item", home: null }, "LLC-0014")).toBeNull();
    expect(payerMismatch({ kind: "line", home: HOME }, "LLC-0014")).toBeNull();
  });
  it("homeLine describes the home, or says none was found", () => {
    expect(homeLine(HOME)).toBe("#30 Main Home · Loving Legacy Senior Care LLC (LLC-0009)");
    expect(homeLine(null)).toBe("No home found for this resident");
  });
  it("a bank is pre-selected ONLY when the company has exactly one active account", () => {
    expect(defaultBankId([{ id: "b1" }])).toBe("b1");
    expect(defaultBankId([{ id: "b1" }, { id: "b2" }])).toBe("");
    expect(defaultBankId([])).toBe("");
    expect(defaultBankId(undefined)).toBe("");
  });
  it("the page hands the row's home to the Pay dialog (a source pin: clicks can't be simulated with static rendering)", () => {
    const page = read("src/pages/PlacementPayouts.jsx");
    expect(page).toMatch(/data-testid="company-pay-btn"[^\n]*setPayTarget\(\{ kind: "company_item"[^\n]*home: pinfo\.home \|\| null/);
    const dialog = read("src/components/placement/PlacementPayDialogs.jsx");
    expect(dialog).toMatch(/useState\(\(\) => suggestedPayerLlc\(target\)\)/);
    expect(dialog).toMatch(/setLlc\(suggestedPayerLlc\(target, /);
  });
  it("the migration derives the home by Assignment -> Bed -> Room -> Facility (never resident.llc_id), books the payment to it for company rows only, and keeps category 430", () => {
    const fn = sqlBodyB("placement_resident_home");
    expect(fn).toMatch(/from public\.assignment a\s+join public\.bed b[\s\S]*join public\.room rm[\s\S]*join public\.facility f/);
    expect(fn).toMatch(/order by a\.start_date asc nulls last/);
    expect(fn).not.toMatch(/resident\.llc_id|r\.llc_id/);
    const rpc = sqlBodyB("record_placement_payout");
    expect(rpc).toMatch(/v_cp_facility := v_home_fid/);
    expect(rpc).toMatch(/\(v_vendor\.staff_id, v_vendor_id, p_llc_id, v_cp_facility,/);
    expect(rpc).toMatch(/v_mech := 'contractor'; v_cat_code := '430'; v_check_type := 'contractor'/);
    expect(rpc).toMatch(/if p_llc_id <> public\.placement_pay_llc\(\) then/);
    expect(sqlBodyB("tg_contractor_payment_placement_guard")).toMatch(/new\.facility_id is distinct from old\.facility_id/);
  });
});

describe("Phase B: display helpers", () => {
  it("methods: Jose's contractor line is ACH only; Mike's draw and companies take check / ACH / Zelle; a check needs a number", () => {
    expect(payMethodsFor({ kind: "line", mechanism: "contractor" }).map((m) => m.value)).toEqual(["ach"]);
    expect(payMethodsFor({ kind: "line", mechanism: "owner_draw" }).map((m) => m.value)).toEqual(["ach", "check", "zelle"]);
    expect(payMethodsFor({ kind: "company_item", mechanism: "contractor" }).map((m) => m.value)).toEqual(["ach", "check", "zelle"]);
    expect(methodNeedsReference("check")).toBe(true);
    expect(methodNeedsReference("ach")).toBe(false);
    expect(mechanismLabel("owner_draw")).toMatch(/not a 1099/);
    expect(mechanismLabel("contractor")).toMatch(/1099/);
  });
  const payments = {
    pay_llc: "LLC-0014",
    lines: [
      { payout_id: "p1", line_id: "l1", payee: "Jose Aranda", amount: 250, mechanism: "contractor", check_register_id: "c1", contractor_payment_id: "cp1", blocker: "Already paid", payment: { method: "ach", check_number: "ACH-1", pay_date: "2026-11-18", bank_last_four: "2327" } },
      { payout_id: "p1", line_id: "l2", payee: "Mike Her", amount: 250, mechanism: "owner_draw", check_register_id: null, contractor_payment_id: null, blocker: null, payment: null },
    ],
    company_items: [{ payout_id: "p2", item_id: "i1", company_name: "Pearl's Placements", amount: 475, check_register_id: "c2", contractor_payment_id: "cp2", vendor_name: "Pearls Placements for Seniors" }],
    payout_has_payment: ["p1"],
  };
  it("indexPayments keys lines by payout + payee and companies by row id", () => {
    const idx = indexPayments(payments);
    expect(idx.lineByKey[paymentKey("p1", "Jose Aranda")].line_id).toBe("l1");
    expect(idx.itemById.i1.vendor_name).toMatch(/Pearls/);
    expect(idx.payoutHasPayment.has("p1")).toBe(true);
    expect(indexPayments(undefined).payoutHasPayment.size).toBe(0); // the page still renders before the migration
  });
  it("paidSummary counts only rows with a recorded payment, summed from the rows", () => {
    const s = paidSummary(payments);
    expect(s.count).toBe(2);
    expect(s.total).toBe(725);
    expect(s.byPayee).toEqual({ "Jose Aranda": 250, "Pearl's Placements": 475 });
    expect(paidSummary(undefined)).toEqual({ count: 0, total: 0, byPayee: {} });
  });
  it("summarizePayouts moves a paid line from Ready to Paid", () => {
    const payouts = [{ id: "p1", status: "active", phase: "ready", lines: [{ payee: "Jose Aranda", amount: 250 }, { payee: "Mike Her", amount: 250 }], total_amount: 500 }];
    const s = summarizePayouts(payouts, payments);
    expect(s.ready.total).toBe(250);
    expect(s.ready.byPayee).toEqual({ "Mike Her": 250 });
    expect(s.paid.byPayee["Jose Aranda"]).toBe(250);
    expect(s.paid.total).toBe(725);
    expect(summarizePayouts(payouts).ready.total).toBe(500); // without payments: unchanged from Phase A
  });
  it("paymentSummaryText", () => {
    expect(paymentSummaryText({ method: "ach", check_number: "ACH-1", pay_date: "2026-11-18", bank_last_four: "2327" })).toBe("ACH #ACH-1 · 2026-11-18 · ...2327");
    expect(paymentSummaryText(null)).toBe("");
  });
});

describe("display helpers", () => {
  const payouts = [
    { id: "1", status: "active", phase: "held", lines: [{ payee: "Mike Her", amount: 250 }, { payee: "Jose Aranda", amount: 250 }], total_amount: 500 },
    { id: "2", status: "active", phase: "ready", lines: [{ payee: "Mike Her", amount: 150 }, { payee: "Jose Aranda", amount: 150 }], total_amount: 300 },
    { id: "3", status: "active", phase: "ready", lines: [{ payee: "Mike Her", amount: 250 }, { payee: "Jose Aranda", amount: 250 }], total_amount: 500 },
    { id: "4", status: "needs_review", phase: "held", lines: [], total_amount: null },
    { id: "5", status: "cancel_review", phase: "held", lines: [{ payee: "Mike Her", amount: 250 }, { payee: "Jose Aranda", amount: 250 }], total_amount: 500 },
    { id: "6", status: "cancelled", phase: "held", lines: [{ payee: "Mike Her", amount: 250 }], total_amount: 500 },
  ];
  it("totals: Held / Ready from the database phase; Needs review has no amount; cancelled never counts", () => {
    const s = summarizePayouts(payouts);
    expect(s.held).toEqual({ count: 1, total: 500, byPayee: { "Mike Her": 250, "Jose Aranda": 250 } });
    expect(s.ready.count).toBe(2);
    expect(s.ready.total).toBe(800);
    expect(s.ready.byPayee).toEqual({ "Mike Her": 400, "Jose Aranda": 400 });
    expect(s.paid).toEqual({ count: 0, total: 0, byPayee: {} });
    expect(s.needsReview.count).toBe(1);
    expect(s.cancelReview).toEqual({ count: 1, total: 500 });
  });
  it("groups", () => {
    const g = groupPayouts(payouts);
    expect(g.held.map((p) => p.id)).toEqual(["1"]);
    expect(g.ready.map((p) => p.id)).toEqual(["2", "3"]);
    expect(g.needsReview.map((p) => p.id)).toEqual(["4"]);
    expect(g.cancelReview.map((p) => p.id)).toEqual(["5"]);
  });
  it("outside-company states move forward / back in the decided order", () => {
    expect(COMPANY_STATES.map((s) => s.label)).toEqual(["Needs terms", "Requested", "Invoice received", "Ready to pay", "Paid"]);
    expect(nextCompanyState("needs_terms")).toBe("requested");
    expect(nextCompanyState("paid")).toBeNull();
    expect(previousCompanyState("needs_terms")).toBeNull();
    expect(previousCompanyState("paid")).toBe("ready_to_pay");
    expect(companyStateLabel("invoice_received")).toBe("Invoice received");
  });
  it('"as per agreement" (or no fee type) shows the ask prompt; a specific amount does not', () => {
    expect(needsTermsPrompt({ state: "needs_terms", lead_fee_type: "per_contract" })).toBe(true);
    expect(needsTermsPrompt({ state: "needs_terms", lead_fee_type: null })).toBe(true);
    expect(needsTermsPrompt({ state: "needs_terms", lead_fee_type: "other" })).toBe(false);
    expect(needsTermsPrompt({ state: "requested", lead_fee_type: "per_contract" })).toBe(false);
    expect(COMPANY_TERMS_PROMPT).toBe("Ask the company how much we owe and when; please send the invoice.");
  });
  it("labels", () => {
    expect(feeStateLabel("waiting_for_rate")).toBe("Waiting for rate");
    expect(flagReasonLabel("left_before_day_8")).toMatch(/Left before/);
    expect(ruleLabel({ amount_rule: "outside_fee", outside_company: "APFM" })).toBe("Outside company: APFM");
    expect(ruleLabel({ amount_rule: "no_outside_fee" })).toBe("No outside company");
    expect(snapshotSourceLabel({ source: "Self" })).toBe("Self-generated");
    expect(snapshotSourceLabel({ source: "other", source_other: "Acme" })).toBe("Other: Acme");
    expect(snapshotSourceLabel({ source: null })).toBeNull();
    expect(needsReviewReason({ source: null })).toBe("Source is blank");
    expect(needsReviewReason({ source: null, using_agent: true })).toMatch(/blank/);
    expect(needsReviewReason({ source: "MasterCare", using_agent: true })).toMatch(/conflicts/);
    expect(needsReviewReason({ source: "referral" })).toMatch(/\(legacy\) referral is not one of the decided sources/);
    expect(daysLabel(0)).toBe("today");
    expect(daysLabel(1)).toBe("1 day");
    expect(daysLabel(5)).toBe("5 days");
    expect(agingLabel(3)).toBe("3 days in this state");
    expect(PAID_OUTSIDE_NOTE).toBe("paid outside the CRM, no payment record");
  });
});
