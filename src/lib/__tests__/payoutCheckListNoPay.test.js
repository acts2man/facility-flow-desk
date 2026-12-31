// The checks-to-cut list (send-payout-check-list) shows the accountant WHO, the
// CHECK AMOUNT and WHICH LLC writes the check, and nothing about pay: no daily
// rate, no days, no gross, no deduction, no adjustment (owner rule 2026-12-30).
// It goes out at 11 AM Pacific on the Wednesday of payout week.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { checkNote, sendDateFor, laHour } from "../../../supabase/functions/_shared/payoutCheckListRules.ts";

const root = path.resolve(__dirname, "../../..");
const fn = fs.readFileSync(path.join(root, "supabase/functions/send-payout-check-list/index.ts"), "utf8");
const dialog = fs.readFileSync(path.join(root, "src/components/payroll/SendPayoutCheckListDialog.jsx"), "utf8");
const config = fs.readFileSync(path.join(root, "supabase/config.toml"), "utf8");

describe("no pay detail reaches the accountant", () => {
  it("CSV header has only the check amount, no rate / gross / deduction / days", () => {
    const header = fn.match(/const CSV_HEADER = \[([\s\S]*?)\];/)[1];
    expect(header).toMatch(/Check Amount/);
    expect(header).toMatch(/Write check from \(LLC\)/);
    expect(header).not.toMatch(/gross|deduction|rate|days|adjust/i);
  });
  it("the database note (which carries gross and advance figures) is never written", () => {
    expect(fn).not.toMatch(/r\.note/);
    expect(fn).not.toMatch(/Number\(r\.gross\)/);
    expect(fn).not.toMatch(/Number\(r\.deduction\)/);
  });
  it("checkNote keeps only the paperclip line", () => {
    expect(checkNote({ checks_for_worker: 1, check_index: 1 })).toBe("");
    const n = checkNote({ checks_for_worker: 2, check_index: 1, other_llcs: "Vita Bella Elderly Care" });
    expect(n).toBe("PAPERCLIP: check 1 of 2 (also Vita Bella Elderly Care).");
    expect(n).not.toMatch(/\d+\.\d{2}/);
  });
  it("email, results and dialog carry no gross total", () => {
    expect(fn).not.toMatch(/gross total/i);
    const results = fn.match(/results\.push\(\{[\s\S]*?\}\);/g).join("\n");
    expect(results).not.toMatch(/total_gross|rate|gross:/);
    expect(dialog).not.toMatch(/total_gross|gross/i);
  });
  it("the preview is read only for counts of unapproved days", () => {
    const block = fn.slice(fn.indexOf('rpc("get_period_payout_preview"'), fn.indexOf("us_federal_banking_holiday_name"));
    expect(block).toMatch(/unconfirmed_days/);
    expect(block).not.toMatch(/\brate\b|gross|net_payout/);
  });
});

describe("Wednesday 11 AM schedule", () => {
  it.each([
    ["2026-12-31", "2026-12-30"], // Thu (1/1 holiday) -> Wed same week
    ["2027-01-15", "2027-01-13"],
    ["2027-01-29", "2027-01-27"],
    ["2027-02-12", "2027-02-10"],
    ["2027-02-26", "2027-02-24"],
    ["2027-03-01", "2027-02-26"], // Mon payout -> Fri before
    ["2027-03-03", "2027-03-02"], // Wed payout -> Tue before
  ])("payout %s sends on %s", (pay, send) => {
    expect(sendDateFor(pay)).toBe(send);
  });
  it("11 AM Pacific is one of the two UTC cron hours in winter and summer", () => {
    expect(laHour(new Date("2026-12-30T19:00:30Z"))).toBe(11);
    expect(laHour(new Date("2026-12-30T18:00:30Z"))).toBe(10);
    expect(laHour(new Date("2027-07-07T18:00:30Z"))).toBe(11);
  });
  it("the function is declared with JWT verification on", () => {
    expect(config).toMatch(/\[functions\.send-payout-check-list\]\s*\nverify_jwt = true/);
  });
});

describe("memo line", () => {
  it("the email tells the accountant the exact memo line", () => {
    const src = fn;
    expect(src).toContain("Write this on the memo line of every check: <b>${esc(memo)}</b>");
  });
  it("the memo format is Pay period MM/DD/YY-MM/DD/YY", () => {
    const sql = fs.readFileSync(path.join(root, "supabase/migrations/20260911050404_payout_check_list.sql"), "utf8");
    expect(sql).toMatch(/Pay period MM\/DD\/YY-MM\/DD\/YY/);
  });
});

describe("a second list replaces the first", () => {
  it("says so in the email and subject", () => {
    expect(fn).toContain("This list REPLACES the one sent");
    expect(fn).toContain('subject = "[UPDATED] " + subject;');
    expect(fn).toMatch(/eq\("sent_to_self", false\)\.eq\("sandbox", false\)/);
  });
});
