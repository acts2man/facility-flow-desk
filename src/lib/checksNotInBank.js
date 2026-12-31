// Checks Not in Bank — pure rules for the read-only report page (src/pages/ChecksNotInBank.jsx).
// The matching itself lives in ONE place: public.checks_not_in_bank_report() (migration
// 20270103040000_checks_not_in_bank_report.sql). This file only labels, orders, totals and exports its rows.
import { format, parseISO, subDays } from "date-fns";
import { todayLA } from "@/lib/dateLA";

/** Display order and plain labels. Keys are the status values the SQL function returns. */
export const STATUSES = [
  { key: "not_found",             label: "Not found in the bank",         tone: "red",    hunt: true },
  { key: "shares_deposit",        label: "Shares a deposit with another", tone: "amber",  hunt: true },
  { key: "other_company",         label: "Deposited in another company",  tone: "amber",  hunt: true },
  { key: "possible_double",       label: "Possible double entry",         tone: "amber",  hunt: true },
  { key: "electronic",            label: "Electronic, not a paper check", tone: "gray",   hunt: false },
  { key: "near_amount",           label: "Close amount found (typo?)",    tone: "amber",  hunt: true },
  { key: "too_recent",            label: "Too recent for the bank data",  tone: "gray",   hunt: false },
  { key: "deposited_with_others", label: "Likely deposited with others",  tone: "green",  hunt: false },
  { key: "amount_match",          label: "Same-amount deposit found",     tone: "green",  hunt: false },
];
const BY_KEY = Object.fromEntries(STATUSES.map((s, i) => [s.key, { ...s, order: i }]));

export const statusLabel = (key) => BY_KEY[key]?.label || key || "—";
export const statusTone = (key) => BY_KEY[key]?.tone || "gray";

/** The last 90 days, Pacific, as { from, to } (YYYY-MM-DD). Same default as the SQL function. */
export function defaultRange(today = todayLA()) {
  return { from: format(subDays(parseISO(today), 90), "yyyy-MM-dd"), to: today };
}

/** Rows to show: everything except same-amount matches unless asked. Sorted by group, then date. */
export function visibleRows(rows, { includeMatches = false, status = "all" } = {}) {
  return (rows || [])
    .filter((r) => includeMatches || r.status !== "amount_match")
    .filter((r) => status === "all" || r.status === status)
    .slice()
    .sort((a, b) => (BY_KEY[a.status]?.order ?? 99) - (BY_KEY[b.status]?.order ?? 99)
      || String(a.check_date).localeCompare(String(b.check_date))
      || String(a.check_number || "").localeCompare(String(b.check_number || "")));
}

/** One summary line per status present, in display order: { key, label, tone, count, total }. */
export function summarize(rows) {
  const m = new Map();
  for (const r of rows || []) {
    const s = m.get(r.status) || { count: 0, total: 0 };
    s.count += 1;
    s.total += Number(r.amount || 0);
    m.set(r.status, s);
  }
  return STATUSES.filter((s) => m.has(s.key)).map((s) => ({
    key: s.key, label: s.label, tone: s.tone,
    count: m.get(s.key).count, total: Math.round(m.get(s.key).total * 100) / 100,
  }));
}

export const EXPORT_HEADERS = [
  "Group", "Check date", "Amount", "Check #", "Resident(s)", "Home", "Company",
  "Payment rows", "Photo", "Why", "Bank date", "Bank company", "Bank description", "Bank data through",
];

export function exportRow(r, llcName = (x) => x) {
  return [
    statusLabel(r.status), r.check_date || "", Number(r.amount || 0), r.check_number || "",
    r.resident_names || "", r.home_name || "", llcName(r.llc_id) || "",
    r.payment_count ?? "", r.has_photo ? "Yes" : "No", r.reason || "",
    r.bank_date || "", r.bank_llc_id ? llcName(r.bank_llc_id) : "", r.bank_description || "",
    r.bank_data_through || "",
  ];
}
