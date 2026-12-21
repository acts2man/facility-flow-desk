/**
 * Maintenance vendor routing: pure rules (no network, no React).
 * Who fixes a repair ("I'll handle it" or an outside vendor), the chip a repair shows, the work-order job list,
 * and the "send the bill to accounting" form. Database side: migration 20261221201500_maintenance_vendor_routing.sql.
 */

export const OTHER_VALUE = "other";
export const SELF_VALUE = "self";

/** The Select value for a repair's current choice: "self", "v:<vendor id>", "other", or "" when nobody is picked. */
export function fixedByValue(repair) {
  if (!repair || !repair.fixed_by) return "";
  if (repair.fixed_by === "self") return SELF_VALUE;
  if (repair.maint_vendor_id) return `v:${repair.maint_vendor_id}`;
  return OTHER_VALUE;
}

/**
 * Turn a Select value (+ the typed Other name) into the arguments for maintenance_set_fixed_by.
 * -> { fixedBy, vendorId, otherName } or { error } when the choice is not complete.
 */
export function parseFixedByChoice(value, otherName = "") {
  if (!value) return { fixedBy: null, vendorId: null, otherName: null };
  if (value === SELF_VALUE) return { fixedBy: "self", vendorId: null, otherName: null };
  if (value.startsWith("v:")) return { fixedBy: "vendor", vendorId: value.slice(2), otherName: null };
  if (value === OTHER_VALUE) {
    const name = String(otherName || "").replace(/\s+/g, " ").trim();
    if (!name) return { error: "Type the vendor's name." };
    if (name.length > 80) return { error: "Keep the vendor name to 80 characters." };
    if (name.toLowerCase() === "other") return { error: "Type the vendor's real name." };
    return { fixedBy: "vendor", vendorId: null, otherName: name };
  }
  return { error: "Choose I'll handle it or a vendor." };
}

function fmtShortDate(iso, timeZone = "America/Los_Angeles") {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleDateString("en-US", { timeZone, month: "short", day: "numeric" });
  } catch {
    return String(iso).slice(0, 10);
  }
}

/**
 * The chip for a repair's routing, or null when nobody has been picked.
 * { label, tone: "ok" | "info" | "warn" }
 */
export function fixedByChip(repair) {
  if (!repair || !repair.fixed_by) return null;
  if (repair.fixed_by === "self") return { label: "In house (Maintenance)", tone: "ok" };
  const name = repair.vendor_name || repair.vendor_other_name || "vendor";
  if (repair.vendor_sent_at) return { label: `Sent to ${name} ${fmtShortDate(repair.vendor_sent_at)}`, tone: "ok" };
  return { label: `Vendor: ${name} (not sent yet)`, tone: "warn" };
}

/** What the overseer sees on her read-only Maintenance tab: plainer words, never the payment note. */
export function overseerVendorLine(repair) {
  if (!repair || repair.fixed_by !== "vendor") return null;
  const name = repair.vendor_name || "an outside vendor";
  return repair.vendor_sent_at
    ? `Sent to vendor (${name}) on ${fmtShortDate(repair.vendor_sent_at)}`
    : `Going to a vendor (${name})`;
}

/** Show the "Suggested: X" shortcut only while nobody is picked and a suggestion exists. */
export function suggestionFor(repair) {
  if (!repair || repair.fixed_by || !repair.suggested_vendor_id) return null;
  return { id: repair.suggested_vendor_id, name: repair.suggested_vendor_name || "vendor" };
}

/** Jobs ticked by default on a new work order: the ones not sent yet (all of them when every job was already sent). */
export function defaultSelectedJobs(jobs) {
  const list = Array.isArray(jobs) ? jobs : [];
  const notSent = list.filter((j) => !j.vendor_sent_at).map((j) => j.task_id);
  return notSent.length ? notSent : list.map((j) => j.task_id);
}

/** Jobs grouped by home, in the order they came (the database sorts by home number). */
export function groupJobsByHome(jobs) {
  const out = [];
  const byId = new Map();
  for (const j of Array.isArray(jobs) ? jobs : []) {
    const key = j.facility_id || `home-${j.home_number}`;
    if (!byId.has(key)) {
      const g = { facility_id: j.facility_id, home_number: j.home_number, home_name: j.home_name,
        home_address: j.home_address, home_phone: j.home_phone, jobs: [] };
      byId.set(key, g);
      out.push(g);
    }
    byId.get(key).jobs.push(j);
  }
  return out;
}

/** File name for the work order PDF, safe on every phone. */
export function workOrderFileName(vendorName, orderNo) {
  const v = String(vendorName || "vendor").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "vendor";
  return `Work-order-${orderNo ?? "draft"}-${v}.pdf`;
}

/** Plain reason the work order buttons are grey, or null when they can be pressed. */
export function workOrderBlockedReason({ selectedCount, busy }) {
  if (busy) return "Working...";
  if (!selectedCount) return "Tick at least one job.";
  return null;
}

/** Parse a typed dollar amount ("$1,200.50") -> number with 2 decimals, or null. */
export function parseAmount(text) {
  const cleaned = String(text ?? "").replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const n = Math.round(Number(cleaned) * 100) / 100;
  return Number.isFinite(n) ? n : null;
}

/**
 * The bill form: amounts typed per home -> { lines, total } or { error }.
 * A blank home is left off (the vendor may not have charged for it); at least one amount is needed.
 */
export function buildBillLines(homes, amountsByFacility) {
  const lines = [];
  let cents = 0;
  for (const h of Array.isArray(homes) ? homes : []) {
    const raw = amountsByFacility?.[h.facility_id];
    if (raw == null || String(raw).trim() === "") continue;
    const n = parseAmount(raw);
    if (n == null || n <= 0) return { error: `Check the amount for Home ${h.home_number ?? ""}.`.replace(" .", ".") };
    if (n > 100000) return { error: "Each amount must be $100,000 or less." };
    lines.push({ facility_id: h.facility_id, amount: n });
    cents += Math.round(n * 100);
  }
  if (!lines.length) return { error: "Type what the vendor charged for at least one home." };
  return { lines, total: cents / 100 };
}

export function fmtMoney(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "";
  return v.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** A hand-made Maintenance request (task_type maintenance_request) in the repair list, as opposed to a walkthrough repair. */
export function isMaintenanceRequest(job) {
  return job?.kind === "request";
}

/** "#9 Oak" for a home, "No home picked" when a request was made without one. */
export function repairHomeLabel(job) {
  if (job?.home_number == null && !job?.home_name) return "No home picked";
  if (job?.home_number == null) return job.home_name;
  return `#${job.home_number} ${job.home_name || ""}`.trim();
}

/** Every picture key on a job: walkthrough photo paths, then a request's attached pictures (stored links). */
export function jobPhotoKeys(job) {
  return [...(job?.photo_paths || []), ...(job?.request_photo_urls || [])].filter(Boolean);
}
