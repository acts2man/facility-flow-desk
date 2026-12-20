// Outside Placements: the client rules must match the migration's text, and the bill preview must match the database's
// rounding (each bill rounded to cents, the last bill takes the rest).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  FEE_PLANS, FEE_PLAN_KEYS, EARLY_DEPARTURE_PCT, OUTSIDE_PLACEMENT_VIEW_ROLES, OUTSIDE_PLACEMENT_MONEY_ROLES,
  OUTSIDE_PLACEMENT_BUCKET, previewBills, billState, billTotals, docPath, parseAmount, PAYMENT_METHODS,
} from "@/lib/outsidePlacements";
import { OUTSIDE_PLACEMENTS_ROLES, canViewOutsidePlacements, canAccess } from "@/lib/permissions";
import { SIGN_ON_READ_BUCKETS } from "@/lib/storageUrls";

const MIG = fs.readFileSync(path.join(process.cwd(), "supabase/migrations/20261219170500_outside_placements.sql"), "utf8");

function arrayIn(fnName) {
  const start = MIG.indexOf(`function public.${fnName}()`);
  expect(start).toBeGreaterThan(-1);
  const body = MIG.slice(start, MIG.indexOf("$$;", start));
  const m = body.match(/array\[([^\]]+)\]/);
  return new Set(m[1].split(",").map((x) => x.trim().replace(/'/g, "")));
}

describe("outside placements: client twins of the migration", () => {
  it("view roles match can_view_outside_placements()", () => {
    expect(arrayIn("can_view_outside_placements")).toEqual(OUTSIDE_PLACEMENT_VIEW_ROLES);
    expect(OUTSIDE_PLACEMENTS_ROLES).toEqual(OUTSIDE_PLACEMENT_VIEW_ROLES);
  });
  it("money roles match can_manage_outside_placement_money()", () => {
    expect(arrayIn("can_manage_outside_placement_money")).toEqual(OUTSIDE_PLACEMENT_MONEY_ROLES);
  });
  it("fee plan schedules match outside_placement_plan_schedule()", () => {
    for (const k of FEE_PLAN_KEYS) {
      for (const s of FEE_PLANS[k].schedule) {
        expect(MIG).toMatch(new RegExp(`\\('${k}',\\s*${s.n},\\s*${s.pct}::numeric,\\s*${s.dueDay},\\s*${s.lateDay}\\)`));
      }
      const pct = FEE_PLANS[k].schedule.reduce((a, s) => a + s.pct, 0);
      expect(pct).toBe(100);
    }
  });
  it("early departure share and payment methods match", () => {
    expect(MIG).toMatch(new RegExp(`outside_placement_early_departure_pct\\(\\)[\\s\\S]{0,200}select ${EARLY_DEPARTURE_PCT}`));
    for (const m of PAYMENT_METHODS) expect(MIG).toContain(`'${m.value}'`);
  });
  it("bucket is private and signed on read", () => {
    expect(MIG).toMatch(new RegExp(`'${OUTSIDE_PLACEMENT_BUCKET}',\\s*'${OUTSIDE_PLACEMENT_BUCKET}',\\s*false`));
    expect(SIGN_ON_READ_BUCKETS.has(OUTSIDE_PLACEMENT_BUCKET)).toBe(true);
  });
  it("the migration touches no resident billing table", () => {
    const code = MIG.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    for (const t of ["accounting_invoice", "accounting_payment", "billing_profile", "collection_case", "payer_alias"]) {
      expect(code).not.toContain(t);
    }
  });
});

describe("outside placements: route gate", () => {
  it("opens for the five seats, primary or backup, and nobody else", () => {
    for (const r of OUTSIDE_PLACEMENTS_ROLES) expect(canViewOutsidePlacements(r)).toBe(true);
    expect(canViewOutsidePlacements("caregiver", ["placement_agent"])).toBe(true);
    for (const r of ["caregiver", "home_director", "compliance_manager", "resident_services_coordinator", "home_overseer", "it_department", null]) {
      expect(canViewOutsidePlacements(r)).toBe(false);
    }
    expect(canAccess("placement_agent", "user", "/outside-placements", [], [])).toBe(true);
    expect(canAccess("caregiver", "admin", "/outside-placements", [], [])).toBe(false);
  });
});

describe("outside placements: bill preview", () => {
  it("70/30 on $8,500 from 10/13/2026 (the Rai Angels form)", () => {
    expect(previewBills(8500, "split_70_30", "2026-10-13")).toEqual([
      { installment_no: 1, pct: 70, amount: 5950, due_date: "2026-11-12", late_after: "2026-11-22" },
      { installment_no: 2, pct: 30, amount: 2550, due_date: "2026-12-12", late_after: "2026-12-22" },
    ]);
  });
  it("hospice cents land on the last bill and add up to the fee", () => {
    const b = previewBills(10000.01, "hospice", "2026-01-01");
    expect(b.map((x) => x.amount)).toEqual([3000, 5000.01, 2000]);
    expect(Math.round(b.reduce((a, x) => a + x.amount, 0) * 100)).toBe(1000001);
  });
  it("pay in full is one bill", () => {
    expect(previewBills(6000, "pay_in_full", "2026-02-01")).toEqual([
      { installment_no: 1, pct: 100, amount: 6000, due_date: "2026-03-03", late_after: "2026-03-13" },
    ]);
  });
  it("nothing without a fee, plan or date", () => {
    expect(previewBills(0, "pay_in_full", "2026-01-01")).toEqual([]);
    expect(previewBills(100, "nope", "2026-01-01")).toEqual([]);
    expect(previewBills(100, "pay_in_full", "")).toEqual([]);
  });
});

describe("outside placements: helpers", () => {
  it("bill state and totals", () => {
    const bills = [
      { status: "open", amount: 100, amount_paid: 0, balance: 100, is_late: true, is_due: true },
      { status: "open", amount: 50, amount_paid: 20, balance: 30, is_late: false, is_due: false },
      { status: "paid", amount: 70, amount_paid: 70, balance: 0 },
      { status: "void", amount: 999, amount_paid: 0, balance: 0 },
    ];
    expect(bills.map(billState)).toEqual(["late", "part_paid", "paid", "void"]);
    expect(billTotals(bills)).toEqual({ billed: 220, paid: 90, open: 130, late: 100, lateCount: 1 });
  });
  it("doc paths have the shape the database accepts", () => {
    const re = /^[0-9a-f-]{36}\/(contract|agreement)\/[0-9a-f-]{36}\.(pdf|png|jpg|jpeg|webp)$/;
    const id = "11111111-1111-1111-1111-111111111111";
    expect(docPath(id, "contract", id, "PDF")).toMatch(re);
    expect(() => docPath(id, "contract", id, "exe")).toThrow();
    expect(() => docPath(id, "other", id, "pdf")).toThrow();
  });
  it("amount parsing", () => {
    expect(parseAmount("$1,234.50")).toBe(1234.5);
    expect(parseAmount("1.234")).toBeNull();
    expect(parseAmount("0")).toBeNull();
  });
});

describe("outside placements: lead link and legacy partners (20261220060000)", () => {
  const mig2 = fs.readFileSync(path.join(process.cwd(), "supabase/migrations/20261220060000_outside_placement_lead_link_legacy.sql"), "utf8");
  const leadDetail = fs.readFileSync(path.join(process.cwd(), "src/pages/LeadDetail.jsx"), "utf8");
  it("a placement needs a signed contract OR a legacy partnership", () => {
    expect(mig2).toMatch(/pr\.contract_status <> 'signed' and not pr\.legacy_agreement/);
  });
  it("only money seats can mark a legacy partnership", () => {
    const fn = mig2.slice(mig2.indexOf("function public.outside_placement_partner_set_legacy"), mig2.indexOf("-- ── 3."));
    expect(fn).toMatch(/can_manage_outside_placement_money\(\)/);
    expect(fn).not.toMatch(/can_view_outside_placements\(\)/);
  });
  it("creates no agent payout and touches no billing table", () => {
    expect(mig2).not.toMatch(/insert into public\.placement_payout/i);
    expect(mig2).not.toMatch(/\b(accounting_invoice|accounting_payment|billing_profile|payer_alias|invoice_line_item)\b/);
  });
  it("one live outside placement per lead, and the agent is kept", () => {
    expect(mig2).toMatch(/uq_outside_placement_lead[\s\S]*where lead_id is not null and status <> 'cancelled'/);
    expect(mig2).toMatch(/lead_agent_snapshot/);
  });
  it("the lead card hides Convert to Resident once placed outside", () => {
    expect(leadDetail).toMatch(/isPlaced && canConvert && !placedOutside/);
    expect(leadDetail).toMatch(/enabled: !!id && canOutside/);
  });
});

describe("20261220060000 review fixes", () => {
  const mig = fs.readFileSync(path.join(process.cwd(), "supabase/migrations/20261220060000_outside_placement_lead_link_legacy.sql"), "utf8");
  it("refuses converting an outside-placed lead in the database, by both routes", () => {
    expect(mig).toMatch(/before insert on public\.resident[\s\S]*outside_placement_block_conversion/);
    expect(mig).toMatch(/before update of converted_resident_id on public\.lead[\s\S]*outside_placement_block_conversion/);
  });
  it("keeps the placement when a lead is deleted", () => {
    expect(mig).toMatch(/references public\.lead\(id\) on delete set null/);
  });
  it("pipeline leaves outside-placed leads out of the Placed list", () => {
    const pipe = fs.readFileSync(path.join(process.cwd(), "src/pages/Pipeline.jsx"), "utf8");
    expect(pipe).toMatch(/stageLeads\.filter\(awaitsConversion\)/);
    expect(pipe).toMatch(/outsideLeadIds\?\.has\(l\.id\)/);
  });
});
