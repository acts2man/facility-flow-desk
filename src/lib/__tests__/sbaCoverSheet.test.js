import { describe, it, expect } from "vitest";
import {
  DEFAULT_PREVIOUS_SSC_RATE,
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

  it("takes the percentage off the full combined rate", () => {
    expect(m.combined).toBe(7900);
    expect(m.sscRatePct).toBe(60);
  });

  it("sets New SSC Rate to 60% of the combined rate", () => {
    expect(m.newSscRate).toBe(4740);
  });

  it("adds the resident portion, which SSC advances", () => {
    expect(m.residentPortion).toBe(500);
    expect(m.totalToFacility).toBe(5240);
  });

  it("totals to exactly what the RPC stored as monthly_payout", () => {
    expect(m.totalToFacility).toBe(rate.monthly_payout);
    expect(m.reconciles).toBe(true);
  });
});

describe("buildSbaCoverSheetModel — non-charity (no LOA)", () => {
  // The Team Hub worked example: $7,400 MC + $1,500 resident.
  const rate = wrappedRate({ mc: 7400, pp: 1500, isCharity: false });
  const m = model(rate);

  it("pays 70% of the full combined rate", () => {
    expect(m.combined).toBe(8900);
    expect(m.sscRatePct).toBe(70);
  });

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
    expect(model({ ...rate, combined_rate: null }).combined).toBe(7900);
  });

  it("refuses to guess when there are no figures at all", () => {
    const rate = wrappedRate({ mc: 7400, pp: 500, isCharity: true });
    const m = model({ ...rate, combined_rate: null, mc_portion: null, pp_portion: null });
    expect(m.error).toBeTruthy();
  });

  it("flags a charity row whose stored payout contradicts its own figures", () => {
    const rate = wrappedRate({ mc: 7400, pp: 500, isCharity: true });
    expect(model({ ...rate, monthly_payout: 9999 }).reconciles).toBe(false);
  });

  it("has no rate to describe when the resident was never wrapped", () => {
    expect(buildSbaCoverSheetModel({ rate: null, residentName: "X", homeName: "Y" }).error).toBeTruthy();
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

  // This sheet goes to the facility. SSC's cut of the combined rate is internal:
  // it must not appear as a row, an amount, or a percentage, in either variant.
  // ($3,160 is 40% of the charity example; $2,670 is 30% of the non-charity one.)
  it("never discloses SSC's retention, in either variant", () => {
    for (const rate of BOTH_VARIANTS) {
      const text = textOf(buildSbaCoverSheetPdf(model(rate)));
      expect(text).not.toMatch(/Administrative Portion/i);
      expect(text).not.toMatch(/retained by SSC/i);
      expect(text).not.toMatch(/\b(40|30)%/);
      expect(text).not.toContain("$3,160.00");
      expect(text).not.toContain("$2,670.00");
    }
  });

  // Payment timing genuinely depends on Master•Care, so the sheet must not
  // promise a schedule — the Master•Care reminder is the only timing statement.
  it("promises no payout schedule, in either variant", () => {
    for (const rate of BOTH_VARIANTS) {
      const text = textOf(buildSbaCoverSheetPdf(model(rate)));
      expect(text).toMatch(/payment timing is dependent on Master/i);
      expect(text).toMatch(/when SSC gets paid, Facility gets paid/i);
      expect(text).not.toMatch(/issued monthly/i);
      expect(text).not.toMatch(/monthly payment/i);
      expect(text).not.toMatch(/paid (on|by) the \d/i);
    }
  });

  // The home signs this and sends it back. If the signature block slides onto a
  // second page it comes back unsigned, so both variants must fit on one page —
  // which is a real constraint on how long the boilerplate above can grow.
  it("fits on a single page in both variants", () => {
    for (const rate of [
      wrappedRate({ mc: 7400, pp: 500, isCharity: true }),
      wrappedRate({ mc: 7400, pp: 1500, isCharity: false }),
    ]) {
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

  it("prints the charity figures and the advance boilerplate", () => {
    const pdf = buildSbaCoverSheetPdf(model(wrappedRate({ mc: 7400, pp: 500, isCharity: true })));
    const text = textOf(pdf);
    expect(text).toContain("$4,740.00");   // New SSC Rate (60%)
    expect(text).toContain("$5,240.00");   // total to facility
    expect(text).toMatch(/TEMPORARY PRIVATE PAY ADVANCE/i);
    expect(text).toMatch(/IMPORTANT BED LEASE REMINDERS/i);
    expect(text).toMatch(/PURPOSE OF SBA SIGNATURE/i);
  });

  it("prints the non-charity figures and the direct-billing boilerplate", () => {
    const pdf = buildSbaCoverSheetPdf(model(wrappedRate({ mc: 7400, pp: 1500, isCharity: false })));
    const text = textOf(pdf);
    expect(text).toContain("$6,230.00");   // New SSC Rate (70%)
    expect(text).toContain("$7,730.00");   // total to facility
    expect(text).toMatch(/RESIDENT PORTION/i);
    expect(text).not.toMatch(/TEMPORARY PRIVATE PAY ADVANCE/i);
    expect(text).toMatch(/IMPORTANT BED LEASE REMINDERS/i);
    expect(text).toMatch(/PURPOSE OF SBA SIGNATURE/i);
  });
});
