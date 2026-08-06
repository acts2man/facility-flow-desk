import { describe, it, expect } from "vitest";
import {
  scoreInvoiceCandidate,
  rankInvoiceCandidates,
  soleStrongCandidate,
  CANDIDATE_WEIGHTS,
  PERIOD_MISMATCH_GRACE_DAYS,
  PERIOD_MISMATCH_PENALTY,
  STRONG_CANDIDATE_SCORE,
} from "@/lib/invoiceCandidateScore";

const MC = { id: "pa-mc", alias: "MasterCare Long-Term", canonical: "mastercare_long_term" };
const PP = { id: "pa-pp", alias: "Private Pay (Resident's Portion)", canonical: "private_pay" };
const ALIASES = { "pa-mc": MC, "pa-pp": PP };

const deposit = {
  amount: 1444.07,
  llc_id: "LLC-0001",
  transaction_date: "2026-04-20",
  description: "ACH CREDIT MASTERCARE HEALTH REMIT",
  vendor_name: "",
};

const invoice = (over = {}) => ({
  id: "inv-1",
  number: "LLC01-INV-2026-0042",
  balance: 1444.07,
  llc_id: "LLC-0001",
  payer_alias_id: "pa-mc",
  period_start: "2026-04-01",
  period_end: "2026-04-30",
  date: "2026-04-01",
  resident_id: "r1",
  ...over,
});

describe("scoreInvoiceCandidate", () => {
  it("awards every signal when the invoice is the obvious answer", () => {
    const { score, flags } = scoreInvoiceCandidate(invoice(), deposit, ALIASES);
    expect(flags).toEqual({ exact: true, close: false, payer: true, period: true, llc: true, periodMismatch: false });
    expect(score).toBe(
      CANDIDATE_WEIGHTS.exact + CANDIDATE_WEIGHTS.payer + CANDIDATE_WEIGHTS.period + CANDIDATE_WEIGHTS.llc,
    );
  });

  it("treats a half-cent difference as exact and never also as close", () => {
    const { flags } = scoreInvoiceCandidate(invoice({ balance: 1444.072 }), deposit, ALIASES);
    expect(flags.exact).toBe(true);
    expect(flags.close).toBe(false);
  });

  it("awards close (not exact) within 1% of the deposit", () => {
    const { flags } = scoreInvoiceCandidate(invoice({ balance: 1435.0 }), deposit, ALIASES);
    expect(flags.exact).toBe(false);
    expect(flags.close).toBe(true);
  });

  it("drops close once past 1%", () => {
    const { flags } = scoreInvoiceCandidate(invoice({ balance: 1300.0 }), deposit, ALIASES);
    expect(flags.close).toBe(false);
  });

  it("compares absolute amounts, so a debit-signed deposit still matches", () => {
    const { flags } = scoreInvoiceCandidate(invoice(), { ...deposit, amount: -1444.07 }, ALIASES);
    expect(flags.exact).toBe(true);
  });

  it("matches the payer off vendor_name as well as description", () => {
    const d = { ...deposit, description: "", vendor_name: "MasterCare Health Plan" };
    expect(scoreInvoiceCandidate(invoice(), d, ALIASES).flags.payer).toBe(true);
  });

  it("does not award payer for a different payer's invoice", () => {
    const { flags } = scoreInvoiceCandidate(invoice({ payer_alias_id: "pa-pp" }), deposit, ALIASES);
    expect(flags.payer).toBe(false);
  });

  it("does not award payer when the alias is unknown", () => {
    const { flags } = scoreInvoiceCandidate(invoice({ payer_alias_id: "nope" }), deposit, ALIASES);
    expect(flags.payer).toBe(false);
  });

  it("requires a token boundary, so a short alias can't match inside a word", () => {
    const ils = { id: "pa-ils", alias: "ILS", canonical: "ils" };
    const d = { ...deposit, description: "MONTHLY BILLS PAYMENT" };
    const { flags } = scoreInvoiceCandidate(
      invoice({ payer_alias_id: "pa-ils" }),
      d,
      { "pa-ils": ils },
    );
    expect(flags.payer).toBe(false);
  });

  it("awards period inside the window and up to 45 days past period_end", () => {
    expect(scoreInvoiceCandidate(invoice(), { ...deposit, transaction_date: "2026-04-01" }, ALIASES).flags.period).toBe(true);
    expect(scoreInvoiceCandidate(invoice(), { ...deposit, transaction_date: "2026-06-14" }, ALIASES).flags.period).toBe(true);
    expect(scoreInvoiceCandidate(invoice(), { ...deposit, transaction_date: "2026-06-15" }, ALIASES).flags.period).toBe(false);
    expect(scoreInvoiceCandidate(invoice(), { ...deposit, transaction_date: "2026-03-31" }, ALIASES).flags.period).toBe(false);
  });

  it("falls back to invoice.date when period_start is null", () => {
    const inv = invoice({ period_start: null, period_end: null, date: "2026-04-10" });
    expect(scoreInvoiceCandidate(inv, { ...deposit, transaction_date: "2026-04-20" }, ALIASES).flags.period).toBe(true);
    expect(scoreInvoiceCandidate(inv, { ...deposit, transaction_date: "2026-04-09" }, ALIASES).flags.period).toBe(false);
  });

  it("awards llc only on an exact llc_id match", () => {
    expect(scoreInvoiceCandidate(invoice({ llc_id: "LLC-0002" }), deposit, ALIASES).flags.llc).toBe(false);
    expect(scoreInvoiceCandidate(invoice({ llc_id: null }), { ...deposit, llc_id: null }, ALIASES).flags.llc).toBe(false);
  });

  it("scores a nothing-in-common invoice at zero", () => {
    const inv = invoice({ balance: 99, llc_id: "LLC-0002", payer_alias_id: "pa-pp", period_start: "2020-01-01", period_end: "2020-01-31", date: "2020-01-01" });
    expect(scoreInvoiceCandidate(inv, deposit, ALIASES).score).toBe(0);
  });
});

// ── Period-distance guard ───────────────────────────────────────────────────
// Deposits run Jan–Jun 2026; the OPEN invoices sit in May–Aug 2026. Rents recur
// at identical amounts, so without this guard the +100 exact-balance weight let
// a January deposit rank an August invoice first, badged "exact amount" and
// pre-selected. Live case: $2,000 / 2026-01-05 → LLC0001-INV-2026-0066,
// period 2026-08-01 → 2026-08-31.
describe("scoreInvoiceCandidate — period mismatch", () => {
  const janDeposit = { ...deposit, amount: 2000, transaction_date: "2026-01-05", description: "DEPOSIT" };
  const augInvoice = invoice({
    id: "inv-aug",
    number: "LLC0001-INV-2026-0066",
    balance: 2000,
    period_start: "2026-08-01",
    period_end: "2026-08-31",
    date: "2026-08-01",
  });

  it("flags the confirmed Jan-deposit / Aug-invoice pairing and drives it negative", () => {
    const { score, flags, daysEarly } = scoreInvoiceCandidate(augInvoice, janDeposit, ALIASES);
    expect(flags.periodMismatch).toBe(true);
    expect(flags.exact).toBe(true);       // the amount really does match — that was the trap
    expect(daysEarly).toBe(208);
    expect(score).toBeLessThan(0);
  });

  it("ranks an exact-but-8-months-future invoice BELOW a close-but-same-period one", () => {
    const samePeriodClose = invoice({
      id: "inv-jan",
      balance: 1990,                      // within 1% of $2,000 — "close", not exact
      period_start: "2026-01-01",
      period_end: "2026-01-31",
      date: "2026-01-01",
    });
    const ranked = rankInvoiceCandidates([augInvoice, samePeriodClose], janDeposit, ALIASES);
    expect(ranked[0].invoice.id).toBe("inv-jan");
    expect(ranked[1].invoice.id).toBe("inv-aug");
    expect(ranked[1].score).toBeLessThan(ranked[0].score);
  });

  it("keeps mismatched rows in the list — a genuine prepayment must stay reachable", () => {
    const ranked = rankInvoiceCandidates([augInvoice], janDeposit, ALIASES);
    expect(ranked).toHaveLength(1);
    expect(ranked[0].invoice.id).toBe("inv-aug");
  });

  it("does not flag a deposit landing inside the invoice period", () => {
    const inWindow = { ...janDeposit, transaction_date: "2026-08-10" };
    expect(scoreInvoiceCandidate(augInvoice, inWindow, ALIASES).flags.periodMismatch).toBe(false);
  });

  it("holds the grace boundary: exactly 45 days early is fine, 46 is not", () => {
    const inv = invoice({ period_start: "2026-04-01", period_end: "2026-04-30", date: "2026-04-01" });
    const at = { ...deposit, transaction_date: "2026-02-15" };   // 45 days before Apr 1
    const past = { ...deposit, transaction_date: "2026-02-14" }; // 46 days before Apr 1
    expect(scoreInvoiceCandidate(inv, at, ALIASES).daysEarly).toBe(PERIOD_MISMATCH_GRACE_DAYS);
    expect(scoreInvoiceCandidate(inv, at, ALIASES).flags.periodMismatch).toBe(false);
    expect(scoreInvoiceCandidate(inv, past, ALIASES).daysEarly).toBe(PERIOD_MISMATCH_GRACE_DAYS + 1);
    expect(scoreInvoiceCandidate(inv, past, ALIASES).flags.periodMismatch).toBe(true);
  });

  it("anchors on invoice.date when period_start is null", () => {
    const inv = invoice({ period_start: null, period_end: null, date: "2026-08-01" });
    expect(scoreInvoiceCandidate(inv, janDeposit, ALIASES).flags.periodMismatch).toBe(true);
  });

  it("cannot flag a mismatch when the deposit has no date", () => {
    const { flags, daysEarly } = scoreInvoiceCandidate(augInvoice, { ...janDeposit, transaction_date: null }, ALIASES);
    expect(daysEarly).toBeNull();
    expect(flags.periodMismatch).toBe(false);
  });

  it("subtracts exactly PERIOD_MISMATCH_PENALTY from the positive score", () => {
    const inWindow = scoreInvoiceCandidate(augInvoice, { ...janDeposit, transaction_date: "2026-08-10" }, ALIASES);
    const early = scoreInvoiceCandidate(augInvoice, janDeposit, ALIASES);
    // The in-window read also earns the +20 period term the early one cannot.
    expect(early.score).toBe(inWindow.score - CANDIDATE_WEIGHTS.period - PERIOD_MISMATCH_PENALTY);
  });
});

describe("rankInvoiceCandidates", () => {
  it("sorts by score DESC — the exact match leads, not the newest invoice", () => {
    const newestButWrong = invoice({ id: "inv-new", balance: 500, date: "2026-05-01", period_start: "2026-05-01", period_end: "2026-05-31" });
    const oldExact = invoice({ id: "inv-old", balance: 1444.07, date: "2026-04-01" });
    const ranked = rankInvoiceCandidates([newestButWrong, oldExact], deposit, ALIASES);
    expect(ranked[0].invoice.id).toBe("inv-old");
    expect(ranked[0].flags.exact).toBe(true);
  });

  it("breaks a score tie with the OLDEST invoice date", () => {
    const a = invoice({ id: "a", date: "2026-04-01" });
    const b = invoice({ id: "b", date: "2026-02-01", period_start: "2026-02-01", period_end: "2026-02-28" });
    const ranked = rankInvoiceCandidates([a, b], { ...deposit, transaction_date: "2026-03-01" }, ALIASES);
    expect(ranked.map(r => r.invoice.id)).toEqual(["b", "a"]);
  });

  it("returns [] for an empty pool", () => {
    expect(rankInvoiceCandidates([], deposit, ALIASES)).toEqual([]);
    expect(rankInvoiceCandidates(undefined, deposit, ALIASES)).toEqual([]);
  });
});

describe("soleStrongCandidate", () => {
  it("returns the one row that clears the threshold", () => {
    const ranked = rankInvoiceCandidates([invoice(), invoice({ id: "inv-2", balance: 12 })], deposit, ALIASES);
    expect(soleStrongCandidate(ranked)?.invoice.id).toBe("inv-1");
  });

  it("returns null when two rows tie at the threshold — ambiguity must not auto-pick", () => {
    const ranked = rankInvoiceCandidates(
      [invoice(), invoice({ id: "inv-2", resident_id: "r2" })],
      deposit,
      ALIASES,
    );
    expect(soleStrongCandidate(ranked)).toBeNull();
  });

  it("returns null when nothing is strong", () => {
    const ranked = rankInvoiceCandidates([invoice({ balance: 12 })], deposit, ALIASES);
    expect(soleStrongCandidate(ranked)).toBeNull();
  });

  // The contract, stated independently of the arithmetic: even if a mismatched
  // row somehow scored above the threshold, it must never be auto-selected.
  it("returns null when the only 100+ row is a period mismatch", () => {
    const ranked = [
      { invoice: { id: "inv-future" }, score: STRONG_CANDIDATE_SCORE + 30, flags: { exact: true, periodMismatch: true } },
      { invoice: { id: "inv-weak" }, score: 10, flags: { exact: false, periodMismatch: false } },
    ];
    expect(soleStrongCandidate(ranked)).toBeNull();
  });

  it("still picks the one clean strong row when a mismatched row also scores high", () => {
    const ranked = [
      { invoice: { id: "inv-future" }, score: STRONG_CANDIDATE_SCORE + 30, flags: { exact: true, periodMismatch: true } },
      { invoice: { id: "inv-good" }, score: STRONG_CANDIDATE_SCORE, flags: { exact: true, periodMismatch: false } },
    ];
    expect(soleStrongCandidate(ranked)?.invoice.id).toBe("inv-good");
  });

  it("never auto-selects the live Jan-deposit / Aug-invoice pairing", () => {
    const janDeposit = { ...deposit, amount: 2000, transaction_date: "2026-01-05", description: "DEPOSIT" };
    const augInvoice = invoice({ id: "inv-aug", balance: 2000, period_start: "2026-08-01", period_end: "2026-08-31", date: "2026-08-01" });
    expect(soleStrongCandidate(rankInvoiceCandidates([augInvoice], janDeposit, ALIASES))).toBeNull();
  });
});
