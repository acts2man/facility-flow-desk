// ── 1099 Filing (/form-1099-filing): the pure rules ──────────────────────────
// No fetching, no writes, no browser APIs, so every rule here is unit-tested
// (src/lib/__tests__/form1099Filing.test.js). The rows come from
// public.form_1099_filing_rows(year) (migration 20261224210000), one row per
// (paying company, recipient, form type), amount = what THAT company paid.
// Nothing here stores or sums a total for later: every figure is recomputed
// from those rows on each load (docs/PAYMENT_1099_ARCHITECTURE.md §2).
//
// IRIS FORMAT STATUS: the official IRIS CSV templates are downloaded from
// inside the IRIS Taxpayer Portal after an IRS login, and irs.gov could not be
// reached from the session that wrote this file. The column list below is NOT
// the official template header row. It is a data file with the fields the
// IRS 1099 instructions require, in a fixed order, to be copied into the
// official template. IRIS_TEMPLATE_VERIFIED stays false until someone
// compares it with a freshly downloaded template; see docs/IRIS_1099_FORMAT.md.

/** Reporting floor per payee, per payer. Mirror of public.form_1099_threshold(year). */
export function form1099FilingThreshold(year) {
  return Number(year) >= 2026 ? 2000 : 600;
}

export const IRIS_TEMPLATE_VERIFIED = false;
/** Records per CSV file. IRS documents disagree (100 vs 250); 100 fits both. */
export const IRIS_MAX_RECORDS_PER_FILE = 100;

export const FORM_LABEL = {
  nec: "1099-NEC",
  misc_rent: "1099-MISC",
};

export const BOX_LABEL = {
  nec: "Box 1 - Nonemployee compensation",
  misc_rent: "Box 1 - Rents",
};

const digits = (s) => String(s ?? "").replace(/\D/g, "");
const blank = (s) => String(s ?? "").trim() === "";

/** "12-3456789" or "123456789" -> "123456789"; anything else -> null. */
export function normalizeEin(ein) {
  const d = digits(ein);
  return d.length === 9 ? d : null;
}

export function formatEin(ein) {
  const d = normalizeEin(ein);
  return d ? `${d.slice(0, 2)}-${d.slice(2)}` : "";
}

/**
 * Recipient TIN as allowed on a recipient copy: last four only.
 * SSN / ITIN -> XXX-XX-1234, EIN -> XX-XXX1234, unknown type -> *****1234.
 */
export function maskTin(last4, type) {
  const l4 = digits(last4).slice(-4);
  if (l4.length !== 4) return "";
  const t = String(type || "").toLowerCase();
  if (t === "ein") return `XX-XXX${l4}`;
  if (t === "ssn" || t === "itin") return `XXX-XX-${l4}`;
  return `*****${l4}`;
}

/**
 * The company address is one line on llc.principal_address:
 * "street[, suite], city, ST 99999[-9999]". Returns null when it does not
 * split into street / city / state / ZIP.
 */
export function parseUsAddress(text) {
  const parts = String(text || "").split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 3) return null;
  const m = parts[parts.length - 1].match(/^([A-Za-z]{2})\s+(\d{5}(?:-?\d{4})?)$/);
  if (!m) return null;
  const city = parts[parts.length - 2];
  const street = parts.slice(0, -2).join(", ");
  if (!street || !city) return null;
  return { street, city, state: m[1].toUpperCase(), zip: m[2] };
}

export function recipientAddressComplete(row) {
  return !blank(row?.address_street) && !blank(row?.address_city)
    && !blank(row?.address_state) && !blank(row?.address_zip);
}

/**
 * What a recipient row still needs before it can be filed.
 * @returns {{ ready: boolean, missing: string[] }}
 */
export function recipientReadiness(row) {
  const missing = [];
  if (!row?.vendor_id) missing.push("vendor record");
  if (row?.tin_unreadable) missing.push("TIN (re-enter)");
  else if (!row?.has_tin) missing.push("TIN");
  if (!recipientAddressComplete(row)) missing.push("address");
  if (!row?.has_w9) missing.push("W-9");
  return { ready: missing.length === 0, missing };
}

export function statusLabel(readiness) {
  return readiness.ready ? "Ready" : `Missing: ${readiness.missing.join(" / ")}`;
}

/**
 * What the paying company itself still needs. `missing` blocks filing;
 * `warnings` (phone) do not block the upload file but belong on Copy B.
 */
export function payerReadiness(company) {
  const missing = [];
  const warnings = [];
  if (!company?.payer_known) missing.push("company record");
  if (!normalizeEin(company?.payer_ein)) missing.push("EIN");
  if (blank(company?.payer_name)) missing.push("legal name");
  if (!parseUsAddress(company?.payer_address)) missing.push("address");
  if (blank(company?.payer_phone)) warnings.push("phone (printed on Copy B)");
  return { ready: missing.length === 0, missing, warnings };
}

/** Recipient display name: the vendor's legal name, else the report's payee name. */
export function recipientName(row) {
  return String(row?.recipient_legal_name || row?.recipient_name || "").trim();
}

/**
 * Group filing rows by paying company. Only rows at or above the floor are
 * filing recipients; the rest are counted as below the floor.
 */
export function groupByCompany(rows) {
  const map = new Map();
  for (const r of rows || []) {
    const key = r.llc_id || "(none)";
    if (!map.has(key)) {
      map.set(key, {
        llc_id: key,
        payer_name: r.payer_name || null,
        payer_dba: r.payer_dba || null,
        payer_ein: r.payer_ein || null,
        payer_address: r.payer_address || null,
        payer_phone: r.payer_phone || null,
        payer_known: r.payer_known !== false,
        recipients: [],
        belowFloor: 0,
      });
    }
    const c = map.get(key);
    if (r.meets_threshold) c.recipients.push({ ...r, readiness: recipientReadiness(r) });
    else c.belowFloor += 1;
  }
  const companies = [...map.values()].filter((c) => c.recipients.length > 0 || c.belowFloor > 0);
  for (const c of companies) {
    c.payer = payerReadiness(c);
    c.recipients.sort((a, b) => Number(b.amount) - Number(a.amount) || recipientName(a).localeCompare(recipientName(b)));
    c.readyCount = c.recipients.filter((r) => r.readiness.ready).length;
    c.total = c.recipients.reduce((s, r) => s + Number(r.amount || 0), 0);
  }
  return companies.sort((a, b) => String(a.llc_id).localeCompare(String(b.llc_id)));
}

export function companyLabel(c) {
  return c?.payer_name || (c?.llc_id === "(none)" || c?.llc_id === "UNASSIGNED" ? "No company on the payments" : c?.llc_id || "");
}

// ── IRIS data file ──────────────────────────────────────────────────────────

/** Column order of the CRM's IRIS data file. NOT the official template header (see top of file). */
export const IRIS_COLUMNS = [
  "Form Type",
  "Tax Year",
  "Payer TIN Type",
  "Payer TIN",
  "Payer Name",
  "Payer Address",
  "Payer City",
  "Payer State",
  "Payer ZIP",
  "Payer Phone",
  "Recipient TIN Type",
  "Recipient TIN",
  "Recipient Name",
  "Recipient Address",
  "Recipient City",
  "Recipient State",
  "Recipient ZIP",
  "Account Number",
  "Box 1 Amount",
  "Box 4 Federal Income Tax Withheld",
];

/** Name fields: letters, digits, spaces, "&" and "-" (IRS name-line convention; unverified for IRIS). */
export function cleanName(s) {
  return String(s ?? "").replace(/[^A-Za-z0-9&\- ]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Address fields: no commas or quotes (IRIS CSV is sensitive to commas). */
export function cleanAddress(s) {
  return String(s ?? "").replace(/[,"]+/g, " ").replace(/\s+/g, " ").trim();
}

export function money(n) {
  return (Math.round(Number(n || 0) * 100) / 100).toFixed(2);
}

function csvCell(v) {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Build the IRIS data rows for one company.
 * @param company  a groupByCompany() entry
 * @param tins     form_1099_iris_export().rows: [{vendor_id, form_type, tin, tin_type}];
 *                 pass null to build the file WITHOUT recipient TINs
 * @returns {{ rows: string[][], excluded: {name, reason}[] }}
 */
export function buildIrisRows({ company, year, formType, tins }) {
  const payerAddr = parseUsAddress(company.payer_address) || {};
  const tinFor = new Map((tins || []).map((t) => [`${t.vendor_id}|${t.form_type}`, t]));
  const rows = [];
  const excluded = [];
  for (const r of company.recipients) {
    if (r.form_type !== formType) continue;
    const name = recipientName(r);
    if (!r.vendor_id) { excluded.push({ name, reason: "no vendor record" }); continue; }
    if (!recipientAddressComplete(r)) { excluded.push({ name, reason: "address missing" }); continue; }
    const t = tinFor.get(`${r.vendor_id}|${r.form_type}`);
    if (tins && !t) { excluded.push({ name, reason: r.tin_unreadable ? "TIN must be re-entered" : "TIN missing" }); continue; }
    rows.push([
      FORM_LABEL[formType],
      String(year),
      "EIN",
      normalizeEin(company.payer_ein) || "",
      cleanName(company.payer_name),
      cleanAddress(payerAddr.street),
      cleanAddress(payerAddr.city),
      payerAddr.state || "",
      digits(payerAddr.zip),
      digits(company.payer_phone),
      String((t?.tin_type || r.tax_id_type || "")).toUpperCase(),
      t ? digits(t.tin) : "",
      cleanName(name),
      cleanAddress(r.address_street),
      cleanAddress(r.address_city),
      String(r.address_state || "").trim().toUpperCase(),
      digits(r.address_zip),
      "",
      money(r.amount),
      "0.00",
    ]);
  }
  return { rows, excluded };
}

/** Split into files of at most IRIS_MAX_RECORDS_PER_FILE records, each with the header row. */
export function irisCsvFiles(rows, maxPerFile = IRIS_MAX_RECORDS_PER_FILE) {
  const files = [];
  for (let i = 0; i < rows.length; i += maxPerFile) {
    const chunk = rows.slice(i, i + maxPerFile);
    files.push([IRIS_COLUMNS, ...chunk].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n");
  }
  return files;
}

export function irisFileName({ company, year, formType, part, parts, withTins }) {
  const clean = (s) => String(s || "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const suffix = parts > 1 ? `_part${part}of${parts}` : "";
  const kind = withTins ? "IRIS-data" : "IRIS-data-NO-TINS-not-uploadable";
  return `${clean(companyLabel(company))}_${FORM_LABEL[formType]}_${year}_${kind}${suffix}.csv`;
}

// ── Copy B content ──────────────────────────────────────────────────────────

/** Everything printed on one recipient copy. The PDF renderer only lays it out. */
export function buildCopyBContent({ company, recipient, year }) {
  const addr = parseUsAddress(company.payer_address);
  const payerLines = [
    company.payer_name || "",
    ...(company.payer_dba ? [`DBA ${company.payer_dba}`] : []),
    ...(addr ? [addr.street, `${addr.city}, ${addr.state} ${addr.zip}`] : [String(company.payer_address || "").trim()]),
    ...(company.payer_phone ? [String(company.payer_phone).trim()] : []),
  ].filter(Boolean);
  const recipientLines = [
    recipientName(recipient),
    recipient.address_street || "",
    [recipient.address_city, [recipient.address_state, recipient.address_zip].filter(Boolean).join(" ")].filter(Boolean).join(", "),
  ].filter((s) => String(s).trim() !== "");
  return {
    title: `Form ${FORM_LABEL[recipient.form_type]}`,
    copyLabel: "Copy B - For Recipient",
    year: String(year),
    payerLines,
    payerTin: formatEin(company.payer_ein),
    recipientTin: maskTin(recipient.tax_id_last4, recipient.tax_id_type),
    recipientLines,
    boxLabel: BOX_LABEL[recipient.form_type],
    amount: money(recipient.amount),
    withheld: "0.00",
    notice: "This is important tax information and is being furnished to the IRS. "
      + "If you are required to file a return, a negligence penalty or other sanction may be imposed on you "
      + "if this income is taxable and the IRS determines that it has not been reported.",
    disclaimer: "Recipient copy printed by the payer from its records. This is not the official IRS Copy A "
      + "and is not filed with the IRS.",
  };
}
