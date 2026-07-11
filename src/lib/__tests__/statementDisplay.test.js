import { describe, it, expect } from "vitest";
import {
  invoiceServiceMonth,
  checkNumberLabel,
  classifyPayment,
  invoiceBalance,
  invoiceStatus,
  isBilledInArrears,
  returnedCheckDate,
  outstandingByMonth,
  buildAccountStatement,
  accountLabelForFacilityType,
  isUmbrellaFacilityType,
  buildFacilityMeta,
  buildPayerLabels,
} from "@/lib/statementDisplay";
import { payerBrandLabel } from "@/lib/payerCanonical";

describe("invoiceServiceMonth", () => {
  it("formats period_start as 'Month YYYY'", () => {
    expect(invoiceServiceMonth({ period_start: "2026-02-01" })).toBe("February 2026");
  });
  it("uses the month of period_start, not the invoice date", () => {
    expect(invoiceServiceMonth({ period_start: "2026-02-15", date: "2026-03-01" })).toBe("February 2026");
  });
  it("falls back to date, then em dash", () => {
    expect(invoiceServiceMonth({ date: "2026-05-10" })).toBe("May 2026");
    expect(invoiceServiceMonth({})).toBe("—");
    expect(invoiceServiceMonth({ period_start: "not-a-date" })).toBe("—");
  });
});

describe("checkNumberLabel", () => {
  it("extracts the check number from an intercompany 'ICT CHK' reference", () => {
    expect(checkNumberLabel({ method: "intercompany", reference_number: "ICT CHK0001234" })).toBe("Check 1234");
    expect(checkNumberLabel({ reference_number: "ICT CHK1006500 1039-EH Harrison" })).toBe("Check 1006500");
  });
  it("strips non-digits and leading zeros from a normal reference", () => {
    expect(checkNumberLabel({ reference_number: "0001234" })).toBe("Check 1234");
    expect(checkNumberLabel({ reference_number: "Check #1234" })).toBe("Check 1234");
  });
  it("recovers a full check number from the notes when the reference is truncated", () => {
    expect(checkNumberLabel({
      reference_number: "6686",
      notes: '[VOIDED 2026-07-09 by Nina Johnson: check #1006686 ($749) returned unpaid (bounced) 07/06/2026]',
    })).toBe("Check 1006686");
  });
  it("keeps two distinct checks as two distinct labels (never merges)", () => {
    expect(checkNumberLabel({ reference_number: "ICT CHK1006500 1039-EH Harrison" }))
      .not.toBe(checkNumberLabel({ reference_number: "ICT CHK1006501 1039-EH Harrison" }));
  });
});

describe("classifyPayment", () => {
  it("shows a normal payment", () => {
    const c = classifyPayment({ reference_number: "1234", notes: "posted" });
    expect(c.visible).toBe(true);
    expect(c.returned).toBe(false);
    expect(c.checkLabel).toBe("Check 1234");
  });
  it("hides an internal void", () => {
    const c = classifyPayment({ is_soft_deleted: true, notes: "orig\n[VOIDED 2026-01-01T00:00:00Z by admin: wrong invoice]" });
    expect(c.visible).toBe(false);
  });
  it("keeps a returned/bounced/unpaid check visible as a reversal", () => {
    const c = classifyPayment({
      is_soft_deleted: false,
      reference_number: "0000555",
      notes: "[VOIDED 2026-01-01 by admin: check returned unpaid]",
    });
    expect(c.visible).toBe(true);
    expect(c.returned).toBe(true);
    expect(c.checkLabel).toBe("Check 555");
  });
  it("treats a REINSTATED payment as visible even when is_soft_deleted is stale", () => {
    const c = classifyPayment({
      is_soft_deleted: true,
      reference_number: "ICT CHK1006500 1039-EH Harrison",
      notes: "Intercompany transfer. [Reinstated 2026-07-09 by Nina Johnson: valid ICT — check #1006500 cleared; was erroneously voided.]",
    });
    expect(c.visible).toBe(true);
    expect(c.returned).toBe(false);
  });
  it("honors the LAST lifecycle marker (void after reinstate → hidden)", () => {
    const c = classifyPayment({
      notes: "[Reinstated 2026-07-01 by x: back]\n[VOIDED 2026-07-05 by x: duplicate]",
    });
    expect(c.visible).toBe(false);
  });
});

describe("invoiceBalance / invoiceStatus", () => {
  it("balance is total minus amount_paid", () => {
    expect(invoiceBalance({ total: 4500, amount_paid: 3751 })).toBe(749);
  });
  it("status Paid / Partial / Open", () => {
    expect(invoiceStatus({ total: 4500, amount_paid: 4500 })).toBe("Paid");
    expect(invoiceStatus({ total: 4500, amount_paid: 3751 })).toBe("Partial");
    expect(invoiceStatus({ total: 4500, amount_paid: 0 })).toBe("Open");
  });
});

describe("isBilledInArrears", () => {
  it("is true when billed in a later month than the service month", () => {
    expect(isBilledInArrears({ period_start: "2026-01-01", date: "2026-07-03" })).toBe(true);
  });
  it("is false when billed in advance", () => {
    expect(isBilledInArrears({ period_start: "2026-02-01", date: "2026-01-20" })).toBe(false);
  });
});

describe("returnedCheckDate", () => {
  it("prefers the explicit MM/DD/YYYY return date in the reason", () => {
    expect(returnedCheckDate({ notes: "[VOIDED 2026-07-09: check returned unpaid (bounced) 07/06/2026]" })).toBe("2026-07-06");
  });
  it("falls back to the [VOIDED <ISO>] timestamp", () => {
    expect(returnedCheckDate({ notes: "[VOIDED 2026-07-06T00:00:00Z by admin: check returned]" })).toBe("2026-07-06");
  });
});

describe("Board & Care wording (data-driven by facility_type)", () => {
  it("room_and_board keeps 'Room and Board'; everything else is 'Board and Care'", () => {
    expect(accountLabelForFacilityType("room_and_board")).toBe("Room and Board");
    expect(accountLabelForFacilityType("main")).toBe("Board and Care");
    expect(accountLabelForFacilityType("bed_lease")).toBe("Board and Care");
    expect(accountLabelForFacilityType(undefined)).toBe("Board and Care");
  });
  it("umbrella homes are room_and_board and bed_lease", () => {
    expect(isUmbrellaFacilityType("room_and_board")).toBe(true);
    expect(isUmbrellaFacilityType("bed_lease")).toBe(true);
    expect(isUmbrellaFacilityType("main")).toBe(false);
  });
});

describe("payerBrandLabel (invoice canonical form)", () => {
  it("both MasterCare variants read 'MasterCare'; both Private Pay read 'Private Pay'", () => {
    expect(payerBrandLabel({ canonical: "mastercare_long_term", alias: "MasterCare Long-Term" })).toBe("MasterCare");
    expect(payerBrandLabel({ canonical: "mastercare_recuperative", alias: "MasterCare Recuperative" })).toBe("MasterCare");
    expect(payerBrandLabel({ canonical: "private_pay", alias: "Private Pay (Resident's Portion)" })).toBe("Private Pay");
    expect(payerBrandLabel({ canonical: "private_pay_full_private_pay", alias: "Private Pay (Full Private Pay)" })).toBe("Private Pay");
  });
});

describe("buildFacilityMeta (invoice name derivations)", () => {
  const billingEntities = [
    { id: "be3", display_name: "Golden Heritage Senior Care" },
    { id: "be31", display_name: "Abundant Peace" },
  ];
  it("main home → display name is the facility name minus #NN; payable is the billing entity", () => {
    const meta = buildFacilityMeta(
      [
        { id: "f13", name: "#13 Golden Heritage Senior Care", home_number: "13", facility_type: "main", billing_entity_id: "be3" },
        { id: "f17", name: "#17 Golden Heritage Senior Care II", home_number: "17", facility_type: "main", billing_entity_id: "be3" },
      ],
      billingEntities,
    );
    expect(meta.f13.displayName).toBe("Golden Heritage Senior Care");
    expect(meta.f13.homeName).toBe("Golden Heritage Senior Care");
    expect(meta.f13.payableName).toBe("Golden Heritage Senior Care");
    // The "II" home still pays to the non-II billing entity, never the LLC.
    expect(meta.f17.displayName).toBe("Golden Heritage Senior Care II");
    expect(meta.f17.payableName).toBe("Golden Heritage Senior Care");
    expect(meta.f13.accountLabel).toBe("Board and Care");
  });
  it("no leading '#NN' survives, and LLC name never appears", () => {
    const meta = buildFacilityMeta(
      [{ id: "f31", name: "#31 Abundant Peace", home_number: "31", facility_type: "main", billing_entity_id: "be31" }],
      billingEntities,
    ).f31;
    expect(meta.displayName).toBe("Abundant Peace");
    expect(meta.payableName).toBe("Abundant Peace");
    expect(meta.displayName).not.toMatch(/#|LLC/);
  });
  it("payable falls back to cleanNameForPayable (strip #NN + roman numeral) when no billing entity", () => {
    const meta = buildFacilityMeta(
      [{ id: "f", name: "#17 Golden Heritage Senior Care II", home_number: "17", facility_type: "main" }],
      [],
    ).f;
    expect(meta.payableName).toBe("Golden Heritage Senior Care");
  });
  it("room_and_board home → Sacramento Senior Care umbrella, no home name, Room and Board", () => {
    const meta = buildFacilityMeta(
      [{ id: "eh", name: "Dorothy Hisatake - Room and Board", facility_type: "room_and_board" }],
      [],
    ).eh;
    expect(meta.displayName).toBe("Sacramento Senior Care");
    expect(meta.homeName).toBe("");
    expect(meta.payableName).toBe("Sacramento Senior Care");
    expect(meta.accountLabel).toBe("Room and Board");
    expect(meta.isUmbrella).toBe(true);
  });
});

describe("buildPayerLabels", () => {
  it("maps alias ids to invoice brand labels", () => {
    const m = buildPayerLabels([
      { id: "a", canonical: "mastercare_long_term", alias: "MasterCare Long-Term" },
      { id: "b", canonical: "private_pay", alias: "Private Pay (Resident's Portion)" },
    ]);
    expect(m).toEqual({ a: "MasterCare", b: "Private Pay" });
  });
});

// ── Edward Harrison — single umbrella home (room_and_board) ────────────────────
function harrisonFixture() {
  const invoices = [
    { id: "jan", facility_id: "eh", number: "1179-EH", period_start: "2026-01-01", date: "2026-07-03", total: 4500, amount_paid: 0, status: "open" },
    { id: "feb", facility_id: "eh", number: "1039-EH", period_start: "2026-02-01", date: "2026-01-20", total: 4500, amount_paid: 4500, status: "paid" },
    { id: "apr", facility_id: "eh", number: "1081-EH", period_start: "2026-04-01", date: "2026-03-20", total: 4500, amount_paid: 3751, status: "open" },
    // 2025 history — scoped out.
    { id: "y25", facility_id: "eh", number: "100845(81)-EH", period_start: "2025-06-01", date: "2025-05-20", total: 2500, amount_paid: 2500, status: "paid" },
  ];
  const payments = [
    { id: "p500o", invoice_id: "feb", payment_date: "2026-02-05", reference_number: "001006500", amount: 3751, is_soft_deleted: true, notes: "[VOIDED 2026-07-08 by NJ: wrong bank acct, ICT]" },
    { id: "p500i", invoice_id: "feb", payment_date: "2026-07-08", reference_number: "ICT CHK1006500 1039-EH Harrison", amount: 3751, is_soft_deleted: true, notes: "Intercompany. [Reinstated 2026-07-09 by NJ: valid ICT — check #1006500 cleared.]" },
    { id: "p501i", invoice_id: "feb", payment_date: "2026-07-09", reference_number: "ICT CHK1006501 1039-EH Harrison", amount: 749, notes: "Intercompany." },
    { id: "p586", invoice_id: "apr", payment_date: "2026-05-06", reference_number: "1006586", amount: 3751, notes: "Check #1006586." },
  ];
  const facilityMeta = { eh: { facilityType: "room_and_board", isUmbrella: true, displayName: "Sacramento Senior Care", homeName: "", payableName: "Sacramento Senior Care", accountLabel: "Room and Board" } };
  return { invoices, payments, facilityMeta };
}

describe("buildAccountStatement — single umbrella home", () => {
  it("produces one section rendered from Sacramento Senior Care, keeping 'Room and Board'", () => {
    const { invoices, payments, facilityMeta } = harrisonFixture();
    const s = buildAccountStatement(invoices, payments, { year: 2026, facilityMeta });
    expect(s.sections).toHaveLength(1);
    expect(s.multiHome).toBe(false);
    const sec = s.sections[0];
    expect(sec.displayName).toBe("Sacramento Senior Care");
    expect(sec.payableName).toBe("Sacramento Senior Care");
    expect(sec.accountLabel).toBe("Room and Board");
    expect(sec.homeName).toBe("");
    expect(s.letterhead.name).toBe("Sacramento Senior Care");
  });
  it("scopes out 2025, keeps the reinstated check, never merges distinct checks", () => {
    const { invoices, payments, facilityMeta } = harrisonFixture();
    const sec = buildAccountStatement(invoices, payments, { year: 2026, facilityMeta }).sections[0];
    expect(sec.charges.map(c => c.description)).toEqual(["January 2026", "February 2026", "April 2026"]);
    const refs = sec.payments.filter(p => !p.returned).map(p => p.reference);
    expect(refs).toContain("Check 1006500"); // reinstated — visible
    expect(refs).toContain("Check 1006501");
    // Feb $3,751 shows the deposit date (02/05), not the ICT date (07/08).
    expect(sec.payments.find(p => p.reference === "Check 1006500").date).toBe("2026-02-05");
  });
});

// ── Patricia Yates — multi-home (#13, #17), same LLC, June disambiguation ──────
function multiHomeFixture() {
  const invoices = [
    { id: "i17jun", facility_id: "f17", number: "LLC0003-INV-2026-0004", period_start: "2026-06-01", date: "2026-06-01", total: 341.90, amount_paid: 0, status: "open", payer_alias_id: "mcLT" },
    { id: "i13junPP", facility_id: "f13", number: "11200598", period_start: "2026-06-01", date: "2026-06-01", total: 571.50, amount_paid: 0, status: "open", payer_alias_id: "pp" },
    { id: "i13junMC", facility_id: "f13", number: "LLC0003-INV-2026-0032", period_start: "2026-06-03", date: "2026-06-03", total: 4786.60, amount_paid: 0, status: "open", payer_alias_id: "mcLT" },
    { id: "i13jul", facility_id: "f13", number: "LLC0003-INV-2026-0008", period_start: "2026-07-01", date: "2026-07-01", total: 571.50, amount_paid: 0, status: "open", payer_alias_id: "pp" },
  ];
  const facilityMeta = {
    f13: { displayName: "Golden Heritage Senior Care", homeName: "Golden Heritage Senior Care", payableName: "Golden Heritage Senior Care", homeNumber: 13, facilityType: "main", accountLabel: "Board and Care", isUmbrella: false },
    f17: { displayName: "Golden Heritage Senior Care II", homeName: "Golden Heritage Senior Care II", payableName: "Golden Heritage Senior Care", homeNumber: 17, facilityType: "main", accountLabel: "Board and Care", isUmbrella: false },
  };
  const payerLabels = { mcLT: "MasterCare", pp: "Private Pay" };
  return { invoices, payments: [], facilityMeta, payerLabels };
}

describe("buildAccountStatement — multi-home grouping", () => {
  it("groups into a section per home (home display name, no #NN, no LLC), ordered by home number", () => {
    const { invoices, facilityMeta, payerLabels } = multiHomeFixture();
    const s = buildAccountStatement(invoices, [], { year: 2026, facilityMeta, payerLabels });
    expect(s.multiHome).toBe(true);
    expect(s.sections.map(x => x.displayName)).toEqual([
      "Golden Heritage Senior Care",
      "Golden Heritage Senior Care II",
    ]);
    // No "#" and no "LLC" anywhere in the section names.
    for (const sec of s.sections) expect(sec.displayName).not.toMatch(/#|LLC/);
    // Shared billing entity → the letterhead is the home display name, not the LLC.
    expect(s.letterhead.name).toBe("Golden Heritage Senior Care");
    // The "II" home still pays to the non-II billing entity.
    expect(s.sections.find(x => x.displayName.endsWith("II")).payableName).toBe("Golden Heritage Senior Care");
  });

  it("disambiguates two invoices sharing a month within a home, in invoice payer form", () => {
    const { invoices, facilityMeta, payerLabels } = multiHomeFixture();
    const s = buildAccountStatement(invoices, [], { year: 2026, facilityMeta, payerLabels });
    const h13 = s.sections.find(x => x.displayName === "Golden Heritage Senior Care");
    const juneLabels = h13.outstanding.filter(r => r.month === "June 2026").map(r => r.label).sort();
    expect(juneLabels).toEqual(["June 2026 — MasterCare", "June 2026 — Private Pay"]);
    // July is unique → not disambiguated.
    expect(h13.outstanding.find(r => r.month === "July 2026").label).toBe("July 2026");
  });

  it("each home's Outstanding rows sum to that home's balance", () => {
    const { invoices, facilityMeta, payerLabels } = multiHomeFixture();
    const s = buildAccountStatement(invoices, [], { year: 2026, facilityMeta, payerLabels });
    for (const sec of s.sections) {
      const sum = sec.outstanding.reduce((a, r) => a + r.balance, 0);
      expect(Number(sum.toFixed(2))).toBe(Number(sec.subtotal.balance.toFixed(2)));
    }
  });

  it("combined Balance Due is the sum of home balances", () => {
    const { invoices, facilityMeta, payerLabels } = multiHomeFixture();
    const s = buildAccountStatement(invoices, [], { year: 2026, facilityMeta, payerLabels });
    expect(Number(s.totals.balanceDue.toFixed(2))).toBe(6271.50);
    const h13 = s.sections.find(x => x.displayName === "Golden Heritage Senior Care");
    const h17 = s.sections.find(x => x.displayName === "Golden Heritage Senior Care II");
    expect(Number(h13.subtotal.balance.toFixed(2))).toBe(5929.60);
    expect(Number(h17.subtotal.balance.toFixed(2))).toBe(341.90);
  });
});
