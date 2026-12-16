import { describe, it, expect } from "vitest";
import {
  BED_LEASE_REMINDERS,
  DEFAULT_PREVIOUS_SSC_RATE,
  NEGOTIATED_RATE_OVERRIDE_MESSAGE,
  PRIVATE_PAY_NOTE_CHARITY,
  PRIVATE_PAY_NOTE_NON_CHARITY,
  SBA_SIGNATURE_BULLETS,
  TEMPORARY_PRIVATE_PAY_ADVANCE_TEXT,
  buildSbaCoverSheetModel,
  buildSbaCoverSheetPdf,
  formatDateLong,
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

const model = (rate, previousRate = null) =>
  buildSbaCoverSheetModel({ rate, previousRate, residentName: "Jane Doe", homeName: "Abundant Peace" });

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

  it("prints the immediately-prior segment's monthly_payout, not the $4,500 default", () => {
    // A non-default value proves the rate comes from the prior segment, not a constant.
    const prior = { id: "rate-0", effective_start: "2026-03-01", monthly_payout: 5100 };
    const older = { id: "rate-x", effective_start: "2026-01-01", monthly_payout: 3000 };
    const m = model(rate, pickPreviousRate([rate, prior, older], rate));
    expect(m.previousSscRate).toBe(5100);
    expect(m.previousRateIsDefault).toBe(false);
  });

  it("falls back to the standard $4,500 bed-lease rate when there is none", () => {
    expect(model(rate).previousSscRate).toBe(DEFAULT_PREVIOUS_SSC_RATE);
    expect(model(rate).previousRateIsDefault).toBe(true);
  });
});

describe("buildSbaCoverSheetModel — legacy rows", () => {
  it("derives the combined rate from mc + pp when combined_rate is absent", () => {
    const rate = wrappedRate({ mc: 7400, pp: 500, isCharity: true });
    expect(model({ ...rate, combined_rate: null }).newSscRate).toBe(4740);
  });

  it("has no rate to describe when the resident was never wrapped", () => {
    expect(buildSbaCoverSheetModel({ rate: null, residentName: "X", homeName: "Y" }).error).toBeTruthy();
  });
});

// Negotiated / special rates: mc_portion or pp_portion missing on the row is the
// marker for a management-approved deviation from the 60/40 or 70/30 wrap formula
// (e.g. Ellis Dunmore: $7,000 SSC + $500 resident on a $7,500/mo rate). The bug this
// guards against: silently deriving "New SSC Rate = combined × 0.6" and inventing a
// resident obligation by subtraction. Null must block, never trigger the formula.
describe("buildSbaCoverSheetModel — negotiated rates require the override", () => {
  it("blocks generation when mc_portion is null, even though combined_rate and monthly_payout are on file", () => {
    const rate = {
      id: "rate-laura", resident_id: "res-laura", facility_id: "fac-gian",
      effective_start: "2026-06-01", mc_portion: null, pp_portion: null,
      combined_rate: 7500, monthly_payout: 7500, loa: false, payout_model: "wrapped_no_loa",
      status: "active",
    };
    const m = model(rate);
    expect(m.error).toBe(NEGOTIATED_RATE_OVERRIDE_MESSAGE);
    expect(m.negotiatedRateRequiresOverride).toBe(true);
    expect(m.newSscRate).toBeUndefined();
  });

  it("blocks generation when only pp_portion is null", () => {
    const rate = {
      id: "rate-x", effective_start: "2026-06-01", mc_portion: 7000, pp_portion: null,
      combined_rate: 7500, monthly_payout: 7500, loa: false, payout_model: "wrapped_no_loa",
      status: "active",
    };
    expect(model(rate).error).toBe(NEGOTIATED_RATE_OVERRIDE_MESSAGE);
  });

  it("never derives New SSC Rate as combined_rate × 0.6/0.7 for a negotiated rate", () => {
    // If the bug were still present this would produce newSscRate = 4500, residentPortion = 3000.
    const rate = {
      id: "rate-laura", effective_start: "2026-06-01", mc_portion: null, pp_portion: null,
      combined_rate: 7500, monthly_payout: 7500, loa: false, payout_model: "wrapped_no_loa",
      status: "active",
    };
    const m = model(rate);
    expect(m.newSscRate).not.toBe(4500);
    expect(m.residentPortion).not.toBe(3000);
  });

  it("prints exactly what was entered in the override, never a percentage of combined_rate", () => {
    const rate = {
      id: "rate-laura", effective_start: "2026-06-01", mc_portion: null, pp_portion: null,
      combined_rate: 7500, monthly_payout: 7500, loa: false, payout_model: "wrapped_no_loa",
      status: "active",
    };
    const m = buildSbaCoverSheetModel({
      rate, residentName: "Ellis Dunmore", homeName: "Gian",
      override: { newSscRate: 7000, residentPortion: 500 },
    });
    expect(m.error).toBeUndefined();
    expect(m.newSscRate).toBe(7000);
    expect(m.residentPortion).toBe(500);
    expect(m.totalToFacility).toBe(7500);
  });

  it("refuses the override when SSC + Resident does not equal monthly_payout", () => {
    const rate = {
      id: "rate-laura", effective_start: "2026-06-01", mc_portion: null, pp_portion: null,
      combined_rate: 7500, monthly_payout: 7500, loa: false, payout_model: "wrapped_no_loa",
      status: "active",
    };
    const m = buildSbaCoverSheetModel({
      rate, residentName: "Ellis Dunmore", homeName: "Gian",
      override: { newSscRate: 4500, residentPortion: 2000 },
    });
    expect(m.error).toBeTruthy();
  });

  it("refuses the override when either figure is missing", () => {
    const rate = {
      id: "rate-laura", effective_start: "2026-06-01", mc_portion: null, pp_portion: null,
      combined_rate: 7500, monthly_payout: 7500, loa: false, payout_model: "wrapped_no_loa",
      status: "active",
    };
    expect(buildSbaCoverSheetModel({ rate, override: { newSscRate: 7000, residentPortion: null } }).error).toBeTruthy();
  });

  it("refuses to generate when a standard wrap's stored figures don't reconcile with monthly_payout", () => {
    const rate = wrappedRate({ mc: 7400, pp: 500, isCharity: true });
    const corrupted = { ...rate, monthly_payout: 9999 };
    expect(model(corrupted).error).toBeTruthy();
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

  it("prints the prior segment's rate as Previous SSC Rate, not the $4,500 default", () => {
    const rate = wrappedRate({ mc: 7400, pp: 500, isCharity: true });
    const prior = { id: "rate-0", effective_start: "2026-03-01", monthly_payout: 5100 };
    const m = buildSbaCoverSheetModel({
      rate,
      previousRate: pickPreviousRate([rate, prior], rate),
      residentName: "Jane Doe",
      homeName: "Abundant Peace",
    });
    const text = textOf(buildSbaCoverSheetPdf(m));
    expect(text).toContain("Previous SSC Rate: $5,100");
    expect(text).not.toContain("Previous SSC Rate: $4,500");
  });
});
