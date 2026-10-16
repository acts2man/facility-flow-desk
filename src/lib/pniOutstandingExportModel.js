import * as XLSX from "xlsx";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { format } from "date-fns";
import { formatCurrency, safeFormat } from "@/lib/financeUtils";
import { exportCSV } from "@/lib/reportExporters";
import { pniRowRecipientStatus } from "@/lib/pniRecipient";

// ─────────────────────────────────────────────────────────────────────────────
// PNI Outstanding — grouping + export model.
//
// Mirrors the MasterCare Outstanding export pattern (mastercareExportModel.js):
// one grouping helper shared by the on-screen report and every export so the
// LLC -> Home -> Resident structure and subtotals can never drift between what
// the user sees and what they download.
//
// Source: get_pni_outstanding() — one row per resident with a positive PNI
// balance. Fields used here: resident_name, resident_status, llc_id, llc_name,
// facility_id, facility_name, owed, aging_bucket, age_days, last_txn_date,
// last_statement_date, last_statement_status, recipient_email, needs_statement,
// plus the money breakdown (purchases/deposits/written_off/non_reimbursable).
// ─────────────────────────────────────────────────────────────────────────────

const num = (v) => (typeof v === "number" ? v : Number(v) || 0);

// Strip a leading "#<digits>" home-number prefix, e.g.
// "#15 Abounding Peace Elderly Care" -> "Abounding Peace Elderly Care".
// The "#NN" prefix is internal UI only and must never reach an external doc.
export function cleanFacilityName(name) {
  return String(name || "").replace(/^#\d+\s*/, "").trim() || "Unknown Home";
}

// recipient_email is the PRIVATE-PAY billing profile email (public.pni_recipient_email);
// no profile, no email, or text that is not an address all count as no email.
const hasEmail = (r) => pniRowRecipientStatus(r).state === "ok";
const emailCell = (r, none) => {
  const s = pniRowRecipientStatus(r);
  if (s.state === "ok") return s.email;
  if (s.state === "invalid") return `${s.email} (not an email)`;
  if (s.state === "no_profile") return "(no billing profile)";
  return none;
};

/**
 * Group PNI rows LLC -> Home -> Resident, preserving incoming order within each
 * bucket. Subtotals of `owed` are accumulated at both the Home and LLC level.
 * The leaf residents array holds the raw RPC rows so the page renders every
 * field directly.
 */
export function groupPniRows(rows = []) {
  const llcs = [];
  const llcIndex = new Map();
  const homeIndex = new Map();

  for (const r of rows) {
    const owed = num(r.owed);

    const llcKey = r.llc_id ?? r.llc_name ?? "—";
    let llc = llcIndex.get(llcKey);
    if (!llc) {
      llc = { key: String(llcKey), llc_name: r.llc_name || "Unknown LLC", homes: [], owed: 0 };
      llcIndex.set(llcKey, llc);
      llcs.push(llc);
    }

    const homeKey = `${llcKey}|${r.facility_id ?? r.facility_name ?? "—"}`;
    let home = homeIndex.get(homeKey);
    if (!home) {
      home = {
        key: homeKey,
        facility_id: r.facility_id ?? null,
        home_name: r.facility_name || "Unknown Home",
        residents: [],
        owed: 0,
      };
      homeIndex.set(homeKey, home);
      llc.homes.push(home);
    }

    home.residents.push(r);
    home.owed += owed;
    llc.owed += owed;
  }

  return llcs;
}

// ── Export model ─────────────────────────────────────────────────────────────
// A flat, cleaned-name representation used by every exporter. `homeClean` has
// the "#NN" prefix stripped so no external-facing file leaks the internal label.
export function buildPniExportModel(rows = [], filters = {}) {
  const grouped = groupPniRows(rows);
  const totalOwed = rows.reduce((s, r) => s + num(r.owed), 0);
  return {
    reportDate: format(new Date(), "yyyy-MM-dd"),
    filters: {
      llcLabel: filters.llcLabel ?? "All LLCs",
      agingLabel: filters.agingLabel ?? "All ages",
      needsOnly: !!filters.needsOnly,
      includeDischarged: filters.includeDischarged !== false,
      blockedOnly: !!filters.blockedOnly,
    },
    grouped,
    totalOwed,
  };
}

const baseFilename = (model) => `PNI_Outstanding_${model.reportDate}`;

// ── CSV — one row per resident (LLC + clean Home columns for context) ────────
const CSV_HEADERS = [
  "LLC", "Home", "Resident", "Status", "Purchases", "Deposits", "Written Off",
  "Non-Reimbursable", "Owed", "Aging", "Age (days)", "Oldest Open",
  "Last Purchase", "Last Statement", "Statement Status", "Open Statements",
  "Recipient Email", "Needs Statement",
];

function detailRows(model) {
  const rows = [];
  for (const llc of model.grouped) {
    for (const home of llc.homes) {
      const homeClean = cleanFacilityName(home.home_name);
      for (const r of home.residents) {
        rows.push([
          llc.llc_name,
          homeClean,
          r.resident_name || "",
          r.resident_status || "",
          num(r.purchases).toFixed(2),
          num(r.deposits).toFixed(2),
          num(r.written_off).toFixed(2),
          num(r.non_reimbursable).toFixed(2),
          num(r.owed).toFixed(2),
          r.aging_bucket || "",
          r.age_days ?? "",
          r.oldest_open_date ? safeFormat(r.oldest_open_date) : "",
          r.last_txn_date ? safeFormat(r.last_txn_date) : "",
          r.last_statement_date ? safeFormat(r.last_statement_date) : "",
          r.last_statement_status || "",
          r.open_statement_count ?? "",
          emailCell(r, "(none)"),
          r.needs_statement ? "Yes" : "No",
        ]);
      }
    }
  }
  return rows;
}

export function exportPniCSV(model) {
  exportCSV({ filename: baseFilename(model), headers: CSV_HEADERS, rows: detailRows(model) });
}

// ── Excel — grouped by LLC -> Home with subtotals + grand total ──────────────
export function exportPniXLSX(model) {
  const header = CSV_HEADERS;
  const aoa = [
    ["PNI Outstanding Report"],
    ["Report Date", model.reportDate],
    ["LLC Filter", model.filters.llcLabel],
    ["Aging Filter", model.filters.agingLabel],
    ["Needs statement only", model.filters.needsOnly ? "Yes" : "No"],
    ["Include discharged", model.filters.includeDischarged ? "Yes" : "No"],
    ["Blocked (no email) only", model.filters.blockedOnly ? "Yes" : "No"],
    [],
    header,
  ];
  const boldRowIdx = [];

  for (const llc of model.grouped) {
    boldRowIdx.push(aoa.length);
    aoa.push([`LLC: ${llc.llc_name}`]);
    for (const home of llc.homes) {
      const homeClean = cleanFacilityName(home.home_name);
      boldRowIdx.push(aoa.length);
      aoa.push([`Home: ${homeClean}`]);
      for (const r of home.residents) {
        aoa.push([
          llc.llc_name,
          homeClean,
          r.resident_name || "",
          r.resident_status || "",
          num(r.purchases),
          num(r.deposits),
          num(r.written_off),
          num(r.non_reimbursable),
          num(r.owed),
          r.aging_bucket || "",
          r.age_days ?? "",
          r.oldest_open_date ? safeFormat(r.oldest_open_date) : "",
          r.last_txn_date ? safeFormat(r.last_txn_date) : "",
          r.last_statement_date ? safeFormat(r.last_statement_date) : "",
          r.last_statement_status || "",
          r.open_statement_count ?? "",
          emailCell(r, "(none)"),
          r.needs_statement ? "Yes" : "No",
        ]);
      }
      boldRowIdx.push(aoa.length);
      aoa.push([`Subtotal — ${homeClean}`, "", "", "", "", "", "", "", num(home.owed)]);
    }
    boldRowIdx.push(aoa.length);
    aoa.push([`Subtotal — ${llc.llc_name}`, "", "", "", "", "", "", "", num(llc.owed)]);
    aoa.push([]);
  }
  boldRowIdx.push(aoa.length);
  aoa.push(["GRAND TOTAL OWED", "", "", "", "", "", "", "", num(model.totalOwed)]);

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!cols"] = [
    { wch: 26 }, { wch: 26 }, { wch: 22 }, { wch: 12 }, { wch: 12 }, { wch: 12 },
    { wch: 12 }, { wch: 16 }, { wch: 12 }, { wch: 8 }, { wch: 10 }, { wch: 12 },
    { wch: 14 }, { wch: 14 }, { wch: 16 }, { wch: 14 }, { wch: 30 }, { wch: 14 },
  ];

  const range = XLSX.utils.decode_range(ws["!ref"]);
  const boldSet = new Set(boldRowIdx);
  for (const R of boldSet) {
    for (let C = range.s.c; C <= range.e.c; C++) {
      const addr = XLSX.utils.encode_cell({ r: R, c: C });
      const cell = ws[addr];
      if (!cell) continue;
      cell.s = cell.s || {};
      cell.s.font = { bold: true };
    }
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "PNI Outstanding");
  XLSX.writeFile(wb, `${baseFilename(model)}.xlsx`);
}

// ── PDF — grouped by LLC -> Home (clean names), subtotals + grand total ──────
const PDF_HEAD = [
  ["Resident", "Status", "Owed", "Aging", "Age (days)", "Last Purchase", "Last Statement", "Statement Status", "Recipient Email"],
];

export function exportPniPDF(model) {
  const doc = new jsPDF({ orientation: "landscape" });
  let y = 14;

  doc.setFontSize(14);
  doc.text("Sacramento Senior Care — PNI Outstanding Report", 14, y);
  y += 7;
  doc.setFontSize(9);
  doc.setTextColor(90);
  doc.text(`Report Date: ${model.reportDate}`, 14, y);
  doc.text(
    `Filters — LLC: ${model.filters.llcLabel}   Aging: ${model.filters.agingLabel}` +
      `${model.filters.needsOnly ? "   Needs statement only" : ""}` +
      `${model.filters.includeDischarged ? "" : "   Excluding discharged"}` +
      `${model.filters.blockedOnly ? "   Blocked only" : ""}`,
    14,
    y + 5
  );
  doc.text(`Total Outstanding: ${formatCurrency(model.totalOwed)}`, 14, y + 10);
  doc.setTextColor(0);
  y += 16;

  for (const llc of model.grouped) {
    if (y > doc.internal.pageSize.getHeight() - 30) { doc.addPage(); y = 14; }
    doc.setFontSize(11);
    doc.setFont(undefined, "bold");
    doc.text(`${llc.llc_name}  —  Owed ${formatCurrency(llc.owed)}`, 14, y);
    doc.setFont(undefined, "normal");
    y += 4;

    for (const home of llc.homes) {
      const homeClean = cleanFacilityName(home.home_name);
      if (y > doc.internal.pageSize.getHeight() - 30) { doc.addPage(); y = 14; }
      doc.setFontSize(9.5);
      doc.text(homeClean, 16, y);
      y += 1;

      const body = home.residents.map((r) => [
        r.resident_name || "",
        r.resident_status === "discharged" ? "Discharged" : (r.resident_status || ""),
        formatCurrency(num(r.owed)),
        r.aging_bucket || "n/a",
        r.age_days ?? "—",
        r.last_txn_date ? safeFormat(r.last_txn_date) : "—",
        r.last_statement_date ? safeFormat(r.last_statement_date) : "—",
        r.last_statement_status || "—",
        emailCell(r, "No email"),
      ]);
      const subtotalIdx = body.length;
      body.push([
        { content: "Subtotal", styles: { fontStyle: "bold", halign: "right" } },
        { content: "", styles: {} },
        { content: formatCurrency(home.owed), styles: { fontStyle: "bold" } },
        { content: "", colSpan: 6, styles: {} },
      ]);

      autoTable(doc, {
        head: PDF_HEAD,
        body,
        startY: y + 2,
        styles: { fontSize: 7, cellPadding: 1.5 },
        headStyles: { fillColor: [55, 65, 81] },
        columnStyles: { 2: { halign: "right" }, 4: { halign: "right" } },
        didParseCell: (data) => {
          const r = home.residents[data.row.index];
          if (data.section === "body" && data.row.index === subtotalIdx) {
            data.cell.styles.fillColor = [243, 244, 246];
            return;
          }
          if (data.section !== "body" || !r) return;
          // 90+ aging → red aging + owed emphasis.
          if (r.aging_bucket === "90+" && (data.column.index === 3 || data.column.index === 2)) {
            data.cell.styles.textColor = [185, 28, 28];
          }
          // Missing recipient email → red.
          if (data.column.index === 8 && !hasEmail(r)) {
            data.cell.styles.textColor = [185, 28, 28];
            data.cell.styles.fontStyle = "bold";
          }
          // Needs-statement rows → light amber tint across the row.
          if (r.needs_statement) {
            data.cell.styles.fillColor = data.cell.styles.fillColor || [254, 243, 199];
          }
        },
      });
      y = doc.lastAutoTable.finalY + 6;
    }
    y += 2;
  }

  if (y > doc.internal.pageSize.getHeight() - 20) { doc.addPage(); y = 14; }
  doc.setFontSize(10);
  doc.setFont(undefined, "bold");
  doc.text(`GRAND TOTAL OUTSTANDING: ${formatCurrency(model.totalOwed)}`, 14, y);
  doc.setFont(undefined, "normal");

  doc.save(`${baseFilename(model)}.pdf`);
}
