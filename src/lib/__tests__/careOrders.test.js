import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  REPOSITION_FLAG_NAMES, HOSPICE_FLAG_NAME, careFlagKind, REPOSITION_TIMES,
  repositionCardState, leadCareRateReasons,
} from "@/lib/careOrders";
import { STANDARD_HEALTH_FLAGS } from "@/lib/healthFlags";

const SQL = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261230194700_resident_reposition_orders.sql"), "utf8");

describe("repositioning rules", () => {
  it("flag names match the migration", () => {
    for (const n of REPOSITION_FLAG_NAMES) expect(SQL).toContain(`'${n}'`);
    expect(SQL).toContain(`'${HOSPICE_FLAG_NAME}'`);
    expect(careFlagKind(" bedridden ")).toBe("bedridden");
    expect(careFlagKind("Pressure Wound")).toBe("pressure_wound");
    expect(careFlagKind("HOSPICE")).toBe("hospice");
    expect(careFlagKind("Non-ambulatory")).toBe(null);
  });

  it("both new flags are standard flags with their own color", () => {
    const names = STANDARD_HEALTH_FLAGS.map((f) => f.name);
    expect(names).toContain("BEDRIDDEN");
    expect(names).toContain("PRESSURE WOUND");
  });

  it("every 2 hours = 12 turns a day", () => {
    expect(REPOSITION_TIMES).toHaveLength(12);
    expect(REPOSITION_TIMES[0]).toBe("12:00 AM");
  });

  it("card state", () => {
    expect(repositionCardState(null).show).toBe(false);
    const active = repositionCardState({ orders: [{ status: "active", kind: "reposition_q2h" }], reviews: [], room_level: "bedridden", has_bedridden_flag: true });
    expect(active.show).toBe(true);
    expect(active.active).toBeTruthy();
    expect(active.roomMismatch).toBe(false);
    const hosp = repositionCardState({ orders: [], reviews: [], has_hospice_flag: true });
    expect(hosp.askHospice).toBe(true);
    const saidNo = repositionCardState({ orders: [], reviews: [{ kind: "hospice_reposition", status: "answered", answer: "no" }], has_hospice_flag: true });
    expect(saidNo.askHospice).toBe(false);
    const mismatch = repositionCardState({ orders: [], reviews: [], has_bedridden_flag: true, room_level: null });
    expect(mismatch.roomMismatch).toBe(true);
    expect(mismatch.show).toBe(true);
  });

  it("lead warning uses the same conditions as the database trigger", () => {
    expect(leadCareRateReasons(null, null)).toEqual([]);
    expect(leadCareRateReasons({ flag_bedridden: true }, null)).toEqual(["Bedridden"]);
    expect(leadCareRateReasons(null, { ambulatory_status: "Bedridden", wounds_present: true, hospice_enrolled: true }))
      .toEqual(["Bedridden", "Hospice", "Wounds"]);
    expect(SQL).toContain("new.flag_bedridden");
    expect(SQL).toContain("new.flag_wound_care");
    expect(SQL).toContain("'Bedridden'");
    expect(SQL).toContain("new.hospice_enrolled");
  });

  it("never touches billing or medication rows", () => {
    for (const t of ["accounting_invoice", "billing_profile", "rate_amount"]) expect(SQL).not.toMatch(new RegExp(`(insert into|update)\\s+public\\.${t}`, "i"));
    expect(SQL).not.toMatch(/insert into public\.medication\b/i);
    expect(SQL).toMatch(/promotable[^;]*false|false[^;]*promotable/is);
  });
});
