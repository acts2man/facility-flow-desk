import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { transportPayoutPeriod, buildPayoutPreview, payoutCategorySplit, ridePayingLlc, ridePayAmount } from "../transportPayouts";
import { overrideMap, overrideExplanation, llcNamer } from "../paymentDecisions";

// Same cases as supabase/tests/transportation_rides/04_phase4_payouts.sql, so
// the page and public.transport_payout_period() agree.
describe("transportPayoutPeriod (mirrors transport_payout_period)", () => {
  it("1st-15th: opens the 16th, paid the 20th", () => {
    expect(transportPayoutPeriod("2026-10-15")).toEqual(
      { period_start: "2026-10-01", period_end: "2026-10-15", available_on: "2026-10-16", pay_on: "2026-10-20" });
    expect(transportPayoutPeriod("2026-10-01").period_end).toBe("2026-10-15");
  });
  it("16th-end: opens the 1st, paid the 5th of next month", () => {
    expect(transportPayoutPeriod("2026-10-16")).toEqual(
      { period_start: "2026-10-16", period_end: "2026-10-31", available_on: "2026-11-01", pay_on: "2026-11-05" });
    expect(transportPayoutPeriod("2028-02-29")).toEqual(
      { period_start: "2028-02-16", period_end: "2028-02-29", available_on: "2028-03-01", pay_on: "2028-03-05" });
    expect(transportPayoutPeriod("2026-12-31")).toEqual(
      { period_start: "2026-12-16", period_end: "2026-12-31", available_on: "2027-01-01", pay_on: "2027-01-05" });
    expect(transportPayoutPeriod("2026-04-30").period_end).toBe("2026-04-30");
  });
  it("bad input → null", () => {
    expect(transportPayoutPeriod("")).toBeNull();
    expect(transportPayoutPeriod(null)).toBeNull();
  });
});

const ride = (id, date, extra = {}) => ({
  id, appointment_date: date, driver_id: "d-gina", vendor_id: "v-gina", llc_id: "LLC-0002",
  who_pays: "llc", payout_status: "unpaid", ride_total: 100, status: "scheduled", ...extra,
});

describe("buildPayoutPreview (plain due-now list)", () => {
  const name = () => "Gina Walker";
  it("groups every ride dated today or earlier by LLC and driver, whatever its pay period; later rides go to upcoming", () => {
    const rides = [
      ride("a", "2026-10-02"),
      ride("b", "2026-10-14", { who_pays: "resident_rp", resident_pay_method: "backbill", ride_total: 150 }),
      ride("c", "2026-10-05", { llc_id: "LLC-0001" }),
      ride("d", "2026-10-16"), // a different pay period, still due today
      ride("e", "2026-10-20", { ride_total: 40 }), // dated after today -> upcoming
    ];
    const p = buildPayoutPreview(rides, "2026-10-16", name);
    expect(p).not.toHaveProperty("periods");
    expect(p.unpaid_total).toBe(450);
    expect(p.llcs.map(l => [l.llc_id, l.unpaid_total])).toEqual([["LLC-0001", 100], ["LLC-0002", 350]]);
    expect(p.llcs[1].drivers).toHaveLength(1);
    expect(p.llcs[1].drivers[0].unpaid.map(r => r.id)).toEqual(["a", "b", "d"]);
    expect(p.upcoming).toEqual({ count: 1, total: 40 });
  });
  it("a ride dated today shows right away, even before its pay period would open", () => {
    const p = buildPayoutPreview([ride("n", "2026-11-11", { ride_total: 140 })], "2026-11-11", name);
    expect(p.upcoming).toEqual({ count: 0, total: 0 });
    expect(p.unpaid_total).toBe(140);
    expect(p.llcs[0].drivers[0].unpaid.map(r => r.id)).toEqual(["n"]);
  });
  it("a ride dated tomorrow goes to upcoming only", () => {
    const p = buildPayoutPreview([ride("t", "2026-11-12", { ride_total: 90 })], "2026-11-11", name);
    expect(p.llcs).toHaveLength(0);
    expect(p.unpaid_total).toBe(0);
    expect(p.upcoming).toEqual({ count: 1, total: 90 });
  });
  it("paid rides never appear on the due list: only unpaid rides are listed, in any company or driver", () => {
    const p = buildPayoutPreview([
      ride("p1", "2026-10-03", { payout_status: "paid" }),
      ride("p2", "2026-10-20", { payout_status: "paid" }),
      ride("u1", "2026-10-04"),
    ], "2026-10-10", name);
    expect(p.upcoming).toEqual({ count: 0, total: 0 });
    const drv = p.llcs[0].drivers[0];
    expect(drv.unpaid.map(r => r.id)).toEqual(["u1"]);
    expect(drv).not.toHaveProperty("paid");
    expect(drv).not.toHaveProperty("paid_total");
    expect(p.llcs[0]).toMatchObject({ unpaid_total: 100 });
    expect(p.llcs[0]).not.toHaveProperty("paid_total");
    expect(p.unpaid_total).toBe(100);
  });
  it("a company or driver with nothing unpaid is hidden completely (no '$200 paid' card with nothing left to pay)", () => {
    const rides = [
      // LLC-0001: only paid rides -> no company card at all
      ride("a", "2026-10-02", { llc_id: "LLC-0001", payout_status: "paid", ride_total: 200 }),
      // LLC-0002: one driver paid, another owed -> only the owed driver shows
      ride("b", "2026-10-03", { driver_id: "d-paid-up", vendor_id: "v-paid-up", payout_status: "paid" }),
      ride("c", "2026-10-04", { driver_id: "d-owed", vendor_id: "v-owed" }),
    ];
    const p = buildPayoutPreview(rides, "2026-10-20", (r) => r.driver_id);
    expect(p.llcs.map((l) => l.llc_id)).toEqual(["LLC-0002"]);
    expect(p.llcs[0].drivers.map((d) => d.driver_id)).toEqual(["d-owed"]);
    expect(p.unpaid_total).toBe(100);
  });
  it("when everything is paid the list is empty (nothing to pay), not a card of paid rides", () => {
    const p = buildPayoutPreview([ride("a", "2026-10-02", { payout_status: "paid" }), ride("b", "2026-10-03", { payout_status: "paid" })], "2026-10-20", name);
    expect(p.llcs).toEqual([]);
    expect(p.unpaid_total).toBe(0);
  });
  it("unpaid rides of ANY age still show; rides dated later still go to the gray 'upcoming' line", () => {
    const p = buildPayoutPreview([
      ride("old", "2025-01-15"),                // a very old unpaid ride
      ride("now", "2026-10-20"),
      ride("later", "2026-10-25", { ride_total: 40 }),
    ], "2026-10-20", name);
    expect(p.llcs[0].drivers[0].unpaid.map((r) => r.id)).toEqual(["old", "now"]);
    expect(p.unpaid_total).toBe(200);
    expect(p.upcoming).toEqual({ count: 1, total: 40 });
  });
  it("excluded and no-payer rides never reach the payout list; no-payer rides are reported apart", () => {
    const rides = [
      ride("x", "2026-10-02", { payout_status: "excluded", who_pays: "motivecare" }),
      ride("y", "2026-10-03", { payout_status: "payer_not_set", who_pays: null }),
      ride("z", "2026-10-04", { payout_status: "paid" }),
    ];
    const p = buildPayoutPreview(rides, "2026-10-20", name);
    expect(p.payerNotSet.map(r => r.id)).toEqual(["y"]);
    expect(p.llcs).toEqual([]);
    expect(p.unpaid_total).toBe(0);
  });
  it("splits 240 (LLC absorbs) from 960 (backbilled)", () => {
    expect(payoutCategorySplit([ride("a", "2026-10-02"), ride("b", "2026-10-02", { who_pays: "resident_rp", ride_total: 75.5 })]))
      .toEqual({ llc: 100, backbill: 75.5 });
  });
});

// ── Paying-company override (migration 20261117002022) ───────────────────────
// Timoci Nakalevu (Jim): staff.payout_llc_override = LLC-0004. His rides are PAID
// from LLC-0004 whichever home the resident lives in; each ride's llc_id stays
// the resident's company (the cost company), exactly like his payroll.
describe("paying company (staff.payout_llc_override)", () => {
  const overrides = overrideMap([{ id: "staff-jim", payout_llc_override: "LLC-0004" }, { id: "staff-x", payout_llc_override: null }]);
  const staffByVendor = { "v-jim": "staff-jim", "v-x": "staff-x" };
  const jim = (id, date, llc, extra = {}) => ride(id, date, { driver_id: "d-jim", vendor_id: "v-jim", llc_id: llc, ...extra });

  it("ridePayingLlc: override wins; no staff link / no override / no maps keep the ride company", () => {
    expect(ridePayingLlc({ vendor_id: "v-jim", llc_id: "LLC-0012" }, overrides, staffByVendor)).toBe("LLC-0004");
    expect(ridePayingLlc({ vendor_id: "v-jim", llc_id: null }, overrides, staffByVendor)).toBe("LLC-0004");
    expect(ridePayingLlc({ vendor_id: "v-gina", llc_id: "LLC-0002" }, overrides, staffByVendor)).toBe("LLC-0002");
    expect(ridePayingLlc({ vendor_id: "v-x", llc_id: "LLC-0002" }, overrides, staffByVendor)).toBe("LLC-0002");
    expect(ridePayingLlc({ vendor_id: "v-jim", llc_id: "LLC-0012" }, new Map(), staffByVendor)).toBe("LLC-0012");
    expect(ridePayingLlc({ vendor_id: "v-jim", llc_id: "LLC-0012" }, null, null)).toBe("LLC-0012");
    expect(ridePayingLlc({ vendor_id: "v-jim", llc_id: "LLC-0012" }, overrideMap([{ id: "staff-jim", payout_llc_override: "  " }]), staffByVendor)).toBe("LLC-0012");
  });

  it("groups an override driver's rides under the PAYING company, one group across homes; rides keep their own llc_id", () => {
    const rides = [
      jim("a", "2026-10-02", "LLC-0012"),
      jim("b", "2026-10-03", "LLC-0003", { who_pays: "resident_rp", resident_pay_method: "backbill" }),
      ride("c", "2026-10-04", { llc_id: "LLC-0002" }), // Gina, no override
    ];
    const p = buildPayoutPreview(rides, "2026-10-20", () => "Timoci", (r) => ridePayingLlc(r, overrides, staffByVendor));
    const llcs = p.llcs;
    expect(llcs.map((l) => [l.llc_id, l.unpaid_total])).toEqual([["LLC-0002", 100], ["LLC-0004", 200]]);
    const jimGroup = llcs.find((l) => l.llc_id === "LLC-0004").drivers[0];
    expect(jimGroup.unpaid.map((r) => [r.id, r.llc_id])).toEqual([["a", "LLC-0012"], ["b", "LLC-0003"]]);
  });

  it("TIMOCI: his 7 real unpaid rides ($455, 3 companies, Oct 19 - Nov 2) are ONE group under LLC-0004 and ONE payment", () => {
    const rides = [
      ["a", "2026-10-19", "LLC-0012"], ["b", "2026-10-19", "LLC-0003"], ["c", "2026-10-23", "LLC-0012"],
      ["d", "2026-10-27", "LLC-0012"], ["e", "2026-10-27", "LLC-0007"], ["f", "2026-10-28", "LLC-0007"],
      ["g", "2026-11-02", "LLC-0012"],
    ].map(([id, date, llc]) => jim(id, date, llc, { ride_total: 65 }));
    const p = buildPayoutPreview(rides, "2026-11-17", () => "Timoci", (r) => ridePayingLlc(r, overrides, staffByVendor));
    expect(p.llcs).toHaveLength(1);
    expect(p.llcs[0]).toMatchObject({ llc_id: "LLC-0004", unpaid_total: 455 });
    expect(p.llcs[0].drivers).toHaveLength(1);
    expect(p.llcs[0].drivers[0].unpaid).toHaveLength(7);
    expect(p.llcs[0].drivers[0].unpaid_total).toBe(455);
    expect(p.unpaid_total).toBe(455);
    expect(p.upcoming).toEqual({ count: 0, total: 0 });
  });

  it("without a payingLlcOf function the grouping is the old one (ride company)", () => {
    const p = buildPayoutPreview([jim("a", "2026-10-02", "LLC-0012")], "2026-10-20", () => "Timoci");
    expect(p.llcs.map((l) => l.llc_id)).toEqual(["LLC-0012"]);
  });

  it("the sentence under the driver is overrideExplanation()", () => {
    const names = llcNamer([{ llc_id: "LLC-0004", name: "Diana Garcia (Sole Proprietor)", dba_name: "Golden Legacy" }]);
    const text = overrideExplanation({ workerName: "Timoci Nakalevu", overrideLlcId: "LLC-0004", llcLabelFor: names });
    expect(text).toMatch(/^Timoci Nakalevu is always paid by .*, whichever home the work was at\.$/);
    expect(overrideExplanation({ workerName: "Gina", overrideLlcId: null })).toBeNull();
  });
});

describe("paying-company migration contract", () => {
  const dir = path.resolve(__dirname, "../../../supabase/migrations");
  const file = fs.readdirSync(dir).find((f) => f.endsWith("_transport_payout_paying_llc_override.sql"));
  const sql = file ? fs.readFileSync(path.join(dir, file), "utf8") : "";
  it("exists, with a version later than the previous latest migration", () => {
    expect(file).toBeTruthy();
    expect(file.slice(0, 14) > "20261116235043").toBe(true);
  });
  it("defines transport_ride_paying_llc as STABLE and uses it in the payout, allocations and restore paths", () => {
    expect(sql).toMatch(/create or replace function public\.transport_ride_paying_llc\(p_vendor_id uuid, p_ride_llc text\)[\s\S]*?language sql stable/);
    expect(sql.match(/transport_ride_paying_llc\(/g).length).toBeGreaterThanOrEqual(6);
    expect(sql).toMatch(/transport_ride_paying_llc\(r\.vendor_id, r\.llc_id\) is distinct from p_llc_id/);
    expect(sql).toMatch(/transport_ride_paying_llc\(r\.vendor_id, r\.llc_id\) = new\.llc_id/);
  });
  it("the page's lookup is a SECURITY DEFINER function gated like transport_payee_names, not a table read", () => {
    expect(sql).toMatch(/create or replace function public\.transport_driver_pay_info\(p_vendor_ids uuid\[\]\)[\s\S]*?security definer/);
    expect(sql).toMatch(/can_run_payout\(\) or public\.has_finance_access\(\)[\s\S]*?errcode = '42501'/);
    expect(sql).toMatch(/revoke all on function public\.transport_driver_pay_info\(uuid\[\]\) from public, anon/);
    expect(sql).toMatch(/grant execute on function public\.transport_driver_pay_info\(uuid\[\]\) to authenticated/);
  });
  it("the page no longer reads the vendor or staff tables directly", () => {
    const api = fs.readFileSync(path.resolve(__dirname, "../transportPayoutsApi.js"), "utf8");
    const page = fs.readFileSync(path.resolve(__dirname, "../../pages/TransportationPayouts.jsx"), "utf8");
    expect(api).not.toMatch(/\.from\(["'](vendor|staff)["']\)/);
    expect(page).not.toMatch(/getStaffOverrides|\.from\(["'](vendor|staff)["']\)/);
  });
  it("cost lines use the ride's own company, the bank stays the paying company's", () => {
    expect(sql).toMatch(/transport_ride_facility\(r\.resident_id, r\.appointment_date, r\.llc_id\)/);
    expect(sql).not.toMatch(/transport_ride_facility\([^)]*p_llc_id\)/);
    expect(sql).toMatch(/bank_account where id = v_bank_id and llc_id = p_llc_id/);
    expect(sql).toMatch(/v_header_cat, v_total, p_pay_date/);
  });
  it("does not rewrite rows, loosen the paid-state snapshot or apply itself", () => {
    expect(sql).not.toMatch(/\bupdate\s+public\.(resident_transportation|contractor_payment|check_register)\s+set\s+llc_id/i);
    expect(sql).not.toMatch(/create or replace function public\.transport_ride_paid_state/);
    expect(sql).not.toMatch(/apply_migration/);
  });
});

describe("payout history migration contract (the Paid tab)", () => {
  const dir = path.resolve(__dirname, "../../../supabase/migrations");
  const names = fs.readdirSync(dir).sort();
  const file = names.find((f) => f.endsWith("_transport_payout_history.sql"));
  const sql = file ? fs.readFileSync(path.join(dir, file), "utf8") : "";
  it("exists and sorts after the transportation migrations it builds on (it need not be the repository's last migration)", () => {
    expect(file).toBeTruthy();
    // Only migrations stamped on or before this one's own day can be what it builds on; later transportation migrations legitimately sort after it.
    const predecessors = names.filter((f) => /_transport/.test(f) && f !== file && f.slice(0, 8) <= file.slice(0, 8));
    expect(predecessors.length).toBeGreaterThan(0);
    for (const prev of predecessors) expect(names.indexOf(file), `${file} must sort after ${prev}`).toBeGreaterThan(names.indexOf(prev));
    expect(names.indexOf(file)).toBeGreaterThan(names.indexOf(names.find((f) => f.endsWith("_transport_payout_paying_llc_override.sql"))));
  });
  it("is a SECURITY DEFINER read gated like transport_driver_pay_info (payout tier OR finance, 42501, no anon)", () => {
    expect(sql).toMatch(/create or replace function public\.transport_payout_history\(p_limit int default 300\)[\s\S]*?language plpgsql stable security definer/);
    expect(sql).toMatch(/not \(public\.can_run_payout\(\) or public\.has_finance_access\(\)\)[\s\S]*?errcode = '42501'/);
    expect(sql).toMatch(/revoke all on function public\.transport_payout_history\(int\) from public, anon/);
    expect(sql).toMatch(/grant execute on function public\.transport_payout_history\(int\) to authenticated/);
  });
  it("reads the payout's own saved snapshot and the vendor name, and writes nothing", () => {
    expect(sql).toMatch(/jsonb_each\(cp\.transport_ride_snapshot\)/);
    expect(sql).toMatch(/nullif\(btrim\(v\.display_name\), ''\)/);
    expect(sql).not.toMatch(/\b(insert\s+into|update\s+public\.|delete\s+from|create\s+trigger|alter\s+table|drop\s+)/i);
    expect(sql).not.toMatch(/apply_migration/);
  });
});

describe("ridePayAmount (driver pay, not the resident charge)", () => {
  it("uses payout_amount, falling back to ride_total", () => {
    expect(ridePayAmount({ ride_total: 150, payout_amount: 50 })).toBe(50);
    expect(ridePayAmount({ ride_total: 150 })).toBe(150);
    expect(ridePayAmount({ ride_total: 150, payout_amount: 0 })).toBe(0);
  });
});

describe("card payouts", () => {
  it("offers a card method", async () => {
    const { PAYOUT_METHODS } = await import("../transportPayouts");
    expect(PAYOUT_METHODS.map((m) => m.value)).toContain("card");
  });
  it("needs exactly the last 4 digits", async () => {
    const { isCardLast4 } = await import("../transportPayouts");
    expect(isCardLast4("7400")).toBe(true);
    expect(isCardLast4(" 7400 ")).toBe(true);
    for (const bad of ["740", "74000", "74a0", "", null, undefined, "4111 1111 1111 7400"]) {
      expect(isCardLast4(bad)).toBe(false);
    }
  });
  it("migration keeps card payouts off the register and out of 1099", () => {
    const sql = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261215183000_transport_card_payout.sql"), "utf8");
    expect(sql).toMatch(/taxable_1099[\s\S]*not v_card/);
    expect(sql).toMatch(/\^\[0-9\]\{4\}\$/);
    expect(sql).toMatch(/revoke all on function public\.record_transport_payout/i);
  });
});

describe("correctionChanges (Correct this payout)", () => {
  it("keeps only valid amounts that differ from what was paid", async () => {
    const { correctionChanges } = await import("../transportPayouts");
    const rides = [{ ride_id: "a", amount: 150 }, { ride_id: "b", amount: 50 }, { ride_id: "c", amount: 65 }];
    expect(correctionChanges(rides, { a: "50", b: "50.00", c: "" })).toEqual({ changes: { a: 50 }, invalid: [] });
    expect(correctionChanges(rides, { a: "0", b: "12.345", c: "abc" }).invalid).toEqual(["a", "b", "c"]);
    expect(correctionChanges(rides, { b: ".5" }).changes).toEqual({ b: 0.5 });
    expect(correctionChanges(rides, {}).changes).toEqual({});
  });
  it("migration: payroll seats only, reason, cleared / matched checks refused, flag-limited guards", () => {
    const sql = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261215190000_transport_correct_payout.sql"), "utf8");
    const fn = sql.slice(sql.indexOf("create or replace function public.correct_transport_payout"));
    expect(fn).toMatch(/if not public\.can_run_payout\(\) then/);
    expect(fn).toMatch(/length\(v_reason\) < 5/);
    expect(fn).toMatch(/v_cr\.status in \('cleared', 'void'\) or v_cr\.matched_bank_transaction_id is not null or v_cr\.matched_at is not null/);
    expect(fn).toMatch(/p_dry_run\s+boolean default true/);
    expect(fn).not.toMatch(/override_total\s*=|calculated_total\s*=/); // never the resident charge
    expect(sql).toMatch(/revoke all on function public\.correct_transport_payout\(uuid, jsonb, text, boolean\) from public, anon/);
    // the flag only ever relaxes the fields a correction changes
    expect((sql.match(/app\.transport_payout_correct/g) || []).length).toBe(9);
    expect(sql).toMatch(/correct_transport_payout changes only driver pay, never the resident charge/);
  });
});
