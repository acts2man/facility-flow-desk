// Outside Placements — pure rules and labels for /outside-placements (no network, no React).
// Placement places a resident at a facility that is NOT one of ours; Sacramento Senior Placement LLC (LLC-0014) bills that
// facility a one-time placement fee. Every rule that decides money lives in the database (migration
// 20261219170500_outside_placements.sql); the lists below are its client twins and outsidePlacements.test.js fails if they
// drift from the migration text.

export const OUTSIDE_PLACEMENT_BUCKET = "outside-placement-docs";
export const OUTSIDE_PLACEMENT_LLC = "LLC-0014";

/** Fee plans, the twin of public.outside_placement_plan_schedule(). Days count from move-in. */
export const FEE_PLANS = {
  pay_in_full: {
    label: "Pay in full",
    short: "100%",
    help: "One bill for the whole fee, due 30 days after move-in, late after day 40.",
    schedule: [{ n: 1, pct: 100, dueDay: 30, lateDay: 40 }],
  },
  split_70_30: {
    label: "70 / 30",
    short: "70/30",
    help: "Two bills sent together: 70% due day 30 (late after 40), 30% due day 60 (late after 70).",
    schedule: [
      { n: 1, pct: 70, dueDay: 30, lateDay: 40 },
      { n: 2, pct: 30, dueDay: 60, lateDay: 70 },
    ],
  },
  hospice: {
    label: "Hospice 30 / 50 / 20",
    short: "Hospice",
    help: "Three bills: 30% due day 30 (late after 40), 50% due day 60 (late after 70), 20% due day 90 (late after 100).",
    schedule: [
      { n: 1, pct: 30, dueDay: 30, lateDay: 40 },
      { n: 2, pct: 50, dueDay: 60, lateDay: 70 },
      { n: 3, pct: 20, dueDay: 90, lateDay: 100 },
    ],
  },
};
export const FEE_PLAN_KEYS = Object.keys(FEE_PLANS);

/** If the resident leaves in the first 30 days, the facility owes this share of the fee (the master agreement). */
export const EARLY_DEPARTURE_PCT = 30;

// Client twins of public.can_view_outside_placements() / can_manage_outside_placement_money(): primary role OR a backup
// (additional) role. The pages hide buttons with these; every RPC re-checks.
export const OUTSIDE_PLACEMENT_VIEW_ROLES = new Set([
  "placement_agent", "accounting_manager", "office_manager", "executive_director", "app_manager",
]);
export const OUTSIDE_PLACEMENT_MONEY_ROLES = new Set([
  "accounting_manager", "office_manager", "executive_director", "app_manager",
]);

export const PAYMENT_METHODS = [
  { value: "check", label: "Check" },
  { value: "ach", label: "ACH / bank transfer" },
  { value: "zelle", label: "Zelle" },
  { value: "card", label: "Card" },
  { value: "cash", label: "Cash" },
  { value: "other", label: "Other" },
];

export const CONTRACT_STATUS_LABEL = { none: "No contract", sent: "Sent for signature", signed: "Contract signed" };
export const PLACEMENT_STATUS_LABEL = { active: "Active", early_departure: "Left in first 30 days", cancelled: "Cancelled" };

function addDays(iso, n) {
  const [y, m, d] = String(iso).split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  const pad = (x) => String(x).padStart(2, "0");
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** Round to cents. */
export const cents = (n) => Math.round(Number(n) * 100) / 100;

/**
 * Preview the bills a plan makes, exactly the way the database does: each bill is round(fee * pct / 100, 2) and the
 * LAST bill takes whatever is left so the bills always add up to the fee.
 */
export function previewBills(fee, plan, moveIn) {
  const p = FEE_PLANS[plan];
  const total = cents(fee);
  if (!p || !(total > 0) || !moveIn) return [];
  let running = 0;
  return p.schedule.map((s, i) => {
    const last = i === p.schedule.length - 1;
    const amount = last ? cents(total - running) : cents((total * s.pct) / 100);
    running = cents(running + amount);
    return { installment_no: s.n, pct: s.pct, amount, due_date: addDays(moveIn, s.dueDay), late_after: addDays(moveIn, s.lateDay) };
  });
}

export const money = (n) =>
  "$" + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Parse a typed dollar amount ("$1,234.50") into a number, or null. */
export function parseAmount(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

/** Where a bill stands, for its badge. */
export function billState(bill) {
  if (!bill) return "unknown";
  if (bill.status === "void") return "void";
  if (bill.status === "paid") return "paid";
  if (bill.is_late) return "late";
  if (bill.is_due) return "due";
  return Number(bill.amount_paid) > 0 ? "part_paid" : "not_due";
}
export const BILL_STATE_LABEL = {
  void: "Void", paid: "Paid", late: "Late", due: "Due now", part_paid: "Part paid", not_due: "Not due yet", unknown: "",
};

/** Totals for a list of bills: billed (not void), paid, open, late. */
export function billTotals(bills = []) {
  const t = { billed: 0, paid: 0, open: 0, late: 0, lateCount: 0 };
  for (const b of bills) {
    if (b.status === "void") continue;
    t.billed = cents(t.billed + Number(b.amount));
    t.paid = cents(t.paid + Number(b.amount_paid));
    if (b.status === "open") t.open = cents(t.open + Number(b.balance));
    if (b.is_late) { t.late = cents(t.late + Number(b.balance)); t.lateCount += 1; }
  }
  return t;
}

/** Storage path for an uploaded contract or resident agreement. The database refuses any other shape. */
export function docPath(partnerId, kind, uuid, ext) {
  if (kind !== "contract" && kind !== "agreement") throw new Error("kind must be contract or agreement");
  const e = String(ext || "").toLowerCase().replace(/^\./, "");
  if (!["pdf", "png", "jpg", "jpeg", "webp"].includes(e)) throw new Error("Upload a PDF or a photo (PNG, JPG, WEBP).");
  return `${partnerId}/${kind}/${uuid}.${e}`;
}

export function fileExt(name) {
  const m = String(name || "").match(/\.([A-Za-z0-9]+)$/);
  return m ? m[1].toLowerCase() : "";
}

/** One line for an address. */
export function partnerAddress(p) {
  if (!p) return "";
  const cityLine = [p.city, [p.state, p.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [p.address_line, cityLine].filter(Boolean).join(", ");
}

/** The database's own sentence, never a code. */
export function explainError(err) {
  const msg = err?.message || String(err || "");
  if (/could not find the function|does not exist/i.test(msg)) {
    return "Outside Placements is not set up in the database yet. Try again after the update goes live.";
  }
  return msg || "Something went wrong.";
}
