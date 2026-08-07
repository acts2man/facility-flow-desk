import { describe, it, expect } from "vitest";
import {
  buildImportBatchId,
  buildPromiseRows,
  expectedArrivalFor,
  pickCollectionCaseId,
  promiseGuardKey,
  REMITTANCE_CREATED_BY,
  toRemittanceInsert,
} from "@/lib/mastercareRemittanceImport";

const MC_LONG = "alias-mc-long";
const MC_RECUP = "alias-mc-recup";
const PRIVATE = "alias-private";
const mcAliasIds = new Set([MC_LONG, MC_RECUP]);

describe("buildImportBatchId", () => {
  it("builds IMP-YYYYMMDD from the report date", () => {
    expect(buildImportBatchId("2026-08-07")).toBe("IMP-20260807");
  });
});

describe("expectedArrivalFor", () => {
  it("gives Processed lines process_date + 5 days", () => {
    expect(expectedArrivalFor({ mc_status: "Processed", process_date: "2026-08-04" })).toBe("2026-08-09");
  });

  it("leaves Scheduled lines null — the money has not been sent", () => {
    expect(expectedArrivalFor({ mc_status: "Scheduled", process_date: "2026-08-04" })).toBeNull();
  });

  it("is null when the process date could not be read", () => {
    expect(expectedArrivalFor({ mc_status: "Processed", process_date: null })).toBeNull();
  });
});

describe("toRemittanceInsert", () => {
  const parsed = {
    batch_ref: "P26080402",
    confirmation_no: "4001459",
    invoice_label: "A Webb Jul",
    process_date: "2026-08-04",
    process_date_raw: "8/4/2026",
    amount: 7200,
    payment_method: "ePayment",
    mc_status: "Processed",
  };

  it("maps the parsed row onto the table columns and stamps the batch", () => {
    const row = toRemittanceInsert(parsed, {
      reportedAt: "2026-08-07",
      sourceFile: "tisha_20260807.xlsx",
      importBatchId: "IMP-20260807",
    });
    expect(row).toEqual({
      batch_ref: "P26080402",
      confirmation_no: "4001459",
      invoice_label: "A Webb Jul",
      process_date: "2026-08-04",
      amount: 7200,
      payment_method: "ePayment",
      mc_status: "Processed",
      expected_arrival_date: "2026-08-09",
      import_batch_id: "IMP-20260807",
      source_file: "tisha_20260807.xlsx",
      reported_at: "2026-08-07",
    });
  });

  it("does not carry the parser's scratch fields into the insert", () => {
    const row = toRemittanceInsert(parsed, { reportedAt: "2026-08-07", importBatchId: "IMP-20260807" });
    expect(row).not.toHaveProperty("process_date_raw");
    expect(row.source_file).toBeNull();
  });
});

describe("pickCollectionCaseId", () => {
  const invoice = { id: "inv-1", resident_id: "res-1", payer_alias_id: MC_LONG };

  it("prefers the case whose payer matches the invoice exactly", () => {
    const cases = [
      { id: "case-recup", resident_id: "res-1", payer_alias_id: MC_RECUP, status: "active", opened_at: "2026-07-01" },
      { id: "case-long", resident_id: "res-1", payer_alias_id: MC_LONG, status: "active", opened_at: "2026-06-01" },
    ];
    expect(pickCollectionCaseId(cases, invoice, mcAliasIds)).toBe("case-long");
  });

  it("falls back to any MasterCare case for that resident", () => {
    const cases = [
      { id: "case-recup", resident_id: "res-1", payer_alias_id: MC_RECUP, status: "active", opened_at: "2026-07-01" },
    ];
    expect(pickCollectionCaseId(cases, invoice, mcAliasIds)).toBe("case-recup");
  });

  it("prefers an open case over a closed one, then the most recently opened", () => {
    const cases = [
      { id: "closed", resident_id: "res-1", payer_alias_id: MC_RECUP, status: "closed", opened_at: "2026-08-01" },
      { id: "open-old", resident_id: "res-1", payer_alias_id: MC_RECUP, status: "active", opened_at: "2026-05-01" },
      { id: "open-new", resident_id: "res-1", payer_alias_id: MC_RECUP, status: "active", opened_at: "2026-07-01" },
    ];
    expect(pickCollectionCaseId(cases, invoice, mcAliasIds)).toBe("open-new");
  });

  it("ignores other residents' cases and non-MasterCare cases", () => {
    const cases = [
      { id: "other-res", resident_id: "res-2", payer_alias_id: MC_LONG, status: "active", opened_at: "2026-07-01" },
      { id: "private", resident_id: "res-1", payer_alias_id: PRIVATE, status: "active", opened_at: "2026-07-01" },
    ];
    expect(pickCollectionCaseId(cases, invoice, mcAliasIds)).toBeNull();
  });

  it("returns null when the resident has no case at all", () => {
    expect(pickCollectionCaseId([], invoice, mcAliasIds)).toBeNull();
  });
});

describe("buildPromiseRows", () => {
  const invoiceById = {
    "inv-1": { id: "inv-1", number: "LLC01-INV-2026-0042", resident_id: "res-1", payer_alias_id: MC_LONG, llc_id: "LLC-0001" },
    "inv-2": { id: "inv-2", number: "LLC01-INV-2026-0043", resident_id: "res-2", payer_alias_id: MC_RECUP, llc_id: "LLC-0001" },
  };
  const cases = [
    { id: "case-1", resident_id: "res-1", payer_alias_id: MC_LONG, status: "active", opened_at: "2026-06-01" },
  ];
  const aliasNameById = { [MC_LONG]: "MasterCare Long-Term", [MC_RECUP]: "MasterCare Recuperative" };

  const remit = (over = {}) => ({
    id: "remit-1",
    batch_ref: "P26080402",
    confirmation_no: "4001459",
    invoice_label: "A Webb Jul",
    process_date: "2026-08-04",
    expected_arrival_date: "2026-08-09",
    amount: 7200,
    mc_status: "Processed",
    matched_invoice_id: "inv-1",
    match_status: "auto",
    ...over,
  });

  const ctx = { invoiceById, cases, mcAliasIds, aliasNameById, existingKeys: new Set() };

  it("builds a pending promise carrying the invoice's resident/payer/LLC", () => {
    const { rows } = buildPromiseRows([remit()], ctx);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      collection_case_id: "case-1",
      resident_id: "res-1",
      payer_alias_id: MC_LONG,
      payer_name: "MasterCare Long-Term",
      llc_id: "LLC-0001",
      invoice_id: "inv-1",
      amount: 7200,
      promise_date: "2026-08-04",
      expected_arrival_date: "2026-08-09",
      status: "pending",
      mc_remit_status: "processed",
      promise_group_id: "MC-REMIT-P26080402",
      created_by: REMITTANCE_CREATED_BY,
      notes: "Auto-imported from MasterCare remittance (P26080402 - 4001459), Processed",
    });
  });

  it("never writes the MasterCare state into status — the Collections UI would read it as broken", () => {
    const { rows } = buildPromiseRows([remit({ mc_status: "Scheduled" })], ctx);
    expect(rows[0].status).toBe("pending");
    expect(rows[0].mc_remit_status).toBe("scheduled");
  });

  it("leaves collection_case_id null when the resident has no MasterCare case", () => {
    const { rows } = buildPromiseRows([remit({ matched_invoice_id: "inv-2" })], ctx);
    expect(rows[0].collection_case_id).toBeNull();
    expect(rows[0].resident_id).toBe("res-2");
  });

  it("skips lines that matched nothing", () => {
    const { rows, skipped } = buildPromiseRows(
      [remit({ matched_invoice_id: null, match_status: "unmatched" })],
      ctx
    );
    expect(rows).toHaveLength(0);
    expect(skipped[0].reason).toBe("no_matched_invoice");
  });

  it("skips a line whose promise already exists for that invoice + amount", () => {
    const existingKeys = new Set([promiseGuardKey("inv-1", 7200)]);
    const { rows, skipped } = buildPromiseRows([remit()], { ...ctx, existingKeys });
    expect(rows).toHaveLength(0);
    expect(skipped[0].reason).toBe("promise_exists");
  });

  it("does not double-create within one run, but keeps a different amount on the same invoice", () => {
    const { rows } = buildPromiseRows(
      [remit(), remit({ id: "remit-2", confirmation_no: "4001460" }), remit({ id: "remit-3", confirmation_no: "4001461", amount: 500 })],
      { ...ctx, existingKeys: new Set() }
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.amount)).toEqual([7200, 500]);
  });
});
