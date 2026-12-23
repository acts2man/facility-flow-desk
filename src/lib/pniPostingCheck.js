// Before money is posted as P&I (personal and incidental), check the resident
// does not owe us (2026-12-16 collections meeting, decided by Leadership).
// A payment toward an arrangement or a past-due balance was being posted as
// P&I by habit; the screen now asks the person to confirm first.
import { isReviewPastDue } from "@/lib/collectionsReview";

const money = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * The warning for one resident, or null when there is nothing to confirm.
 * @param {object} p
 * @param {string} p.residentName
 * @param {object[]} p.plans      collection_payment_plan rows for the resident
 * @param {object[]} p.invoices   the resident's invoices (any status)
 * @param {Object<string, number>} [p.allocations] invoiceId -> amount this same posting applies to it
 * @param {string} p.today        Pacific YYYY-MM-DD
 */
export function pniPostingWarning({ residentName, plans = [], invoices = [], allocations = {}, today }) {
  const activePlan = (plans || []).find((pl) => pl && pl.status === "active");
  const pastDue = (invoices || [])
    .filter((inv) => isReviewPastDue(inv, today))
    .reduce((sum, inv) => sum + Math.max(0, Number(inv.balance || 0) - Number(allocations?.[inv.id] || 0)), 0);
  const owes = pastDue > 0.005;
  if (!activePlan && !owes) return null;
  const who = residentName || "This resident";
  const parts = [];
  if (activePlan) parts.push("has a payment arrangement on file");
  if (owes) parts.push(`still owes ${money(pastDue)} past due after this posting`);
  return `${who} ${parts.join(" and ")}. Confirm this money is really P&I and not a payment toward the past-due balance.`;
}

/** Ask once for every resident with a warning. True = go ahead. */
export function confirmPniPosting(warnings, confirmFn = (msg) => window.confirm(msg)) {
  const list = (warnings || []).filter(Boolean);
  if (!list.length) return true;
  return confirmFn(`${list.join("\n\n")}\n\nPost it as P&I anyway?`);
}
