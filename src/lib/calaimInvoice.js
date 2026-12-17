// ASC CalAIM invoice (ECM and Community Supports Invoice Claim Form), billed to A Senior Connection (ASC).
// Rules come from ASC's "Invoicing Instructions and Conditions" (07-31-26): one member and one billing period per
// invoice; dates must match the CalAIM Billing Summary exactly; charge = count x cost; unique invoice number.
// Pure helpers only (no network, no storage) so the screen and the tests share one definition.

export const CALAIM_SUBMIT = {
  email: "accounting@aseniorconnection.com",
  mail: ["A Senior Connection", "4005 Manzanita Ave #6-114", "Carmichael, CA 95608"],
};

export const CALAIM_BLANK_LINES = 4;

export function emptyLine() {
  return { start: "", end: "", service: "", diagnosis: "n/a", modifiers: "n/a", count: "", cost: "" };
}

const num = (v) => {
  const n = parseFloat(String(v ?? "").replace(/[$,]/g, ""));
  return Number.isFinite(n) ? n : 0;
};

export const money = (n) =>
  "$ " + (Math.round(num(n) * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Charge amount = count/units x cost. A credit line may carry a negative count or cost.
export function lineCharge(line) {
  return Math.round(num(line.count) * num(line.cost) * 100) / 100;
}

export function invoiceTotal(lines) {
  return Math.round(lines.reduce((s, l) => s + lineCharge(l), 0) * 100) / 100;
}

// "JD-02232026": member initials + billing-period start (MMDDYYYY). Suggestion only; the user can overwrite it.
export function suggestInvoiceNumber(first, last, startIso) {
  const ini = `${(first || "").trim()[0] || ""}${(last || "").trim()[0] || ""}`.toUpperCase();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startIso || "");
  if (!ini || !m) return "";
  return `${ini}-${m[2]}${m[3]}${m[1]}`;
}

export function usDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  return m ? `${m[2]}/${m[3]}/${m[1]}` : "";
}

// Problems ASC rejects the whole invoice for. Returned as plain sentences; empty array = nothing found.
export function invoiceProblems(f, todayIso) {
  const out = [];
  const req = [
    ["tin", "Tax ID (TIN)"], ["email", "Provider email"], ["org", "Provider organization name"], ["address", "Provider address"],
    ["city", "Provider city"], ["state", "Provider state"], ["zip", "Provider ZIP"], ["phone", "Provider phone"],
    ["last", "Member last name"], ["first", "Member first name"], ["dob", "Member date of birth"], ["rcfeAddress", "RCFE address"],
    ["rcfeCity", "RCFE city"], ["rcfeZip", "RCFE ZIP"], ["mcp", "Managed Medi-Cal Provider"], ["invoiceDate", "Invoice date"],
    ["invoiceNumber", "Invoice number"], ["authorizedBy", "ASC staff who authorized approval"],
  ];
  for (const [k, label] of req) if (!String(f[k] ?? "").trim()) out.push(`${label} is required.`);
  const used = (f.lines || []).filter((l) => l.start || l.end || l.service || l.count || l.cost);
  if (!used.length) out.push("Add at least one service line.");
  for (const [i, l] of used.entries()) {
    if (!l.start || !l.end || !l.service || !String(l.count).trim() || !String(l.cost).trim())
      out.push(`Line ${i + 1} is missing a date, service name, count or cost.`);
    if (l.start && l.end && l.end < l.start) out.push(`Line ${i + 1}: end date is before the start date.`);
  }
  // One billing period per invoice: every non-credit line must share the same dates.
  const billable = used.filter((l) => lineCharge(l) >= 0 && l.start && l.end);
  if (new Set(billable.map((l) => `${l.start}|${l.end}`)).size > 1)
    out.push("Only one billing period per invoice. Use a separate invoice for each period.");
  if (todayIso && billable.some((l) => l.end > todayIso))
    out.push("A service end date is in the future. ASC rejects invoices for periods that have not ended.");
  return out;
}

export function calaimText(f) {
  const lines = (f.lines || []).filter((l) => l.start || l.service || l.count || l.cost);
  return [
    "ECM AND COMMUNITY SUPPORTS INVOICE CLAIM FORM",
    `Submit to: ${CALAIM_SUBMIT.email} (PDF attached)`,
    "",
    "SECTION 1a: BILLING PROVIDER",
    `TIN: ${f.tin}   Email: ${f.email}`,
    `Organization: ${f.org}   DBA: ${f.dba || ""}`,
    `Address: ${f.address}, ${f.city}, ${f.state} ${f.zip}   Phone: ${f.phone}`,
    "",
    "SECTION 2: MEMBER",
    `Name: ${f.last}, ${f.first}   DOB: ${usDate(f.dob)}`,
    `RCFE address: ${f.rcfeAddress}, ${f.rcfeCity}, CA ${f.rcfeZip}`,
    "",
    "SECTION 3: SERVICE AND BILLING",
    `Managed Medi-Cal Provider: ${f.mcp}`,
    ...lines.map((l, i) => `${i + 1}. ${usDate(l.start)} - ${usDate(l.end)} | ${l.service} | Dx ${l.diagnosis} | Mod ${l.modifiers} | ${l.count} x ${money(l.cost)} = ${money(lineCharge(l))}`),
    `Invoice Amount: ${money(invoiceTotal(f.lines || []))}`,
    "",
    "SECTION 4: ADMINISTRATIVE",
    `Invoice date: ${usDate(f.invoiceDate)}   Invoice #: ${f.invoiceNumber}   Due: ${usDate(f.dueDate)}`,
    `ASC staff who authorized approval: ${f.authorizedBy}`,
  ].join("\n");
}
