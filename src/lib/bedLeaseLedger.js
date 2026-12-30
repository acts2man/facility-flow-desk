import { NO_BROWSER_HEADER_CSS } from "@/lib/printChrome";
// Bed-lease payout ledger — pure builders for the "Download ledger" CSV and the
// printable view on BedLeaseDetail. READ-ONLY: nothing here fetches or mutates.
// Callers assemble `rows` from already-loaded data (obligations joined to their
// linked payment + the MC invoice for that resident-month), then hand them here
// for formatting. This is the record handed to a home owner in a "you didn't pay
// me" dispute, so every resident id must already be resolved to a real name.

// Column order shared by the CSV, the print view, and any header rendering.
export const LEDGER_COLUMNS = [
  "Home",
  "Resident",
  "Service Month",
  "Payout Owed",
  "Status",
  "Paid Date",
  "Payment Amount",
  "Payment Reference",
  "MasterCare Billed",
  "MasterCare Paid Us",
];

// Column indices that hold money (right-aligned in print, 2-dp in CSV).
const NUMERIC_COLS = new Set([3, 6, 8, 9]);

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const num2 = (n) => (Number(n) || 0).toFixed(2);

// RFC-4180 style CSV cell: quote when the value contains a comma, quote, or
// newline; double up embedded quotes.
function csvCell(v) {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// A ledger row is a plain object:
//   { home, resident, serviceMonth, payoutOwed, status, paidDate,
//     paymentAmount|null, paymentReference, mcBilled, mcPaidUs }
// Totals: { totalOwed, totalPaid, balance }.

function rowValues(r) {
  return [
    r.home,
    r.resident,
    r.serviceMonth,
    num2(r.payoutOwed),
    r.status,
    r.paidDate || "",
    r.paymentAmount == null ? "" : num2(r.paymentAmount),
    r.paymentReference || "",
    num2(r.mcBilled),
    num2(r.mcPaidUs),
  ];
}

// Build the full CSV text (with a footer totals block).
export function ledgerToCsv(rows, totals) {
  const lines = [LEDGER_COLUMNS.map(csvCell).join(",")];
  for (const r of rows || []) lines.push(rowValues(r).map(csvCell).join(","));
  // Footer: a totals row aligned under Payout Owed / Payment Amount, then an
  // explicit balance line so a non-technical reader sees all three figures.
  lines.push("");
  lines.push(["TOTALS", "", "", num2(totals.totalOwed), "", "", num2(totals.totalPaid), "", "", ""].map(csvCell).join(","));
  lines.push(["Balance owed to home", "", "", num2(totals.balance), "", "", "", "", "", ""].map(csvCell).join(","));
  return lines.join("\r\n");
}

// "<HomeName>_bedlease_ledger_<YYYY-MM-DD>.csv" with a filesystem-safe home name.
export function ledgerFilename(homeName, dateStr) {
  const safe =
    String(homeName || "home").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "home";
  return `${safe}_bedlease_ledger_${dateStr}.csv`;
}

// Self-contained HTML document for the print view (same rows + totals). Opened
// in a fresh window so the app chrome is excluded and window.print() gets a
// clean page.
export function ledgerPrintHtml(rows, totals, homeName, dateStr) {
  const esc = (s) =>
    String(s == null ? "" : s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

  const head = LEDGER_COLUMNS.map(
    (c, i) => `<th class="${NUMERIC_COLS.has(i) ? "num" : ""}">${esc(c)}</th>`,
  ).join("");

  const body = (rows || [])
    .map((r) => {
      const cells = rowValues(r).map((v, i) => {
        if (i === 3) return `<td class="num">${usd.format(Number(r.payoutOwed) || 0)}</td>`;
        if (i === 6) return `<td class="num">${r.paymentAmount == null ? "" : usd.format(Number(r.paymentAmount) || 0)}</td>`;
        if (i === 8) return `<td class="num">${usd.format(Number(r.mcBilled) || 0)}</td>`;
        if (i === 9) return `<td class="num">${usd.format(Number(r.mcPaidUs) || 0)}</td>`;
        return `<td>${esc(v)}</td>`;
      });
      return `<tr>${cells.join("")}</tr>`;
    })
    .join("");

  return `<!doctype html><html><head><meta charset="utf-8">
<title>${esc(homeName)} — Bed Lease Ledger</title>
<style>${NO_BROWSER_HEADER_CSS}
  body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:24px;}
  h1{font-size:18px;margin:0 0 2px;}
  .sub{color:#555;font-size:12px;margin:0 0 16px;}
  table{border-collapse:collapse;width:100%;font-size:12px;}
  th,td{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top;}
  th{background:#f3f4f6;}
  td.num,th.num{text-align:right;white-space:nowrap;}
  tfoot td{font-weight:bold;background:#fafafa;}
  @media print{body{margin:0;}}
</style></head><body>
<h1>${esc(homeName)} — Bed Lease Payout Ledger</h1>
<p class="sub">Generated ${esc(dateStr)} · complete per-resident-month payout record</p>
<table>
<thead><tr>${head}</tr></thead>
<tbody>${body}</tbody>
<tfoot>
<tr><td colspan="3">TOTALS</td><td class="num">${usd.format(totals.totalOwed)}</td><td></td><td></td><td class="num">${usd.format(totals.totalPaid)}</td><td></td><td></td><td></td></tr>
<tr><td colspan="3">Balance owed to home</td><td class="num">${usd.format(totals.balance)}</td><td colspan="6"></td></tr>
</tfoot>
</table></body></html>`;
}
