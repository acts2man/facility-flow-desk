// PR A (Troy 2026-12-03): the overseer uses the staff PCP & Transportation tab; money stays hidden by the ONE flag the staff
// tab already uses (canManageTransportation), and the database guard is pinned. Source-text pins, like the other overseer tests.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
const root = join(__dirname, "..", "..", "..");
const src = (p) => readFileSync(join(root, p), "utf8");
const tab = src("src/components/residents/TransportationTab.jsx");
const mig = readdirSync(join(root, "supabase/migrations")).find((f) => /overseer_ride_money_guard/.test(f));

describe("staff transportation tab, overseer view", () => {
  it("money display hangs off canManageTransportation only", () => {
    expect(tab).toMatch(/const canSeeMoney = canManageTransportation;/);
    for (const needle of ["canSeeMoney && appt.driver_id && appt.ride_total", "canSeeMoney && appt.who_pays", "canSeeMoney && appt.driver_id && PAYOUT_STATUS_BADGE",
      "canSeeMoney && ridesNeedingPayer", "canSeeMoney && canEditRates", "showMoney={canSeeMoney}", "ride={canSeeMoney ? payerRide : null}"]) {
      expect(tab, needle).toContain(needle);
    }
    expect(tab).toContain("if (!canSeeMoney) delete ridePayload.override_total");
  });
  it("the overseer may add and edit but not delete or set a payer", () => {
    expect(tab).toContain("const canEditAppointments = canManageTransportation || isOverseer;");
    expect(tab).toMatch(/canEditAppointments && \(\s*<AddAppointmentButton/);
    expect(tab).toMatch(/canSeeMoney && \(\s*<Button variant="ghost" size="icon" className="h-7 w-7 text-destructive"/);
  });
  it("the pop-up is untouched: the tab still uses the shared AddAppointmentButton", () => {
    expect(tab).toContain('import AddAppointmentButton from "@/components/transportation/AddAppointmentButton"');
  });
});

describe("migration: overseer ride money guard", () => {
  const sql = src(`supabase/migrations/${mig}`);
  it("is stamped after 20261204011000 and the trigger name sorts before before_write", () => {
    expect(mig.slice(0, 14) > "20261204011000").toBe(true);
    expect("trg_transport_ride_00_overseer_money_guard" < "trg_transport_ride_before_write").toBe(true);
    expect(sql).toContain("create trigger trg_transport_ride_00_overseer_money_guard");
    expect(sql).toContain("public.overseer_lock_applies()");
  });
  it("names exactly the seven money columns", () => {
    for (const c of ["who_pays", "resident_pay_method", "override_total", "vendor_id", "llc_id", "pni_transaction_id", "contractor_payment_id"]) expect(sql).toContain(`new.${c}`);
    for (const c of ["driver_id", "driver_other_rate", "total_hours", "extra_mileage_amount", "wheelchair", "calculated_total", "rate_snapshot"]) expect(sql).not.toMatch(new RegExp(`new\\.${c}\\s+is`));
  });
});
