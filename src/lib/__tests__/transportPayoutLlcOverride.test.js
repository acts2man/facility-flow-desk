import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// Transportation payouts follow staff.payout_llc_override (owner decision
// 2026-11-05: Jim is paid by Golden Legacy, LLC-0004, everywhere he is paid).
// Structural assertions over the migration — the suite has no Postgres. The
// behaviour itself was run on live inside a rolled-back transaction:
// supabase/tests/transportation_rides/11_llc_override_rollback_test.sql.

const SQL = fs.readFileSync(
  path.join(process.cwd(), "supabase/migrations/20261105160000_transport_payout_llc_override.sql"), "utf8");
const code = SQL.replace(/^\s*--.*$/gm, "");
const fn = (name) => {
  const start = code.indexOf(`create or replace function public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const end = code.indexOf("$function$;", start);
  return code.slice(start, end);
};

describe("transport payout paying LLC", () => {
  it("has ONE override rule: transport_ride_paying_llc goes through payout_paying_llc", () => {
    const body = fn("transport_ride_paying_llc");
    expect(body).toMatch(/public\.payout_paying_llc\(/);
    expect(body).not.toMatch(/payout_llc_override/);
    expect(code).not.toMatch(/payout_llc_override/); // no second definition anywhere in this migration
  });

  it("record_transport_payout checks the PAYING LLC, not the ride's own LLC", () => {
    const body = fn("record_transport_payout");
    expect(body).toMatch(/transport_ride_paying_llc\(r\.vendor_id, r\.resident_id, r\.appointment_date, r\.llc_id\) is distinct from p_llc_id/);
    expect(body).not.toMatch(/or r\.llc_id is distinct from p_llc_id/);
  });

  it("the cost stays on the ride's own home (home looked up in the ride's LLC)", () => {
    for (const name of ["record_transport_payout", "transport_payout_allocations"]) {
      const body = fn(name);
      expect(body).toMatch(/transport_ride_facility\(r\.resident_id, r\.appointment_date, r\.llc_id\)/);
      expect(body).not.toMatch(/transport_ride_facility\([^)]*p_llc_id\)/);
    }
  });

  it("keeps the double-payment protections", () => {
    const body = fn("record_transport_payout");
    expect(body).toMatch(/r\.payout_status is distinct from 'unpaid'/);
    expect(body).toMatch(/for update/);
    expect(body).toMatch(/set_config\('app\.transport_payout_link', 'on', true\)/);
    expect(body).toMatch(/pg_advisory_xact_lock/);
  });

  it("a voided override payout can be restored, old payouts restore as before", () => {
    const body = fn("tg_contractor_payment_transport_guard");
    expect(body).toMatch(/r\.llc_id = new\.llc_id\s+or public\.transport_ride_paying_llc\(/);
  });

  it("the screen helper is payroll-tier only and has no anon grant", () => {
    expect(fn("transport_payout_rides")).toMatch(/public\.can_run_payout\(\)/);
    expect(SQL).toMatch(/revoke all on function public\.transport_payout_rides\(uuid\[\]\) from public, anon;/);
    expect(SQL).toMatch(/revoke all on function public\.transport_ride_paying_llc\(uuid, uuid, date, text\) from public, anon, authenticated;/);
  });
});
