import * as XLSX from "xlsx";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { format } from "date-fns";
import { formatCurrency, safeFormat, displayInvoiceNumber } from "@/lib/financeUtils";
import { exportCSV } from "@/lib/reportExporters";

// ─────────────────────────────────────────────────────────────────────────────
// MasterCare EXTERNAL export model + masked exporters.
//
// This is the single masking choke point. Every downloadable file (CSV / Excel /
// PDF) AND the on-screen "MasterCare (external)" preview are built from the model
// produced here, so the masking rules below can never be bypassed by one format:
//
//   • NO LLC legal/entity or owner name anywhere — the LLC grouping layer is
//     removed entirely. Grouping is by HOME only.
//   • NO home number — a leading "#<digits>" prefix is stripped from home_name.
//   • Grouping: HOME (keyed by facility_id for integrity, displayed with the
//     cleaned home name) → resident → chronological invoices (incoming order).
//
// Keep this module dependency-light so a future email feature can reuse the same
// model + exporters.
// ─────────────────────────────────────────────────────────────────────────────

const num = (v) => (typeof v === "number" ? v : Number(v) || 0);

// All bed-lease homes (is_bed_lease = true) belong to ONE billing entity
// (Sacramento Senior Care LLC, LLC-0013) even though they are physically located
// in differently-named homes. For MasterCare they collapse into a single group;
// each resident's physical home is appended to their display line instead of
// becoming its own group. The external header carries NO LLC code / owner name.
const BED_LEASE_KEY = "__bed_lease__";
const BED_LEASE_EXTERNAL_HEADER = "Sacramento Senior Care — Bed Lease";

// Strip a leading "#<digits>" home-number prefix, e.g.
// "#15 Abounding Peace Elderly Care" -> "Abounding Peace Elderly Care".
export function cleanHomeName(name) {
  return String(name || "").replace(/^#\d+\s*/, "").trim() || "Unknown Home";
}

// Format a 'YYYY-MM-DD' date-only string as 'MM/DD/YYYY' by splitting the parts
// directly. Do NOT route through `new Date(...)` — that interprets date-only
// values as UTC midnight and shifts them by the local timezone (e.g. 2026-03-01
// would render as 02/28). Returns "" for anything that isn't a YYYY-MM-DD string.
function fmtPeriod(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ""));
  return m ? `${m[2]}/${m[3]}/${m[1]}` : "";
}

// External/MasterCare memo normalization (DISPLAY ONLY — never written back).
// - Blank, "auto-generated" boilerplate, or QB-import boilerplate (memos
//   containing "imported from qb export") -> a clean "Billing for <start>-<end>"
//   string (or "" when either period bound is missing — never print the
//   boilerplate text).
// - Any human-written note is preserved verbatim.
export function normalizeExternalMemo(rawMemo, periodStart, periodEnd) {
  const raw = String(rawMemo || "").trim();
  const lower = raw.toLowerCase();
  if (raw === "" || lower.startsWith("auto-generated") || lower.includes("imported from qb export")) {
    const start = fmtPeriod(periodStart);
    const end = fmtPeriod(periodEnd);
    if (!start || !end) return "";
    return `Billing for ${start}-${end}`;
  }
  return raw;
}

// Status label — mirrors the on-screen internal status, masking-safe (no entity
// info). Single source of truth shared by preview + all exporters.
export function maskedStatus(r) {
  if (r.is_past_due) return "Past Due";
  if (r.is_due_soon) return "Due Soon";
  if (r.has_no_due_date) return "No Due Date";
  return "Current";
}

// ── Per-invoice payment status (display-only) ────────────────────────────────
// The RPC returns four payment fields per invoice row (payment_status,
// payment_count, last_payment_date, payment_detail). These helpers are the
// single source of truth for how those fields render on screen AND in every
// export, so MasterCare always sees the payments already applied to an invoice
// and never double-pays. They accept BOTH the raw RPC row (uses `amount_paid`)
// and the masked model invoice (uses `paid`) so the internal + external views
// share one implementation.

// Timezone-safe 'YYYY-MM-DD' -> 'MM/DD/YYYY' (see fmtPeriod — do NOT route a
// date-only value through new Date(), which shifts a day in Pacific time).
export function fmtMDY(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ""));
  return m ? `${m[2]}/${m[3]}/${m[1]}` : "";
}

// Human label for the raw payment_status enum ('unpaid' | 'partial' |
// 'overpaid'). Used in the CSV/Excel "Payment Status" column.
export function paymentStatusLabel(status) {
  switch (String(status || "")) {
    case "partial": return "Partial";
    case "overpaid": return "Overpaid";
    case "unpaid": return "Unpaid";
    default: return status ? String(status) : "";
  }
}

// Badge descriptor for the on-screen row, or null when nothing should be
// badged (no payments applied). Amber = partial payment, blue = overpaid.
export function paymentBadge(inv) {
  if (num(inv.payment_count) <= 0) return null;
  if (inv.payment_status === "partial") {
    return { label: "PARTIAL PAYMENT", className: "bg-amber-100 text-amber-800 border-amber-200" };
  }
  if (inv.payment_status === "overpaid") {
    return { label: "OVERPAID", className: "bg-blue-100 text-blue-800 border-blue-200" };
  }
  return null;
}

// Short per-invoice payment summary shown next to the badge:
// "$X received (N payment(s), last MM/DD/YYYY) · $Y remaining". "" when no
// payments are applied.
export function paymentSummaryLine(inv) {
  const count = num(inv.payment_count);
  if (count <= 0) return "";
  const paid = num(inv.amount_paid ?? inv.paid);
  const last = fmtMDY(inv.last_payment_date);
  const plural = count === 1 ? "payment" : "payments";
  const lastPart = last ? `, last ${last}` : "";
  return `${formatCurrency(paid)} received (${count} ${plural}${lastPart}) · ${formatCurrency(num(inv.balance))} remaining`;
}

/**
 * Build the masked MasterCare export model. Grouped by HOME (facility_id),
 * then resident, then invoices in incoming (chronological) order.
 *
 * @param {Array} rows    get_mastercare_outstanding rows
 * @param {Object} ytd    get_mastercare_ytd row
 * @param {Array} monthly get_mastercare_monthly rows
 * @param {Object} filters { sourceLabel, payerLabel, dueSoonDays }
 */
export function buildMasterCareExportModel(rows = [], ytd = null, monthly = [], filters = {}) {
  const homes = [];
  const homeIndex = new Map();
  const resIndex = new Map();

  let totalOwing = 0;
  let totalPastDue = 0;

  for (const r of rows) {
    const bedLease = !!r.is_bed_lease;
    // All bed-lease rows share one synthetic group key so they collapse under a
    // single header regardless of their physical facility_id.
    const homeKey = bedLease ? BED_LEASE_KEY : String(r.facility_id ?? r.home_name ?? "—");
    let home = homeIndex.get(homeKey);
    if (!home) {
      home = {
        key: homeKey,
        facility_id: bedLease ? null : (r.facility_id ?? null),
        home_name: bedLease ? BED_LEASE_EXTERNAL_HEADER : cleanHomeName(r.home_name),
        isBedLease: bedLease,
        residents: [],
        owing: 0,
        pastDue: 0,
      };
      homeIndex.set(homeKey, home);
      homes.push(home);
    }

    // For bed-lease, residents stay separated by physical home and carry the
    // (masked) home appended to their display name. Non-bed-lease is unchanged.
    const physicalHome = cleanHomeName(r.home_name);
    const resKey = bedLease
      ? `${homeKey}|${r.facility_id ?? physicalHome}|${r.resident_id ?? r.resident_name ?? "—"}`
      : `${homeKey}|${r.resident_id ?? r.resident_name ?? "—"}`;
    let res = resIndex.get(resKey);
    if (!res) {
      const baseName = r.resident_name || "Unknown Resident";
      res = {
        key: resKey,
        resident_name: bedLease ? `${baseName} — ${physicalHome}` : baseName,
        _sortHome: physicalHome,
        _sortName: baseName,
        invoices: [],
        owing: 0,
        pastDue: 0,
      };
      resIndex.set(resKey, res);
      home.residents.push(res);
    }

    const bal = num(r.balance);
    // Masked invoice — ONLY the externally-safe fields are carried forward.
    const invoice = {
      home_name: home.home_name,
      resident_name: res.resident_name,
      invoice_number: r.invoice_number || "",
      invoice_date: r.invoice_date || null,
      memo: normalizeExternalMemo(r.memo, r.period_start, r.period_end),
      total: num(r.total),
      paid: num(r.amount_paid),
      balance: bal,
      due_date: r.due_date || null,
      days_past_due: r.is_past_due ? (r.days_past_due ?? "") : "",
      status: maskedStatus(r),
      is_past_due: !!r.is_past_due,
      // Payment status fields (display-only; masking-safe — no LLC/owner/# info).
      payment_status: r.payment_status || "unpaid",
      payment_count: num(r.payment_count),
      last_payment_date: r.last_payment_date || null,
      payment_detail: r.payment_detail || "",
    };
    res.invoices.push(invoice);

    res.owing += bal;
    home.owing += bal;
    totalOwing += bal;
    if (r.is_past_due) {
      res.pastDue += bal;
      home.pastDue += bal;
      totalPastDue += bal;
    }
  }

  // Within the single bed-lease group, sort residents by physical home, then
  // resident name. (Invoice order stays as incoming/chronological, like other
  // groups; the RPC already orders the bed-lease group last among all groups.)
  for (const home of homes) {
    if (home.isBedLease) {
      home.residents.sort(
        (a, b) => a._sortHome.localeCompare(b._sortHome) || a._sortName.localeCompare(b._sortName)
      );
    }
  }

  const monthlyModel = (monthly || []).map((m) => ({
    month_label: m.month_label,
    billed: num(m.billed_total),
    collected: num(m.collected_total),
    net: num(m.net_total),
  }));
  const monthlyTotals = monthlyModel.reduce(
    (t, m) => ({ billed: t.billed + m.billed, collected: t.collected + m.collected, net: t.net + m.net }),
    { billed: 0, collected: 0, net: 0 }
  );

  return {
    reportDate: format(new Date(), "yyyy-MM-dd"),
    reportYear: ytd?.report_year ?? new Date().getFullYear(),
    filters: {
      sourceLabel: filters.sourceLabel ?? "All",
      payerLabel: filters.payerLabel ?? "All MasterCare",
      dueSoonDays: filters.dueSoonDays ?? 7,
    },
    homes,
    totalOwing,
    totalPastDue,
    ytd: {
      billed: num(ytd?.ytd_billed_total),
      collected: num(ytd?.ytd_collected_total),
      net: num(ytd?.ytd_net),
    },
    monthly: monthlyModel,
    monthlyTotals,
  };
}

const baseFilename = (model) => `MasterCare_Outstanding_${model.reportDate}`;

// Flat invoice rows (one per invoice) for CSV. Masked, home-grouped order.
const CSV_HEADERS = [
  "Home", "Resident", "Invoice #", "Invoice Date", "Memo",
  "Total", "Paid", "Balance", "Due Date", "Days Past Due", "Status",
  "Payment Status", "Amount Received", "Payments Applied", "Last Payment Date",
  "Payment Detail", "Balance Remaining",
];

function csvRows(model) {
  const rows = [];
  for (const home of model.homes) {
    for (const res of home.residents) {
      for (const inv of res.invoices) {
        rows.push([
          home.home_name,
          res.resident_name,
          inv.invoice_number,
          safeFormat(inv.invoice_date),
          inv.memo,
          inv.total.toFixed(2),
          inv.paid.toFixed(2),
          inv.balance.toFixed(2),
          inv.due_date ? safeFormat(inv.due_date) : "",
          inv.days_past_due === "" ? "" : inv.days_past_due,
          inv.status,
          paymentStatusLabel(inv.payment_status),
          inv.paid.toFixed(2),
          inv.payment_count,
          inv.last_payment_date ? safeFormat(inv.last_payment_date) : "",
          inv.payment_detail,
          inv.balance.toFixed(2),
        ]);
      }
    }
  }
  return rows;
}

// ── CSV — reuses the app's shared exportCSV helper ──────────────────────────
export function exportMasterCareCSV(model) {
  exportCSV({ filename: baseFilename(model), headers: CSV_HEADERS, rows: csvRows(model) });
}

// ── Excel — two sheets, bold subtotal/total rows, tinted past-due rows ──────
// Builds the workbook object (shared by the download path and the email/base64
// path) so the masked content is identical no matter how the file is delivered.
export function buildMasterCareWorkbook(model) {
  const wb = XLSX.utils.book_new();

  // Sheet 1 — Summary (no LLC/owner/number anywhere).
  const summaryAoa = [
    ["MasterCare Outstanding Report"],
    ["Report Date", model.reportDate],
    ["Source Filter", model.filters.sourceLabel],
    ["Payer Filter", model.filters.payerLabel],
    ["Due-Soon Window (days)", model.filters.dueSoonDays],
    [],
    ["Grand Total Owing", model.totalOwing],
    ["Grand Total Past Due", model.totalPastDue],
    [],
    ["YTD Billed", model.ytd.billed],
    ["YTD Collected", model.ytd.collected],
    ["YTD Net", model.ytd.net],
    [],
    [`Monthly Billed vs Collected — ${model.reportYear}`],
    ["Month", "Billed", "Collected", "Net"],
    ...model.monthly.map((m) => [m.month_label, m.billed, m.collected, m.net]),
    ["Total", model.monthlyTotals.billed, model.monthlyTotals.collected, model.monthlyTotals.net],
  ];
  const summaryWs = XLSX.utils.aoa_to_sheet(summaryAoa);
  summaryWs["!cols"] = [{ wch: 30 }, { wch: 16 }, { wch: 16 }, { wch: 16 }];
  XLSX.utils.book_append_sheet(wb, summaryWs, "Summary");

  // Sheet 2 — Outstanding Detail (Home sections; NO LLC layer).
  const header = [
    "Home", "Resident", "Invoice #", "Invoice Date", "Memo",
    "Total", "Paid", "Balance", "Due Date", "Days Past Due", "Status",
    "Payment Status", "Amount Received", "Payments Applied", "Last Payment Date",
    "Payment Detail", "Balance Remaining",
  ];
  const aoa = [header];
  const boldRowIdx = [];
  const tintRowIdx = [];   // past-due rows (red tint)
  const amberRowIdx = [];  // partial-payment rows (amber tint) — red wins if both
  const blankRow = () => aoa.push([]);

  for (const home of model.homes) {
    boldRowIdx.push(aoa.length);
    aoa.push([`Home: ${home.home_name}`]);
    for (const res of home.residents) {
      for (const inv of res.invoices) {
        if (inv.is_past_due) tintRowIdx.push(aoa.length);
        else if (inv.payment_status === "partial" && num(inv.payment_count) > 0) amberRowIdx.push(aoa.length);
        aoa.push([
          home.home_name,
          res.resident_name,
          displayInvoiceNumber(inv.invoice_number),
          safeFormat(inv.invoice_date),
          inv.memo,
          inv.total,
          inv.paid,
          inv.balance,
          inv.due_date ? safeFormat(inv.due_date) : "",
          inv.days_past_due === "" ? "" : inv.days_past_due,
          inv.status,
          paymentStatusLabel(inv.payment_status),
          inv.paid,
          num(inv.payment_count),
          inv.last_payment_date ? safeFormat(inv.last_payment_date) : "",
          inv.payment_detail,
          inv.balance,
        ]);
      }
    }
    boldRowIdx.push(aoa.length);
    aoa.push([`Subtotal — ${home.home_name}`, "", "", "", "", "", "", home.owing, "", `Past Due: ${formatCurrency(home.pastDue)}`, ""]);
    blankRow();
  }
  boldRowIdx.push(aoa.length);
  aoa.push(["GRAND TOTAL OWING", "", "", "", "", "", "", model.totalOwing, "", `Past Due: ${formatCurrency(model.totalPastDue)}`, ""]);

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!cols"] = [
    { wch: 26 }, { wch: 22 }, { wch: 18 }, { wch: 12 }, { wch: 30 },
    { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 12 },
    { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 16 }, { wch: 42 }, { wch: 16 },
  ];

  const range = XLSX.utils.decode_range(ws["!ref"]);
  const boldSet = new Set(boldRowIdx);
  const tintSet = new Set(tintRowIdx);
  const amberSet = new Set(amberRowIdx);
  for (let R = range.s.r; R <= range.e.r; R++) {
    const isBold = boldSet.has(R);
    const isTint = tintSet.has(R);
    const isAmber = !isTint && amberSet.has(R);
    if (!isBold && !isTint && !isAmber) continue;
    for (let C = range.s.c; C <= range.e.c; C++) {
      const addr = XLSX.utils.encode_cell({ r: R, c: C });
      const cell = ws[addr];
      if (!cell) continue;
      cell.s = cell.s || {};
      if (isBold) cell.s.font = { bold: true };
      if (isTint) cell.s.fill = { patternType: "solid", fgColor: { rgb: "FFF1F0" } };
      else if (isAmber) cell.s.fill = { patternType: "solid", fgColor: { rgb: "FEF3C7" } };
    }
  }
  XLSX.utils.book_append_sheet(wb, ws, "Outstanding Detail");

  return wb;
}

export function exportMasterCareXLSX(model) {
  XLSX.writeFile(buildMasterCareWorkbook(model), `${baseFilename(model)}.xlsx`);
}

// Base64 of the masked Excel workbook — for the email send path (edge function
// attaches it). Same workbook the download produces.
export function masterCareXLSXBase64(model) {
  return XLSX.write(buildMasterCareWorkbook(model), { type: "base64", bookType: "xlsx" });
}

// ── PDF — header, KPI line, per-home sections, grand total, monthly table ───
const PAST_DUE_FILL = [255, 241, 240]; // matches the on-screen / xlsx tint

// Builds the jsPDF document (shared by the download path and the email/base64
// path) so the masked content is identical no matter how the file is delivered.
export function buildMasterCarePDFDoc(model) {
  const doc = new jsPDF({ orientation: "landscape" });
  const pageW = doc.internal.pageSize.getWidth();
  let y = 14;

  doc.setFontSize(14);
  doc.text("Sacramento Senior Care — MasterCare Outstanding Report", 14, y);
  y += 7;
  doc.setFontSize(9);
  doc.setTextColor(90);
  doc.text(`Report Date: ${model.reportDate}`, 14, y);
  doc.text(
    `Filters — Source: ${model.filters.sourceLabel}   Payer: ${model.filters.payerLabel}   Due-soon: ${model.filters.dueSoonDays}d`,
    14,
    y + 5
  );
  doc.text(
    `Total Owing: ${formatCurrency(model.totalOwing)}    Total Past Due: ${formatCurrency(model.totalPastDue)}    ` +
      `YTD Billed: ${formatCurrency(model.ytd.billed)}    YTD Collected: ${formatCurrency(model.ytd.collected)}    YTD Net: ${formatCurrency(model.ytd.net)}`,
    14,
    y + 10
  );
  doc.setTextColor(0);
  y += 16;

  const detailHead = [
    ["Resident", "Invoice #", "Invoice Date", "Memo", "Total", "Paid", "Balance", "Due Date", "Days Past Due", "Status"],
  ];

  for (const home of model.homes) {
    if (y > doc.internal.pageSize.getHeight() - 30) { doc.addPage(); y = 14; }
    doc.setFontSize(11);
    doc.text(home.home_name, 14, y);
    y += 2;

    const body = [];
    const pastDueBodyIdx = new Set();
    for (const res of home.residents) {
      for (const inv of res.invoices) {
        if (inv.is_past_due) pastDueBodyIdx.add(body.length);
        body.push([
          inv.resident_name,
          displayInvoiceNumber(inv.invoice_number),
          safeFormat(inv.invoice_date),
          inv.memo,
          formatCurrency(inv.total),
          formatCurrency(inv.paid),
          formatCurrency(inv.balance),
          inv.due_date ? safeFormat(inv.due_date) : "—",
          inv.days_past_due === "" ? "—" : String(inv.days_past_due),
          inv.status,
        ]);
        // Key line MasterCare reads to avoid duplicate payments: an itemized
        // sub-line spanning the full width under any invoice that has payments.
        if (num(inv.payment_count) > 0) {
          body.push([
            {
              content: `Payments received: ${inv.payment_detail || "—"} — ${formatCurrency(inv.balance)} remaining`,
              colSpan: 10,
              styles: {
                fontStyle: "italic",
                fontSize: 6.5,
                textColor: [120, 80, 0],
                fillColor: [255, 249, 235],
              },
            },
          ]);
        }
      }
    }
    // Per-home subtotal row.
    const subtotalIdx = body.length;
    body.push([
      { content: `Subtotal — ${home.home_name}`, colSpan: 6, styles: { fontStyle: "bold", halign: "right" } },
      { content: formatCurrency(home.owing), styles: { fontStyle: "bold" } },
      { content: `Past Due: ${formatCurrency(home.pastDue)}`, colSpan: 3, styles: { fontStyle: "bold" } },
    ]);

    autoTable(doc, {
      head: detailHead,
      body,
      startY: y + 2,
      styles: { fontSize: 7, cellPadding: 1.5 },
      headStyles: { fillColor: [55, 65, 81] },
      columnStyles: {
        4: { halign: "right" }, 5: { halign: "right" }, 6: { halign: "right" }, 8: { halign: "right" },
      },
      didParseCell: (data) => {
        if (data.section === "body" && pastDueBodyIdx.has(data.row.index)) {
          data.cell.styles.fillColor = PAST_DUE_FILL;
        }
        if (data.section === "body" && data.row.index === subtotalIdx) {
          data.cell.styles.fillColor = [243, 244, 246];
        }
      },
    });
    y = doc.lastAutoTable.finalY + 8;
  }

  // Grand total.
  if (y > doc.internal.pageSize.getHeight() - 20) { doc.addPage(); y = 14; }
  doc.setFontSize(10);
  doc.setFont(undefined, "bold");
  doc.text(
    `GRAND TOTAL OWING: ${formatCurrency(model.totalOwing)}      TOTAL PAST DUE: ${formatCurrency(model.totalPastDue)}`,
    14,
    y
  );
  doc.setFont(undefined, "normal");
  y += 8;

  // Monthly billed-vs-collected as the final section.
  if (y > doc.internal.pageSize.getHeight() - 40) { doc.addPage(); y = 14; }
  doc.setFontSize(11);
  doc.text(`Monthly Billed vs Collected — ${model.reportYear}`, 14, y);
  autoTable(doc, {
    head: [["Month", "Billed", "Collected", "Net"]],
    body: [
      ...model.monthly.map((m) => [m.month_label, formatCurrency(m.billed), formatCurrency(m.collected), formatCurrency(m.net)]),
      [
        { content: "Total", styles: { fontStyle: "bold" } },
        { content: formatCurrency(model.monthlyTotals.billed), styles: { fontStyle: "bold" } },
        { content: formatCurrency(model.monthlyTotals.collected), styles: { fontStyle: "bold" } },
        { content: formatCurrency(model.monthlyTotals.net), styles: { fontStyle: "bold" } },
      ],
    ],
    startY: y + 2,
    styles: { fontSize: 8 },
    headStyles: { fillColor: [55, 65, 81] },
    columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right" } },
    tableWidth: pageW / 2,
  });

  return doc;
}

export function exportMasterCarePDF(model) {
  buildMasterCarePDFDoc(model).save(`${baseFilename(model)}.pdf`);
}

// Base64 of the masked report PDF — for the email send path (edge function
// attaches it). Same document the download produces; strip the data: URI prefix.
export function masterCarePDFBase64(model) {
  return buildMasterCarePDFDoc(model).output("datauristring").split(",")[1];
}

// Stable, dated filenames reused by both the download buttons and the email send.
export function masterCarePDFFilename(model) {
  return `${baseFilename(model)}.pdf`;
}
export function masterCareXLSXFilename(model) {
  return `${baseFilename(model)}.xlsx`;
}
