import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../..");
const mig = fs.readFileSync(path.join(root, "supabase/migrations/20270103190500_view_as_payout_pages.sql"), "utf8");
const auth = fs.readFileSync(path.join(root, "src/lib/AuthContext.jsx"), "utf8");

describe("View As shows the viewed login's payroll grants", () => {
  it("payout_pages_for answers only to a caller who may impersonate, and not to anon", () => {
    expect(mig).toMatch(/security definer/);
    expect(mig).toMatch(/set search_path = public, pg_temp/);
    expect(mig).toMatch(/not coalesce\(public\._can_impersonate\(\), false\) then '\{\}'::text\[\]/);
    expect(mig).toMatch(/revoke all on function public\.payout_pages_for\(uuid\) from public, anon/);
  });
  it("reads the same two grant tables as my_payout_pages", () => {
    expect(mig).toMatch(/public\.payout_page_grant/);
    expect(mig).toMatch(/public\.payroll_full_grant/);
  });
  it("AuthContext adds the viewed login's grants to the View As tab access", () => {
    expect(auth).toMatch(/rpc\("payout_pages_for", \{ p_user: vid \}\)/);
    expect(auth).toMatch(/\[\.\.\.viewAsTabAccess, \.\.\.viewAsPayoutPageGrants\.map\(payoutPageToken\)\]/);
  });
  it("rates still follow the real login only", () => {
    expect(auth).toMatch(/const fullPayrollGrant = !isImpersonating && payoutPageGrants\.includes\("payroll"\)/);
  });
});
