// ── 1099 Payout Statement templates ─────────────────────────────────────────
// One template per paying company (llc.statement_template_id, UNIQUE), so no
// two companies' statements look or read alike. A template decides ONLY how a
// statement looks and how it is worded: the facts (payer legal name + EIN,
// payee, every payout row, the numbers, the footer's meaning) are identical on
// every template — see payoutStatementPdf.js, which renders every field for
// every template.
//
// The ids, in assignment order, are mirrored by the SQL function
// public.payout_statement_template_ids() (migration
// 20261019160330_llc_statement_template.sql). payoutStatementTemplates.test.js
// fails if the two drift, if any two templates share a layout, a title, or a
// column-label set, or if there are fewer templates than companies + 4.
//
// Every template differs from every other in layout (header × info block ×
// table style, a unique triple), title, column labels and footer wording.
// Fonts are the standard PDF fonts only (helvetica / times / courier).

export const HEADER_STYLES = ["split", "centered", "band", "boxed", "rule", "bar"];
export const INFO_STYLES = ["table", "columns", "panel"];
export const TABLE_STYLES = ["striped", "ruled", "grid", "minimal"];

const FONT_PAIRS = [
  { heading: "helvetica", body: "helvetica" },
  { heading: "times", body: "times" },
  { heading: "times", body: "helvetica" },
  { heading: "helvetica", body: "times" },
  { heading: "courier", body: "helvetica" },
  { heading: "helvetica", body: "courier" },
];

// Body / small / heading / title sizes, in points.
const SCALES = [
  { name: "compact", body: 8.5, small: 7, heading: 10, title: 16 },
  { name: "regular", body: 8.75, small: 7.5, heading: 11, title: 18 },
  { name: "roomy", body: 9.25, small: 7.75, heading: 11.5, title: 20 },
];

const ACCENTS = [
  "#1f3a52", "#7a2e2e", "#2c6e49", "#4b3b8f", "#8a5a14", "#0f5f73",
  "#6b2d5c", "#33521f", "#9b3d12", "#24477a", "#5c4a1e", "#2f6464",
  "#7d1f3f", "#3d5a80", "#6a4c93", "#1d6b5f", "#a0522d", "#2e4057",
  "#8b3a62", "#405d27", "#5d3a1a", "#1b4965", "#70362b", "#3a3f8f",
];

const TITLES = [
  "1099 Payout Statement",
  "Contractor Earnings Summary",
  "Independent Contractor Payment Record",
  "Annual Contractor Payment Statement",
  "Statement of Contractor Compensation",
  "Contractor Payout Record",
  "Independent Contractor Earnings Statement",
  "Nonemployee Compensation Summary",
  "Contractor Payment History",
  "Statement of Payments to Contractor",
  "Contractor Compensation Report",
  "Record of Contractor Payouts",
  "Independent Contractor Pay Summary",
  "Contractor Remittance Statement",
  "Summary of Contractor Payments",
  "Contractor Earnings Record",
  "Independent Contractor Compensation Statement",
  "Contractor Disbursement Statement",
  "Payments Issued to Contractor",
  "Contractor Income Summary",
  "Statement of Contractor Earnings",
  "Contractor Payment Ledger Summary",
  "Independent Contractor Payout History",
  "Contractor Fee Payment Statement",
];

// Equivalent terms. Template i takes entry (i + LABEL_STEP[k]·w) mod 8 of pool
// k, where w = floor(i / 8): templates in the same block of 8 differ in EVERY
// label; across blocks the payout-date label (step 0) or the payment-issued
// label (step 1) tells any two apart. The steps skip 4 and 5 so that the first
// templates of block 1 also differ in every label from templates 5 and 6.
const LABEL_POOLS = {
  payoutDate: ["Payout Date", "Scheduled Pay Date", "Pay Date", "Regular Payday", "Scheduled Payout", "Payday", "Standard Pay Date", "Planned Pay Date"],
  issued: ["Payment Issued", "Date Sent", "Funds Released", "Issued On", "Paid Out On", "Released On", "Date Issued", "Sent On"],
  period: ["Period Covered", "Service Period", "Work Period", "Dates of Service", "Pay Period", "Covered Dates", "Service Dates", "Work Dates"],
  days: ["Days", "Days Worked", "Service Days", "No. of Days", "Day Count", "Shift Days", "Days of Service", "Work Days"],
  rate: ["Daily Rate", "Rate / Day", "Day Rate", "Per-Day Rate", "Rate per Day", "Daily Fee", "Fee per Day", "Day Fee"],
  amount: ["Amount", "Gross Amount", "Amount Earned", "Earnings", "Gross Pay", "Compensation", "Amount Paid", "Payment"],
  total: ["Total Paid", "Total Compensation", "Total to Date", "Total Earnings", "Sum of Payments", "Total Amount Paid", "Statement Total", "Total Payments"],
};
const LABEL_KEYS = Object.keys(LABEL_POOLS);
const LABEL_STEP = [0, 1, 2, 3, 6, 7, 1];

const SECTION_POOLS = {
  payer: ["Payer", "Paid By", "Issuing Company", "Paying Company", "Payer of Record", "From", "Company", "Remitted By"],
  payee: ["Payee", "Paid To", "Contractor", "Recipient", "Independent Contractor", "Payee Name", "Service Provider", "Remitted To"],
  // The details block holds only the statement period and statement date, so
  // its heading names the statement, never contract terms or an engagement.
  details: ["Statement Details", "About This Statement", "Statement Dates", "Summary", "Statement Information", "Statement Info", "Overview", "Record Details"],
  payouts: ["Payouts", "Payment Detail", "Payments Made", "Itemized Payments", "Payment History", "Payout Detail", "Payments Issued", "Compensation Detail"],
  scheduled: ["Upcoming Payout", "Next Scheduled Payment", "Scheduled - Not Yet Paid", "Pending Payout", "Next Payout (Unpaid)", "Coming Payment", "Scheduled Payment", "Expected Next Payout"],
  calendar: ["Payout Calendar {year}", "{year} Pay Schedule", "Pay Dates for {year}", "Scheduled Pay Dates - {year}", "{year} Payout Schedule", "Payday Calendar {year}", "Pay Calendar for {year}", "Payment Calendar, {year}"],
};
const SECTION_KEYS = Object.keys(SECTION_POOLS);
const SECTION_STEP = [1, 2, 3, 6, 7, 3];

// Footer: three sentences with a fixed meaning each — no tax withheld;
// informational only, not IRS Form 1099-NEC; the official form is issued by
// January 31 of the following year. Same meaning, different words.
const FOOTER_NO_TAX = [
  "No federal or state income tax, Social Security, or Medicare was withheld from these payments.",
  "These payments were made without any tax withholding.",
  "Nothing was withheld for taxes from any amount shown.",
  "As an independent contractor, you received these amounts in full; no taxes were taken out.",
  "The payer did not withhold income or payroll taxes from these payments.",
  "No withholding of any kind was applied to the amounts listed.",
  "Amounts shown are gross; no taxes were deducted or withheld.",
  "You are responsible for your own taxes on these payments, as none were withheld.",
];
const FOOTER_INFO_ONLY = [
  "This statement is for your information only and is not IRS Form 1099-NEC.",
  "This document is a summary for your records. It does not replace IRS Form 1099-NEC.",
  "Provided for informational purposes; this is not an IRS tax form or Form 1099-NEC.",
  "Please keep this for reference. It is not a Form 1099-NEC and is not filed with the IRS.",
  "This record is informational and should not be used in place of IRS Form 1099-NEC.",
  "This is not an official IRS form (it is not Form 1099-NEC); it is a courtesy summary of payments.",
  "Use this summary for your own records only. It is not a substitute for Form 1099-NEC.",
  "This page is an informational statement, not a tax document or IRS Form 1099-NEC.",
];
const FOOTER_OFFICIAL = [
  "Your official Form 1099-NEC for {year} will be issued by January 31, {next}.",
  "The official IRS Form 1099-NEC will be sent to you no later than January 31, {next}.",
  "Expect your Form 1099-NEC for tax year {year} on or before January 31, {next}.",
  "We will furnish the official {year} Form 1099-NEC by January 31, {next}.",
  "An official Form 1099-NEC covering {year} will be provided by January 31, {next}.",
  "Look for the official Form 1099-NEC by January 31, {next}; use that form when filing.",
  "The {year} Form 1099-NEC, the official tax document, will be issued by January 31, {next}.",
  "Your Form 1099-NEC for {year} is due to you by January 31, {next}.",
];

// The payout-calendar rule: every other Friday; weekend / bank holiday =>
// business day before; sometimes issued early.
const CALENDAR_NOTES = [
  "Payouts are every other Friday. If a payout date falls on a weekend or bank holiday, payment is issued the business day before. Payments are sometimes issued early.",
  "We pay every second Friday. When that Friday is a weekend day or a bank holiday, the payment goes out on the prior business day, and some payments go out early.",
  "Pay dates fall on alternate Fridays. A pay date that lands on a weekend or bank holiday is paid one business day earlier; occasionally a payment is released ahead of schedule.",
  "Payment is made biweekly on Fridays. If the scheduled day is a weekend or a bank holiday, funds are released the business day before. Early payments sometimes occur.",
  "Our payout day is every other Friday. Weekend or bank-holiday payout dates move back to the preceding business day, and we sometimes pay ahead of the date.",
  "Contractors are paid on alternating Fridays; a Friday that is a bank holiday (or a date on a weekend) is paid the business day before. Payment may also arrive early.",
  "Payouts run every two weeks on Friday. When the date is not a business day (weekend or bank holiday), payment is issued on the business day before it. Some payments are issued early.",
  "Every other Friday is a payout date. Should it fall on a weekend or a bank holiday, the payout is issued the prior business day. From time to time, payments are made early.",
];

// The scheduled (unpaid) row's caveat.
const SCHEDULED_NOTES = [
  "This payout has not been paid yet. It is an estimate from approved timecards and may change.",
  "Not yet paid. The amount is based on approved timecards so far and can change before payment.",
  "Unpaid estimate only, drawn from approved timecards; the final amount may differ.",
  "Scheduled but not paid. Approved timecards set this figure, which is subject to change.",
];

const ENGAGEMENT = [
  "Independent contractor (Form 1099-NEC)",
  "Engaged as an independent contractor - Form 1099-NEC",
  "Independent contractor; payments reportable on Form 1099-NEC",
  "Nonemployee (independent contractor), Form 1099-NEC",
];

function pick(pool, idx) {
  return pool[((idx % pool.length) + pool.length) % pool.length];
}

function tint(hex, mix = 0.88) {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return c.map((v) => Math.round(v + (255 - v) * mix));
}

function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function buildTemplate(i) {
  const b = Math.floor(i / 6); // layout block
  const w = Math.floor(i / 8); // wording block
  const labels = {};
  LABEL_KEYS.forEach((k, ki) => { labels[k] = pick(LABEL_POOLS[k], i + LABEL_STEP[ki] * w); });
  const sections = {};
  SECTION_KEYS.forEach((k, ki) => { sections[k] = pick(SECTION_POOLS[k], i + SECTION_STEP[ki] * w); });
  return {
    id: `pst-${String(i + 1).padStart(2, "0")}`,
    layout: {
      header: HEADER_STYLES[i % 6],
      info: INFO_STYLES[(i + b) % 3],
      table: TABLE_STYLES[(i + 2 * b + Math.floor(i / 12)) % 4],
    },
    fonts: { ...FONT_PAIRS[(i + b) % 6], scale: SCALES[(i + 2 * b) % 3] },
    color: { accent: rgb(ACCENTS[i]), tint: tint(ACCENTS[i]) },
    words: {
      title: TITLES[i],
      labels,
      sections,
      engagement: pick(ENGAGEMENT, i + 2 * w),
      footer: [
        pick(FOOTER_NO_TAX, i),
        pick(FOOTER_INFO_ONLY, i + 3 * w),
        pick(FOOTER_OFFICIAL, i + 6 * w),
      ],
      calendarNote: pick(CALENDAR_NOTES, i + 3 * w),
      scheduledNote: pick(SCHEDULED_NOTES, i + 2 * w),
    },
  };
}

export const STATEMENT_TEMPLATES = TITLES.map((_, i) => buildTemplate(i));
export const STATEMENT_TEMPLATE_IDS = STATEMENT_TEMPLATES.map((t) => t.id);

const BY_ID = new Map(STATEMENT_TEMPLATES.map((t) => [t.id, t]));

/** The template for an id, or null (unknown / unassigned — block generation). */
export function getStatementTemplate(id) {
  return (id && BY_ID.get(id)) || null;
}

export const NO_TEMPLATE_MESSAGE = "Assign a statement template to this company first.";
// Owner decision 2026-10-19: a payer with no EIN is never printed ("EIN: Not on
// file" is not acceptable on a statement).
export const NO_EIN_MESSAGE = "Add this company's EIN before printing statements.";

/** Fill {year} / {next} in a template string. */
export function fillYear(text, year) {
  return String(text)
    .replace(/\{year\}/g, String(year))
    .replace(/\{next\}/g, String(Number(year) + 1));
}
