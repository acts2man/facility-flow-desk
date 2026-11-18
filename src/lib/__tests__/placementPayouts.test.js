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
} from "@/lib/placementPayouts";
import { canAccess, canViewPayRates } from "@/lib/permissions";
import { buildNavGroups, ALL_NAV_ITEMS } from "@/lib/navConfig";

const root = process.cwd();
const read = (p) => readFileSync(join(root, p), "utf8");
const MIG_NAME = "20261118042615_placement_payouts_phase_a.sql";
const MIG = read(`supabase/migrations/${MIG_NAME}`);
// SQL without comments (so a word in a comment cannot satisfy or break a check).
const SQL = MIG.replace(/--[^\n]*/g, "");

const sqlBody = (name) => {
  const i = SQL.indexOf(`function public.${name}(`);
  expect(i, `function ${name}`).toBeGreaterThan(-1);
  const end = SQL.indexOf("$fn$;", SQL.indexOf("$fn$", i + 1) + 1);
  return SQL.slice(i, end > 0 ? end : i + 4000);
};

describe("the SQL rule matches the lead card's source lists", () => {
  const rule = sqlBody("placement_payout_rule");
  const lists = [...rule.matchAll(/array\[([^\]]*)\]/g)].map((m) =>
    [...m[1].matchAll(/'((?:[^']|'')*)'/g)].map((x) => x[1].replace(/''/g, "'")));

  it("no-fee list = MasterCare, Self-generated, Call/Walk-in", () => {
    expect(new Set(lists[0])).toEqual(new Set(NO_FEE_SOURCES));
    expect(lists[0].sort()).toEqual(["MasterCare", "Self", "walk_in"]);
  });
  it("outside-company list = every outside source incl. Care First and Other", () => {
    expect(new Set(lists[1])).toEqual(new Set(OUTSIDE_COMPANY_SOURCES));
    expect(lists[1]).toContain("Care First");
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
    expect(PLACEMENT_PAYEES).toEqual(["Mike Her", "Jose Aranda"]);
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
  it("exists, is versioned, and sorts after the migrations it builds on (it need not be the repository's last)", () => {
    // A later feature's migration will always sort after this one, so "is it last?" is not a property of this file.
    // What matters is that it carries a 14-digit version and comes after everything it depends on.
    const names = readdirSync(join(root, "supabase", "migrations")).filter((n) => n.endsWith(".sql")).sort();
    expect(names).toContain(MIG_NAME);
    expect(/^\d{14}_/.test(MIG_NAME)).toBe(true);
    for (const prev of names.filter((n) => /_(placement|transport)_/.test(n) && n !== MIG_NAME)) {
      expect(names.indexOf(MIG_NAME), `${MIG_NAME} must sort after ${prev}`).toBeGreaterThan(names.indexOf(prev));
    }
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
    expect(api).not.toMatch(/contractor_payment|check_register|vendor|record_payment|record_contractor/i);
    const names = [...api.matchAll(/call\("([a-z_]+)"/g)].map((m) => m[1]).sort();
    expect(names).toEqual(["placement_company_item_set_state", "placement_company_terms_save", "placement_fee_mark_paid",
      "placement_fee_reprice", "placement_fee_unmark_paid", "placement_payout_confirm_cancelled", "placement_payout_overview",
      "placement_payout_recheck", "placement_payout_restore"].sort());
    for (const n of names) expect(SQL).toContain(`function public.${n}(`);
  });
  it("the page never imports the payment code or base44 entities", () => {
    expect(page).not.toMatch(/base44|supabase\b.*\.from\(|RecordTransportPayout|record_transport_payout|Record Payment/);
    expect(page).not.toMatch(/\.rpc\(/); // all calls go through placementPayoutsApi
  });
  it("Mike and Jose have no Paid button in Phase A", () => {
    expect(page).not.toMatch(/Mark paid[^<]*Mike|Mike[^<]*Mark paid/);
    expect(page).toMatch(/Recorded in Phase B/);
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
