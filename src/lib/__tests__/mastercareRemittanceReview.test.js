import { describe, it, expect } from "vitest";
import {
  DISMISS_REASONS,
  NEEDS_ATTENTION_STATUSES,
  PARKED_NOTE,
  REVIEW_SCOPE_STATUSES,
  bucketOf,
  buildDismissUpdate,
  buildManualMatchUpdate,
  buildManualPromiseRow,
  buildParkUpdate,
  groupReviewLines,
  isResolved,
  isUnidentified,
  matchesSearch,
  summarizeReviewLines,
} from "@/lib/mastercareRemittanceReview";
import { REMITTANCE_CREATED_BY, REMITTANCE_PTP_STATUS } from "@/lib/mastercareRemittanceImport";
import { isPromise } from "@/lib/ptpStatus";

const line = (over = {}) => ({
  id: "remit-1",
  batch_ref: "P26080402",
  confirmation_no: "4001459",
  invoice_label: "A Webb Jul",
  resident_hint: "webb",
  month_hint: "jul",
  process_date: "2026-08-04",
  expected_arrival_date: "2026-08-09",
  amount: 7200,
  payment_method: "ePayment",
  mc_status: "Processed",
  matched_invoice_id: null,
  match_status: "unmatched",
  match_confidence: null,
  match_notes: null,
  ...over,
});

describe("status constants", () => {
  it("scopes the screen to the leftovers plus the lines already resolved here", () => {
    expect(NEEDS_ATTENTION_STATUSES).toEqual(["review", "unmatched", "none"]);
    expect(REVIEW_SCOPE_STATUSES).toEqual(["review", "unmatched", "none", "manual"]);
  });

  it("offers the four dismissal reasons", () => {
    expect(DISMISS_REASONS).toEqual([
      "Already paid",
      "Duplicate payment",
      "Belongs to closed invoice",
      "Other",
    ]);
  });
});

describe("isUnidentified", () => {
  it("flags the N/A labels MasterCare sends with no resident name", () => {
    expect(isUnidentified(line({ invoice_label: "N/A 4800a" }))).toBe(true);
    expect(isUnidentified(line({ invoice_label: "n/a 3243" }))).toBe(true);
    expect(isUnidentified(line({ invoice_label: "  N/A 7300b" }))).toBe(true);
  });

  it("flags a line the matcher could not derive a hint from", () => {
    expect(isUnidentified(line({ resident_hint: null }))).toBe(true);
  });

  it("leaves a normal labelled line alone", () => {
    expect(isUnidentified(line())).toBe(false);
  });

  it("does not fire on a name that merely starts with the letters", () => {
    expect(isUnidentified(line({ invoice_label: "N Randon Jun", resident_hint: "randon" }))).toBe(false);
  });
});

describe("isResolved", () => {
  it("counts a manual match as resolved", () => {
    expect(isResolved(line({ match_status: "manual" }))).toBe(true);
  });

  it("counts a dismissed / parked line as resolved once it carries the reason", () => {
    expect(isResolved(line({ match_status: "none", match_notes: "Already paid — T. Johnson" }))).toBe(true);
    expect(isResolved(line({ match_status: "none", match_notes: PARKED_NOTE }))).toBe(true);
  });

  it("does not count a bare 'none' with no note — that is still work to do", () => {
    expect(isResolved(line({ match_status: "none", match_notes: null }))).toBe(false);
    expect(isResolved(line({ match_status: "none", match_notes: "   " }))).toBe(false);
  });

  it("does not count the leftovers", () => {
    expect(isResolved(line({ match_status: "review" }))).toBe(false);
    expect(isResolved(line({ match_status: "unmatched" }))).toBe(false);
  });
});

describe("bucketOf / groupReviewLines", () => {
  it("partitions the lines — an unidentifiable line is never also listed as unmatched", () => {
    const lines = [
      line({ id: "a", match_status: "review" }),
      line({ id: "b", match_status: "unmatched" }),
      line({ id: "c", match_status: "unmatched", invoice_label: "N/A 4800a", resident_hint: "n/a 4800a" }),
      line({ id: "d", match_status: "manual" }),
      line({ id: "e", match_status: "none", match_notes: "Duplicate payment — T. Johnson" }),
    ];
    const groups = groupReviewLines(lines);
    expect(groups.review.map((l) => l.id)).toEqual(["a"]);
    expect(groups.unmatched.map((l) => l.id)).toEqual(["b"]);
    expect(groups.unidentified.map((l) => l.id)).toEqual(["c"]);
    expect(groups.resolved.map((l) => l.id)).toEqual(["d", "e"]);
    // Every line lands in exactly one bucket.
    expect(Object.values(groups).flat()).toHaveLength(lines.length);
  });

  it("sends a resolved line to Resolved even when its label is unidentifiable", () => {
    expect(bucketOf(line({ match_status: "manual", invoice_label: "N/A 4800a" }))).toBe("resolved");
  });

  it("treats an ambiguous line whose label is N/A as unidentifiable", () => {
    expect(bucketOf(line({ match_status: "review", invoice_label: "N/A 4800a" }))).toBe("unidentified");
  });

  it("returns empty buckets for no lines", () => {
    expect(groupReviewLines([])).toEqual({ review: [], unmatched: [], unidentified: [], resolved: [] });
    expect(groupReviewLines(undefined)).toEqual({ review: [], unmatched: [], unidentified: [], resolved: [] });
  });
});

describe("matchesSearch", () => {
  const l = line({ invoice_label: "A Webb Jul", confirmation_no: "4001459", amount: 3040.5 });

  it("matches everything on an empty term", () => {
    expect(matchesSearch(l, "")).toBe(true);
    expect(matchesSearch(l, "   ")).toBe(true);
    expect(matchesSearch(l, undefined)).toBe(true);
  });

  it("matches the resident label case-insensitively", () => {
    expect(matchesSearch(l, "webb")).toBe(true);
    expect(matchesSearch(l, "WEBB")).toBe(true);
  });

  it("matches the confirmation number and the batch ref", () => {
    expect(matchesSearch(l, "4001459")).toBe(true);
    expect(matchesSearch(l, "P26080402")).toBe(true);
  });

  it("matches the amount with or without thousands separators", () => {
    expect(matchesSearch(l, "3040.50")).toBe(true);
    expect(matchesSearch(l, "3,040.50")).toBe(true);
  });

  it("rejects a term that appears nowhere", () => {
    expect(matchesSearch(l, "zzz")).toBe(false);
  });
});

describe("summarizeReviewLines", () => {
  it("splits the line and dollar counts into resolved vs still-open", () => {
    const s = summarizeReviewLines([
      line({ id: "a", match_status: "review", amount: 100 }),
      line({ id: "b", match_status: "unmatched", amount: 200.25 }),
      line({ id: "c", match_status: "manual", amount: 300 }),
      line({ id: "d", match_status: "none", match_notes: "Already paid — T", amount: 50.75 }),
    ]);
    expect(s).toEqual({
      total: 4,
      resolvedCount: 2,
      unresolvedCount: 2,
      resolvedTotal: 350.75,
      unresolvedTotal: 300.25,
      grandTotal: 651,
    });
  });

  it("is all zeros with no lines", () => {
    expect(summarizeReviewLines([])).toEqual({
      total: 0,
      resolvedCount: 0,
      unresolvedCount: 0,
      resolvedTotal: 0,
      unresolvedTotal: 0,
      grandTotal: 0,
    });
  });
});

describe("update payloads", () => {
  it("stamps a manual match at high confidence with the user's name", () => {
    expect(buildManualMatchUpdate({ invoiceId: "inv-9", userLabel: "Troy Johnson" })).toEqual({
      matched_invoice_id: "inv-9",
      match_status: "manual",
      match_confidence: "high",
      match_notes: "manually matched by Troy Johnson",
    });
  });

  it("writes the dismissal reason and the user, and touches nothing else", () => {
    expect(buildDismissUpdate({ reason: "Duplicate payment", userLabel: "Troy Johnson" })).toEqual({
      match_status: "none",
      match_notes: "Duplicate payment — Troy Johnson",
    });
  });

  it("falls back to 'Other' / 'unknown user' rather than writing undefined", () => {
    expect(buildDismissUpdate({})).toEqual({
      match_status: "none",
      match_notes: "Other — unknown user",
    });
    expect(buildManualMatchUpdate({ invoiceId: "inv-9" }).match_notes).toBe("manually matched by unknown user");
  });

  it("parks a line with the fixed note", () => {
    expect(buildParkUpdate()).toEqual({ match_status: "none", match_notes: "unidentified — parked" });
  });
});

describe("buildManualPromiseRow", () => {
  const invoice = {
    id: "inv-1",
    number: "LLC01-INV-2026-0042",
    resident_id: "res-1",
    payer_alias_id: "alias-mc-recup",
    llc_id: "LLC-0001",
  };
  const cases = [
    { id: "case-mc", resident_id: "res-1", payer_alias_id: "alias-mc-recup", status: "open", opened_at: "2026-06-01" },
    { id: "case-pp", resident_id: "res-1", payer_alias_id: "alias-private", status: "open", opened_at: "2026-07-01" },
  ];
  const mcAliasIds = new Set(["alias-mc-recup", "alias-mc-long"]);
  const aliasNameById = { "alias-mc-recup": "MasterCare Recuperative", "alias-private": "Private Pay (Full)" };

  const build = (over = {}) =>
    buildManualPromiseRow({ line: line(over), invoice, cases, mcAliasIds, aliasNameById });

  it("carries the invoice's attribution and the remittance's money and dates", () => {
    expect(build()).toEqual({
      collection_case_id: "case-mc",
      resident_id: "res-1",
      payer_alias_id: "alias-mc-recup",
      payer_name: "MasterCare Recuperative",
      llc_id: "LLC-0001",
      invoice_id: "inv-1",
      amount: 7200,
      promise_date: "2026-08-04",
      expected_arrival_date: "2026-08-09",
      status: "recorded",
      mc_remit_status: "processed",
      promise_group_id: "MC-REMIT-P26080402",
      created_by: REMITTANCE_CREATED_BY,
      notes: "Manually matched from MasterCare remittance (P26080402 - 4001459), Processed",
    });
  });

  it("never writes MasterCare's own state into `status` — it belongs in mc_remit_status", () => {
    expect(build({ mc_status: "Scheduled" }).status).toBe(REMITTANCE_PTP_STATUS);
    expect(build({ mc_status: "Scheduled" }).mc_remit_status).toBe("scheduled");
    expect(build({ mc_status: "Processed" }).status).toBe(REMITTANCE_PTP_STATUS);
  });

  // Confirming in Remittance Review must not recreate the phantom promises the
  // import used to write: the money is already sent, so there is nothing to keep.
  it("writes 'recorded', never 'pending', and isPromise() rejects the row", () => {
    expect(build().status).toBe("recorded");
    expect(build().status).not.toBe("pending");
    expect(isPromise(build())).toBe(false);
  });

  it("says 'Manually matched', not 'Auto-imported', so the promise records who decided", () => {
    expect(build().notes.startsWith("Manually matched from MasterCare remittance")).toBe(true);
  });

  it("shares the import's promise group so both paths roll up under one batch", () => {
    expect(build({ batch_ref: "P26080302" }).promise_group_id).toBe("MC-REMIT-P26080302");
  });

  it("rounds the remittance amount to cents", () => {
    expect(build({ amount: 3040.499999 }).amount).toBe(3040.5);
  });

  it("leaves expected arrival null for a Scheduled line the import never dated", () => {
    expect(build({ mc_status: "Scheduled", expected_arrival_date: null }).expected_arrival_date).toBeNull();
  });

  it("leaves the case null when the resident has no collection case", () => {
    expect(
      buildManualPromiseRow({ line: line(), invoice, cases: [], mcAliasIds, aliasNameById })
        .collection_case_id
    ).toBeNull();
  });
});
