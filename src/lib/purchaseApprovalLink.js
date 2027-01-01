/**
 * "Ask to buy" from a walkthrough finding (recording 394, Dec 28: an overseer marking a problem should be able to send a purchase
 * approval with her cost estimate without a separate trip to Tasks).
 *
 * This is NOT a second approval path. It builds the same Tasks deep link the Maintenance repair queue already uses
 * (/tasks?new=1&approval=1&category=...&home=...&title=...), which opens the ordinary "New approval request" form prefilled. She types
 * the amount and presses Create; everything after that (who is alerted, the executive notify call, the approval tab) is the existing
 * approval request flow in src/pages/Tasks.jsx.
 *
 * Imports nothing, so a test can load it directly.
 */

export const PURCHASE_PROBLEM_STATUSES = ["needs_attention", "not_met"];

// Longest text the deep link carries. Tasks.jsx cuts to the same lengths when it reads the link.
export const PURCHASE_TITLE_MAX = 200;
export const PURCHASE_DETAILS_MAX = 1000;

/** True when the answer on screen is a problem and the visit is at a real home (never on the Practice Home). */
export function showsPurchaseButton(status, homeNumber) {
  return PURCHASE_PROBLEM_STATUSES.includes(status) && homeNumber != null && String(homeNumber).trim() !== "";
}

/** "repair" for an item that offers the repair route choice, otherwise "supplies". She can change it on the form. */
export function purchaseCategory(isRepairItem) {
  return isRepairItem ? "repair" : "supplies";
}

function clean(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

/** The title on the approval form: "Buy for Home #N: <item>". */
export function purchaseTitle(homeNumber, itemLabel) {
  const label = clean(itemLabel) || "walkthrough item";
  return `Buy for Home #${clean(homeNumber)}: ${label}`.slice(0, PURCHASE_TITLE_MAX);
}

/** The description: where it came from plus her note, if she wrote one. Photos stay on the walkthrough. */
export function purchaseDetails({ itemLabel, note, person } = {}) {
  const parts = [`Found on the walkthrough: ${clean(itemLabel) || "walkthrough item"}${clean(person) ? ` (${clean(person)})` : ""}.`];
  if (clean(note)) parts.push(`Note: ${clean(note)}`);
  parts.push("Photos are on the walkthrough.");
  return parts.join(" ").slice(0, PURCHASE_DETAILS_MAX);
}

/** The Tasks deep link that opens the approval request form prefilled. */
export function purchaseApprovalHref({ homeNumber, itemLabel, note, person, isRepairItem = false } = {}) {
  const q = new URLSearchParams();
  q.set("new", "1");
  q.set("approval", "1");
  q.set("category", purchaseCategory(isRepairItem));
  q.set("home", clean(homeNumber));
  q.set("title", purchaseTitle(homeNumber, itemLabel));
  q.set("details", purchaseDetails({ itemLabel, note, person }));
  q.set("from", "walkthrough");
  return `/tasks?${q.toString()}`;
}

// What the approval form needs that a walkthrough has no box for. Every field stays editable on the form.
export const PURCHASE_ACCEPTANCE = "The purchase is approved or declined.";
export const PURCHASE_DUE_DAYS = 3;

/** today (YYYY-MM-DD, Pacific) + n calendar days, as YYYY-MM-DD. */
export function addDaysYmd(ymd, n) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ""));
  if (!m) return "";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n));
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

/**
 * The extra prefill Tasks.jsx adds when the link came from a walkthrough (from=walkthrough): the description from the link, a done-when
 * line and a due date 3 days out. A repair-queue link (no from) gets none of these, exactly as before.
 */
export function walkthroughPurchaseSeed({ from, details, todayYmd }) {
  if (from !== "walkthrough") return {};
  return {
    description: String(details || "").slice(0, PURCHASE_DETAILS_MAX),
    acceptance_criteria: PURCHASE_ACCEPTANCE,
    due_date: addDaysYmd(todayYmd, PURCHASE_DUE_DAYS),
  };
}
