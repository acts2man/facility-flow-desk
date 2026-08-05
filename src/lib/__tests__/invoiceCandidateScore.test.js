import { describe, it, expect } from "vitest";
import {
  scoreInvoiceCandidate,
  rankInvoiceCandidates,
  soleStrongCandidate,
  CANDIDATE_WEIGHTS,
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
    expect(flags).toEqual({ exact: true, close: false, payer: true, period: true, llc: true });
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
});
