import { describe, it, expect } from "vitest";
import {
  addDaysISO,
  normalizeMcStatus,
  normalizeProcessDate,
  parseAmount,
  parseRemittanceMatrix,
  parseRemittanceRow,
  parseRemittanceText,
  splitInvoiceNo,
  SKIP_REASONS,
  sumAmounts,
} from "@/lib/mastercareRemittanceParse";

// A real-shaped data row: confirmation | invoice no | resident label |
// process date | currency | amount | method | status.
const dataRow = (over = []) => {
  const base = ["4001459", "P26080402 - 4001459", "A Webb Jul", "8/4/2026", "USD", "7,200.00", "ePayment", "Processed"];
  over.forEach((v, i) => { if (v !== undefined) base[i] = v; });
  return base;
};

describe("splitInvoiceNo", () => {
  it("splits the P batch number from the confirmation number", () => {
    expect(splitInvoiceNo("P26080402 - 4001459")).toEqual({
      batch_ref: "P26080402",
      confirmation_no: "4001459",
    });
  });

  it("tolerates missing spaces and a unicode dash", () => {
    expect(splitInvoiceNo("P26080402-4001459").batch_ref).toBe("P26080402");
    expect(splitInvoiceNo("P26080402 – 4001459").confirmation_no).toBe("4001459");
  });

  it("returns nulls for a facility section header or any non-invoice text", () => {
    expect(splitInvoiceNo("Abounding Peace")).toEqual({ batch_ref: null, confirmation_no: null });
    expect(splitInvoiceNo("")).toEqual({ batch_ref: null, confirmation_no: null });
    expect(splitInvoiceNo("Invoice no.")).toEqual({ batch_ref: null, confirmation_no: null });
  });

  it("keeps the batch number when there is no confirmation suffix", () => {
    expect(splitInvoiceNo("P26080402")).toEqual({ batch_ref: "P26080402", confirmation_no: null });
  });
});

describe("parseAmount", () => {
  it("strips quotes-and-commas thousands and currency symbols", () => {
    expect(parseAmount("7,200.00")).toBe(7200);
    expect(parseAmount("$1,013.50")).toBe(1013.5);
    expect(parseAmount(2635.1)).toBe(2635.1);
  });

  it("reads parens as negative and rejects non-numbers", () => {
    expect(parseAmount("(250.00)")).toBe(-250);
    expect(parseAmount("Amount")).toBeNull();
    expect(parseAmount("")).toBeNull();
    expect(parseAmount(null)).toBeNull();
  });
});

describe("normalizeProcessDate", () => {
  it("converts M/D/YYYY to ISO without a timezone shift", () => {
    expect(normalizeProcessDate("8/4/2026")).toBe("2026-08-04");
    expect(normalizeProcessDate("12/31/2026")).toBe("2026-12-31");
    // A UTC-parsed 3/1 would come back as 2/28 in Pacific — must not happen.
    expect(normalizeProcessDate("3/1/2026")).toBe("2026-03-01");
  });

  it("accepts 2-digit years, ISO strings, and Date objects", () => {
    expect(normalizeProcessDate("8/4/26")).toBe("2026-08-04");
    expect(normalizeProcessDate("2026-08-04")).toBe("2026-08-04");
    expect(normalizeProcessDate(new Date(2026, 7, 4))).toBe("2026-08-04");
  });

  it("returns null for anything unreadable", () => {
    expect(normalizeProcessDate("A Webb Jul")).toBeNull();
    expect(normalizeProcessDate("")).toBeNull();
    expect(normalizeProcessDate("13/45/2026")).toBeNull();
  });
});

describe("addDaysISO", () => {
  it("adds calendar days and rolls month/year boundaries", () => {
    expect(addDaysISO("2026-08-04", 5)).toBe("2026-08-09");
    expect(addDaysISO("2026-08-30", 5)).toBe("2026-09-04");
    expect(addDaysISO("2026-12-30", 5)).toBe("2027-01-04");
  });

  it("crosses the DST boundary without losing a day", () => {
    expect(addDaysISO("2026-11-01", 5)).toBe("2026-11-06");
    expect(addDaysISO("2026-03-06", 5)).toBe("2026-03-11");
  });

  it("returns null for a non-ISO input", () => {
    expect(addDaysISO("8/4/2026", 5)).toBeNull();
    expect(addDaysISO(null, 5)).toBeNull();
  });
});

describe("normalizeMcStatus", () => {
  it("canonicalizes Processed / Scheduled and passes anything else through", () => {
    expect(normalizeMcStatus("processed")).toBe("Processed");
    expect(normalizeMcStatus(" SCHEDULED ")).toBe("Scheduled");
    expect(normalizeMcStatus("Voided")).toBe("Voided");
    expect(normalizeMcStatus("")).toBeNull();
  });
});

describe("parseRemittanceRow", () => {
  it("parses a valid row by POSITION, not by header name", () => {
    const { ok, row } = parseRemittanceRow(dataRow());
    expect(ok).toBe(true);
    expect(row).toMatchObject({
      batch_ref: "P26080402",
      confirmation_no: "4001459",
      invoice_label: "A Webb Jul",
      process_date: "2026-08-04",
      amount: 7200,
      payment_method: "ePayment",
      mc_status: "Processed",
    });
  });

  it("skips a single-cell facility section header", () => {
    expect(parseRemittanceRow(["Abounding Peace"])).toEqual({
      ok: false,
      reason: SKIP_REASONS.SECTION_HEADER,
    });
    expect(parseRemittanceRow(["Golden Legacy", "", "", "", "", "", "", ""])).toEqual({
      ok: false,
      reason: SKIP_REASONS.SECTION_HEADER,
    });
  });

  it("skips a repeated column-header row", () => {
    const header = ["Confirmation no.", "Invoice no.", "", "Process date", "Currency", "Amount", "Payment method", "Status"];
    expect(parseRemittanceRow(header)).toEqual({ ok: false, reason: SKIP_REASONS.COLUMN_HEADER });
  });

  it("skips a blank row", () => {
    expect(parseRemittanceRow(["", "", ""])).toEqual({ ok: false, reason: SKIP_REASONS.BLANK });
    expect(parseRemittanceRow([])).toEqual({ ok: false, reason: SKIP_REASONS.BLANK });
  });

  it("requires a P batch number in the invoice column", () => {
    expect(parseRemittanceRow(dataRow([undefined, "155135 - 4001459"])))
      .toEqual({ ok: false, reason: SKIP_REASONS.NOT_A_DATA_ROW });
  });

  it("requires a numeric amount", () => {
    expect(parseRemittanceRow(dataRow([undefined, undefined, undefined, undefined, undefined, "n/a"])))
      .toEqual({ ok: false, reason: SKIP_REASONS.INVALID_AMOUNT });
  });

  it("still imports when the resident label sits where a date would be and the date is unreadable", () => {
    const { ok, row } = parseRemittanceRow(dataRow([undefined, undefined, "A Webb Jul", "A Webb Jul"]));
    expect(ok).toBe(true);
    expect(row.invoice_label).toBe("A Webb Jul");
    expect(row.process_date).toBeNull();
  });

  it("falls back to the confirmation column when the invoice cell has no suffix", () => {
    const { row } = parseRemittanceRow(dataRow([" 4001459 ", "P26080402"]));
    expect(row.confirmation_no).toBe("4001459");
  });
});

describe("parseRemittanceMatrix", () => {
  const matrix = [
    ["Confirmation no.", "Invoice no.", "", "Process date", "Currency", "Amount", "Payment method", "Status"],
    ["Abounding Peace"],
    dataRow(),
    [],
    dataRow(["4921171", "P26080602 - 4921171", "A Marshall Feb2", "8/7/2026", "USD", "2,635.10", "ePayment", "Scheduled"]),
    ["Golden Legacy"],
    ["Confirmation no.", "Invoice no.", "", "Process date", "Currency", "Amount", "Payment method", "Status"],
    dataRow(["4916565", "P26080602 - 4916565", "W Mayle Jul", "8/7/2026", "USD", "5,830.20", "ePayment", "Scheduled"]),
    ["Total", "", "", "", "", "15,665.30"],
  ];

  const result = parseRemittanceMatrix(matrix);

  it("keeps only the real data rows", () => {
    expect(result.rows).toHaveLength(3);
    expect(result.rows.map((r) => r.confirmation_no)).toEqual(["4001459", "4921171", "4916565"]);
    expect(sumAmounts(result.rows)).toBeCloseTo(15665.3, 2);
  });

  it("records why every other line was skipped, and never reports blank lines", () => {
    const reasons = result.skipped.map((s) => s.reason);
    expect(reasons.filter((r) => r === SKIP_REASONS.COLUMN_HEADER)).toHaveLength(2);
    expect(reasons.filter((r) => r === SKIP_REASONS.SECTION_HEADER)).toHaveLength(2);
    // The "Total" footer has an amount but no P-batch invoice number.
    expect(reasons).toContain(SKIP_REASONS.NOT_A_DATA_ROW);
    expect(reasons).not.toContain(SKIP_REASONS.BLANK);
  });

  it("drops a line repeated within the same file and counts it", () => {
    const dup = parseRemittanceMatrix([dataRow(), dataRow()]);
    expect(dup.rows).toHaveLength(1);
    expect(dup.duplicateInFileCount).toBe(1);
  });

  it("warns about an unreadable process date instead of dropping the line", () => {
    const warned = parseRemittanceMatrix([dataRow([undefined, undefined, undefined, "not a date"])]);
    expect(warned.rows).toHaveLength(1);
    expect(warned.warnings).toHaveLength(1);
    expect(warned.warnings[0].line).toBe(1);
  });
});

describe("parseRemittanceText", () => {
  it("parses a tab-separated paste", () => {
    const text = [
      "Confirmation no.\tInvoice no.\t\tProcess date\tCurrency\tAmount\tPayment method\tStatus",
      "Abounding Peace",
      "4001459\tP26080402 - 4001459\tA Webb Jul\t8/4/2026\tUSD\t7200.00\tePayment\tProcessed",
      "",
      "4921171\tP26080602 - 4921171\tA Marshall Feb2\t8/7/2026\tUSD\t2635.10\tePayment\tScheduled",
    ].join("\n");
    const { rows } = parseRemittanceText(text);
    expect(rows).toHaveLength(2);
    expect(rows[0].invoice_label).toBe("A Webb Jul");
    expect(rows[1].amount).toBe(2635.1);
  });

  it("parses a comma-separated paste with quoted thousands", () => {
    const text = [
      'Confirmation no.,Invoice no.,,Process date,Currency,Amount,Payment method,Status',
      '4001459,P26080402 - 4001459,A Webb Jul,8/4/2026,USD,"7,200.00",ePayment,Processed',
    ].join("\n");
    const { rows } = parseRemittanceText(text);
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBe(7200);
    expect(rows[0].mc_status).toBe("Processed");
  });

  it("returns an empty result for empty input", () => {
    expect(parseRemittanceText("")).toEqual({ rows: [], skipped: [], warnings: [], duplicateInFileCount: 0 });
    expect(parseRemittanceText("   \n  ").rows).toEqual([]);
  });
});
