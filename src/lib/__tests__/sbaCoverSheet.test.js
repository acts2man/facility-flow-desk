import { describe, it, expect } from "vitest";
import {
  BED_LEASE_REMINDERS,
  DEFAULT_PREVIOUS_SSC_RATE,
  PRIVATE_PAY_NOTE_CHARITY,
  PRIVATE_PAY_NOTE_NON_CHARITY,
  SBA_SIGNATURE_BULLETS,
  TEMPORARY_PRIVATE_PAY_ADVANCE_TEXT,
  buildSbaCoverSheetModel,
  buildSbaCoverSheetPdf,
  formatDateLong,
  isSpecialApprovedRate,
  pickActiveWrappedRate,
  pickPreviousRate,
  sbaCoverSheetFilename,
} from "@/lib/sbaCoverSheet";

// The wrap_bed_lease_resident RPC, reimplemented here as the oracle. Every
// assertion below about what SSC pays is checked against THIS, so the cover
// sheet can never drift into a second payout formula.
function rpcMonthlyPayout({ mc, pp, isCharity }) {
  const combined = mc + pp;
  const raw = isCharity ? combined * 0.6 + pp : combined * 0.7;
  return Math.round((raw + Number.EPSILON) * 100) / 100;
}

function wrappedRate({ mc, pp, isCharity, ...rest }) {
  return {
    id: "rate-1",
    resident_id: "res-1",
    facility_id: "fac-1",
    effective_start: "2026-06-01",
    effective_end: null,
    mc_portion: mc,
    pp_portion: pp,
    combined_rate: mc + pp,
    monthly_payout: rpcMonthlyPayout({ mc, pp, isCharity }),
    loa: isCharity,
    payout_model: isCharity ? "wrapped_loa" : "wrapped_no_loa",
    status: "active",
    ...rest,
  };
}

const model = (rate, previousRate = null, overrides = null) =>
  buildSbaCoverSheetModel({ rate, previousRate, residentName: "Jane Doe", homeName: "Abundant Peace", overrides });

describe("buildSbaCoverSheetModel — charity (LOA)", () => {
  // The Team Hub worked example: $7,400 MC + $500 resident.
  const rate = wrappedRate({ mc: 7400, pp: 500, isCharity: true });
  const m = model(rate);

  it("sets New SSC Rate to 60% of the combined rate", () => {
    expect(m.newSscRate).toBe(4740);
  });

  it("adds the resident portion, which SSC advances", () => {
    expect(m.residentPortion).toBe(500);
    expect(m.totalToFacility).toBe(5240);
  });

  it("totals to exactly what the RPC stored as monthly_payout", () => {
    expect(m.totalToFacility).toBe(rate.monthly_payout);
  });
});

describe("buildSbaCoverSheetModel — non-charity (no LOA)", () => {
  // The Team Hub worked example: $7,400 MC + $1,500 resident.
  const rate = wrappedRate({ mc: 7400, pp: 1500, isCharity: false });
  const m = model(rate);

  it("sets New SSC Rate to 70% — exactly what the RPC pays out", () => {
    expect(m.newSscRate).toBe(6230);
    expect(m.newSscRate).toBe(rate.monthly_payout);
  });

  it("totals New SSC Rate plus the portion the resident pays directly", () => {
    expect(m.residentPortion).toBe(1500);
    expect(m.totalToFacility).toBe(7730);
  });
});

describe("buildSbaCoverSheetModel — agrees with the RPC across many splits", () => {
  const splits = [
    [7400, 500], [7400, 1500], [4000, 0], [5250.5, 333.33], [6000, 1200], [8123.45, 987.65],
  ];
  for (const [mc, pp] of splits) {
    it(`charity ${mc}/${pp}: total to facility === stored monthly_payout`, () => {
      const rate = wrappedRate({ mc, pp, isCharity: true });
      expect(model(rate).totalToFacility).toBe(rate.monthly_payout);
    });
    it(`non-charity ${mc}/${pp}: New SSC Rate === stored monthly_payout`, () => {
      const rate = wrappedRate({ mc, pp, isCharity: false });
      expect(model(rate).newSscRate).toBe(rate.monthly_payout);
    });
  }
});

describe("buildSbaCoverSheetModel — previous SSC rate", () => {
  const rate = wrappedRate({ mc: 7400, pp: 500, isCharity: true });

  it("uses the immediately-prior segment when one exists", () => {
    const prior = { id: "rate-0", effective_start: "2026-03-01", monthly_payout: 4500 };
    const older = { id: "rate-x", effective_start: "2026-01-01", monthly_payout: 3000 };
    const m = model(rate, pickPreviousRate([rate, prior, older], rate));
    expect(m.previousSscRate).toBe(4500);
    expect(m.previousRateIsDefault).toBe(false);
  });

  it("falls back to the standard $4,500 bed-lease rate when there is none", () => {
    expect(model(rate).previousSscRate).toBe(DEFAULT_PREVIOUS_SSC_RATE);
    expect(model(rate).previousRateIsDefault).toBe(true);
  });
});

describe("buildSbaCoverSheetModel — legacy rows", () => {
  it("recovers a missing resident portion on a charity wrap from the RPC identity", () => {
    const rate = wrappedRate({ mc: 7400, pp: 500, isCharity: true });
    const legacy = { ...rate, pp_portion: null, mc_portion: null };
    const m = model(legacy);
    expect(m.residentPortion).toBe(500);
    expect(m.totalToFacility).toBe(5240);
  });

  it("leaves a missing resident portion blank on a non-charity wrap", () => {
    const rate = wrappedRate({ mc: 7400, pp: 1500, isCharity: false });
    const m = model({ ...rate, pp_portion: null, mc_portion: null });
    expect(m.residentPortion).toBeNull();
    expect(m.newSscRate).toBe(6230);
  });

  it("derives the combined rate from mc + pp when combined_rate is absent", () => {
    const rate = wrappedRate({ mc: 7400, pp: 500, isCharity: true });
    expect(model({ ...rate, combined_rate: null }).newSscRate).toBe(4740);
  });

  it("refuses to guess when there are no figures at all", () => {
    const rate = wrappedRate({ mc: 7400, pp: 500, isCharity: true });
    const m = model({ ...rate, combined_rate: null, mc_portion: null, pp_portion: null });
    expect(m.error).toBeTruthy();
  });

  it("has no rate to describe when the resident was never wrapped", () => {
    expect(buildSbaCoverSheetModel({ rate: null, residentName: "X", homeName: "Y" }).error).toBeTruthy();
  });
});

describe("isSpecialApprovedRate — negotiated payouts", () => {
  it("is false when the stored payout matches the standard charity calc", () => {
    expect(isSpecialApprovedRate(wrappedRate({ mc: 7400, pp: 500, isCharity: true }))).toBe(false);
  });

  it("is false when the stored payout matches the standard non-charity calc", () => {
    expect(isSpecialApprovedRate(wrappedRate({ mc: 7400, pp: 1500, isCharity: false }))).toBe(false);
  });

  it("is true for a negotiated payout that differs from the standard calc", () => {
    // Laura Scott: combined would compute 70% = 6230, but the approved payout is 7500.
    const rate = wrappedRate({ mc: 7400, pp: 1500, isCharity: false, monthly_payout: 7500 });
    expect(isSpecialApprovedRate(rate)).toBe(true);
  });

  it("tolerates rounding within $1", () => {
    const rate = wrappedRate({ mc: 7400, pp: 1500, isCharity: false });
    expect(isSpecialApprovedRate({ ...rate, monthly_payout: rate.monthly_payout + 0.75 })).toBe(false);
  });

  it("treats legacy rows with no combined rate as standard", () => {
    const rate = wrappedRate({ mc: 7400, pp: 1500, isCharity: false });
    expect(isSpecialApprovedRate({ ...rate, combined_rate: null, mc_portion: null, pp_portion: null })).toBe(false);
  });
});

describe("buildSbaCoverSheetModel — special approved rate overrides", () => {
  it("prints the entered figures unchanged, ignoring the standard calc", () => {
    const rate = wrappedRate({ mc: 7400, pp: 1500, isCharity: false, monthly_payout: 7500 });
    const m = model(rate, null, { newSscRate: 7500, totalToFacility: 9000, residentPortion: 1500 });
    expect(m.newSscRate).toBe(7500);
    expect(m.totalToFacility).toBe(9000);
    expect(m.residentPortion).toBe(1500);
    expect(m.isOverride).toBe(true);
  });

  it("leaves computed values in place when no override is passed", () => {
    const rate = wrappedRate({ mc: 7400, pp: 1500, isCharity: false });
    const m = model(rate);
    expect(m.isOverride).toBe(false);
    expect(m.newSscRate).toBe(6230);
  });
});

describe("pickActiveWrappedRate", () => {
  const wrapA = wrappedRate({ mc: 7400, pp: 500, isCharity: true });
  const wrapB = { ...wrapA, id: "rate-2", facility_id: "fac-2", effective_start: "2026-08-01" };
  const recup = { id: "r-recup", payout_model: "flat_recup", status: "ended", effective_start: "2026-01-01", monthly_payout: 4500 };

  it("ignores recup and other non-wrapped models", () => {
    expect(pickActiveWrappedRate([recup])).toBeNull();
  });

  it("ignores wrapped rates that are no longer active", () => {
    expect(pickActiveWrappedRate([{ ...wrapA, status: "ended" }])).toBeNull();
  });

  it("prefers the rate at the home in context", () => {
    expect(pickActiveWrappedRate([wrapA, wrapB, recup], "fac-1").id).toBe("rate-1");
    expect(pickActiveWrappedRate([wrapA, wrapB, recup], "fac-2").id).toBe("rate-2");
  });

  it("falls back to the most recent active wrapped rate", () => {
    expect(pickActiveWrappedRate([wrapA, wrapB], "fac-9").id).toBe("rate-2");
  });
});

describe("pickPreviousRate", () => {
  const wrap = wrappedRate({ mc: 7400, pp: 500, isCharity: true }); // effective_start 2026-06-01

  it("returns the latest segment starting on or before the wrap", () => {
    const rates = [
      wrap,
      { id: "a", effective_start: "2026-01-01", monthly_payout: 3000 },
      { id: "b", effective_start: "2026-03-01", monthly_payout: 4500 },
      { id: "c", effective_start: "2026-09-01", monthly_payout: 6000 }, // later — not "previous"
    ];
    expect(pickPreviousRate(rates, wrap).id).toBe("b");
  });

  it("returns null when the wrap is the only segment", () => {
    expect(pickPreviousRate([wrap], wrap)).toBeNull();
  });
});

describe("presentation", () => {
  it("formats a YYYY-MM-DD date without a UTC round trip", () => {
    // new Date("2026-06-01") is midnight UTC, which is May 31 in Pacific time.
    expect(formatDateLong("2026-06-01")).toBe("June 1, 2026");
    expect(formatDateLong(null)).toBe("—");
  });

  it("names the file after the resident and the effective date", () => {
    const m = model(wrappedRate({ mc: 7400, pp: 500, isCharity: true }));
    expect(sbaCoverSheetFilename(m)).toBe("SBA Cover Sheet - Jane Doe - 2026-06-01.pdf");
  });
});

describe("boilerplate constants", () => {
  const allText = [
    ...BED_LEASE_REMINDERS,
    ...SBA_SIGNATURE_BULLETS,
    PRIVATE_PAY_NOTE_CHARITY,
    PRIVATE_PAY_NOTE_NON_CHARITY,
    TEMPORARY_PRIVATE_PAY_ADVANCE_TEXT,
  ].join("\n");

  it("has exactly four Important Bed Lease Reminders", () => {
    expect(BED_LEASE_REMINDERS).toHaveLength(4);
    expect(BED_LEASE_REMINDERS).toEqual([
      "SSC is the sole billing entity with Master•Care for this resident.",
      "Facility will not bill Master•Care directly for any portion of care related to this resident.",
      'Facility understands that payment timing is dependent on Master•Care and that "when SSC gets paid, Facility gets paid."',
      "The SBA reflects Master•Care authorization only and does not change the payment structure outlined in the Bed Lease Agreement between SSC and Facility.",
    ]);
  });

  it("has exactly three Purpose of SBA Signature bullets", () => {
    expect(SBA_SIGNATURE_BULLETS).toHaveLength(3);
    expect(SBA_SIGNATURE_BULLETS).toEqual([
      "The Resident is physically housed at the Facility, and",
      "The Facility agrees to provide care consistent with RCFE licensing requirements.",
      "The SBA does not establish a direct payment relationship between Facility and Master•Care for Bed Lease residents.",
    ]);
  });

  it("drops the extra reminders that were previously added", () => {
    expect(allText).not.toMatch(/no additional charges/i);
    expect(allText).not.toMatch(/prorated by days/i);
    expect(allText).not.toMatch(/verbal changes/i);
    expect(allText).not.toMatch(/bed remains under/i);
    expect(allText).not.toMatch(/hospitalization/i);
  });

  it("never uses charity, LOA, or a percentage anywhere in the prose", () => {
    expect(allText).not.toMatch(/charity/i);
    expect(allText).not.toMatch(/\bLOA\b/);
    expect(allText).not.toMatch(/letter of authorization/i);
    expect(allText).not.toMatch(/\d+\s?%/);
  });
});

describe("buildSbaCoverSheetPdf", () => {
  const textOf = (pdf) =>
    pdf.internal.pages
      .flat()
      .join("\n")
      .replace(/\\\(/g, "(")
      .replace(/\\\)/g, ")");

  const BOTH_VARIANTS = [
    wrappedRate({ mc: 7400, pp: 500, isCharity: true }),
    wrappedRate({ mc: 7400, pp: 1500, isCharity: false }),
  ];

  it("never prints charity, LOA, non-charity, or any percentage, in either variant", () => {
    for (const rate of BOTH_VARIANTS) {
      const text = textOf(buildSbaCoverSheetPdf(model(rate)));
      expect(text).not.toMatch(/charity/i);
      expect(text).not.toMatch(/\bLOA\b/);
      expect(text).not.toMatch(/\d+\s?%/);
    }
  });

  it("never discloses SSC's retention, in either variant", () => {
    for (const rate of BOTH_VARIANTS) {
      const text = textOf(buildSbaCoverSheetPdf(model(rate)));
      expect(text).not.toMatch(/retained by SSC/i);
      expect(text).not.toMatch(/60% of combined/i);
      expect(text).not.toMatch(/70% of combined/i);
    }
  });

  // Payment timing genuinely depends on Master•Care, so the sheet must not
  // promise a schedule — the Master•Care reminder is the only timing statement.
  it("promises no payout schedule, in either variant", () => {
    for (const rate of BOTH_VARIANTS) {
      const text = textOf(buildSbaCoverSheetPdf(model(rate)));
      expect(text).not.toMatch(/issued monthly/i);
      expect(text).not.toMatch(/paid (on|by) the \d/i);
    }
  });

  it("fits on a single page in both variants", () => {
    for (const rate of BOTH_VARIANTS) {
      expect(buildSbaCoverSheetPdf(model(rate)).internal.getNumberOfPages()).toBe(1);
    }
  });

  it("renders the header, the parties and the signature line", () => {
    const pdf = buildSbaCoverSheetPdf(model(wrappedRate({ mc: 7400, pp: 500, isCharity: true })));
    const text = textOf(pdf);
    expect(text).toContain("Sacramento Senior Care (SSC)");
    expect(text).toContain("Bed Lease Program");
    expect(text).toContain("Jane Doe");
    expect(text).toContain("Abundant Peace");
    expect(text).toContain("Facility Representative:");
    expect(text).toContain("Date:");
  });

  it("prints the charity figures and the Temporary Private Pay Advance section", () => {
    const pdf = buildSbaCoverSheetPdf(model(wrappedRate({ mc: 7400, pp: 500, isCharity: true })));
    const text = textOf(pdf);
    expect(text).toContain("$4,740");   // New SSC Rate (60%)
    expect(text).toContain("$5,240");   // total monthly resident rate
    expect(text).toMatch(/Temporary Private Pay Advance/i);
    expect(text).toMatch(/Important Bed Lease Reminders/i);
    expect(text).toMatch(/Purpose of SBA Signature/i);
  });

  it("prints the non-charity figures and omits the Temporary Private Pay Advance section", () => {
    const pdf = buildSbaCoverSheetPdf(model(wrappedRate({ mc: 7400, pp: 1500, isCharity: false })));
    const text = textOf(pdf);
    expect(text).toContain("$6,230");   // New SSC Rate (70%)
    expect(text).toContain("$7,730");   // total monthly resident rate
    expect(text).not.toMatch(/Temporary Private Pay Advance/i);
    expect(text).toMatch(/Important Bed Lease Reminders/i);
    expect(text).toMatch(/Purpose of SBA Signature/i);
  });

  it("prints the entered figures on the special-approved-rate override path", () => {
    const rate = wrappedRate({ mc: 7400, pp: 1500, isCharity: false, monthly_payout: 7500 });
    const m = model(rate, null, { newSscRate: 7500, totalToFacility: 9000, residentPortion: 1500 });
    const text = textOf(buildSbaCoverSheetPdf(m));
    expect(text).toContain("$7,500");   // entered New SSC Rate
    expect(text).toContain("$9,000");   // entered total
  });
});
