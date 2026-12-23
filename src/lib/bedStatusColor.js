import { BILLING_REVIEW_REASONS } from "@/lib/billingReview";

// Single source of truth for Vacancy-Tracker bed-card colors.
//
// The desktop board (src/pages/Occupancy.jsx) and the mobile drill-down
// (src/pages/MobileFacilityDetail.jsx) BOTH import this helper so their cards
// can never again disagree with each other — or with the legend defined
// in Occupancy.jsx. The hex values here are exactly the legend's hexes.
//
// Placement truth is Assignment-driven (per CLAUDE.md): a bed is "occupied" only
// when it has an ACTIVE assignment. bed.status is consulted ONLY to surface the
// two non-assignment states the legend calls out — NOT-AVAILABLE and RESERVED —
// never to override an active assignment's occupied colour (the one exception is
// an explicit not-in-use bed.status, which by legend precedence wins; see below).

// The 9 canonical statuses, their legend hexes, the desktop card style
// (gradient for occupied substates — preserving the PR #363 look — flat fill for
// the non-assignment states), and a readable foreground for label text.
//
// Grey (#d1d5db) means NEEDS BILLING REVIEW (src/lib/billingReview.js). A bed
// whose bed.status is not-in-use keeps working but is the darker slate
// `not_available` (owner decision 2026-10-21).
export const BED_STATUS_META = {
  not_available:  { color: "#475569", border: "#334155", grad: null,                                     fg: "#ffffff", label: "Not in Use" },
  billing_review: { color: "#d1d5db", border: "#9ca3af", grad: null,                                     fg: "#1f2937", label: "Needs Billing Review" },
  reserved:      { color: "#00ffff", border: "#00ffff", grad: null,                                     fg: "#0f172a", label: "Reserved" },
  vacant:        { color: "#ff0000", border: "#ff0000", grad: null,                                     fg: "#ffffff", label: "Vacant" },
  on_hold:       { color: "#f97316", border: "#f97316", grad: "linear-gradient(135deg, #f97316, #ea580c)", fg: "#ffffff", label: "On Hold" },
  recuperative:  { color: "#ff00ff", border: "#ff00ff", grad: "linear-gradient(135deg, #ff00ff, #cc00cc)", fg: "#ffffff", label: "Recuperative" },
  ils_kaiser:    { color: "#3b82f6", border: "#3b82f6", grad: "linear-gradient(135deg, #3b82f6, #2563eb)", fg: "#ffffff", label: "ILS/Kaiser" },
  asc:           { color: "#228B22", border: "#228B22", grad: "linear-gradient(135deg, #228B22, #1b6b1b)", fg: "#ffffff", label: "ASC" },
  // FILLED keeps the original bright border quirk (#00ff00) from the first build.
  filled:        { color: "#00cc44", border: "#00ff00", grad: "linear-gradient(135deg, #00cc44, #009933)", fg: "#ffffff", label: "Occupied" },
};

// Occupied substates — these render a resident card (avatar/name) when the
// resident record resolves. Used by both call sites to branch resident UI vs a
// plain state chip, and to decide tap→resident navigation on mobile.
export const OCCUPIED_STATUSES = new Set(["filled", "billing_review", "on_hold", "recuperative", "ils_kaiser", "asc"]);

// bed.status values that mean the bed is not usable. Matched case-insensitively.
// Only "maintenance" is currently written anywhere in the app (see
// MobileFacilityDetail / MobileOccupancy); the rest are accepted defensively so a
// future not-in-use value colours correctly without another code change.
const NOT_AVAILABLE_BED_STATUSES = new Set([
  "maintenance",
  "not_in_use",
  "out_of_service",
  "not_available",
]);

/** Is this bed's own status a not-in-use value? (Drives the slate legend chip.) */
export function isNotInUseBed(bed) {
  return NOT_AVAILABLE_BED_STATUSES.has((bed?.status ?? "").toString().trim().toLowerCase());
}

/**
 * Derive a bed's canonical status. Precedence is top-to-bottom, FIRST MATCH WINS:
 *   1. NOT AVAILABLE  — bed.status is a not-in-use value (slate)
 *   2. RESERVED       — assignment.status === 'reserved', OR (no active
 *                       assignment AND bed.status === 'reserved')
 *   3. VACANT         — no active assignment (and not 1 or 2)
 *   4. ON HOLD        — active assignment + isOnHold (orange). Wins over
 *                       BILLING REVIEW (owner decision 2026-12-18): a resident
 *                       who is out of the home must show orange; the card
 *                       still lists the billing-review reason.
 *   5. BILLING REVIEW — active assignment + billingReview reason (grey)
 *   6. RECUPERATIVE   — active assignment + isRecuperative
 *   7. ILS/KAISER     — active assignment + payerColor === 'blue'
 *   8. ASC            — active assignment + payerColor === 'forest'
 *   9. FILLED         — default occupied (includes the edge case of an active
 *                       assignment whose resident record does NOT resolve —
 *                       occupied-by-assignment, so green, never vacant)
 *
 * @param {object}  args
 * @param {object}  args.bed         - the Bed record (reads bed.status only)
 * @param {object=} args.assignment  - the bed's assignment (active preferred; may
 *                                      be a reserved assignment). null when none.
 * @param {object=} args.resident    - resolved resident for an active assignment
 * @param {boolean} args.isOnHold
 * @param {boolean} args.isRecuperative
 * @param {?string} args.payerColor  - 'blue' (ILS/Kaiser) | 'forest' (ASC) | null
 * @param {?string} args.billingReview - 'recup_ended' | 'no_profile' | null
 *                                      (billingReviewReason(); main homes only)
 * @returns {string} one of the BED_STATUS_META keys
 */
export function getBedStatus({ bed, assignment, isOnHold, isRecuperative, payerColor, billingReview }) {
  const bedStatus = (bed?.status ?? "").toString().trim().toLowerCase();
  const hasActive = !!assignment && assignment.status === "active";

  // 1. NOT AVAILABLE
  if (NOT_AVAILABLE_BED_STATUSES.has(bedStatus)) return "not_available";

  // 2. RESERVED
  if ((assignment && assignment.status === "reserved") || (!hasActive && bedStatus === "reserved")) {
    return "reserved";
  }

  // 3. VACANT
  if (!hasActive) return "vacant";

  // 4–9. Occupied substates (an active assignment exists).
  if (isOnHold) return "on_hold";
  if (billingReview) return "billing_review";
  if (isRecuperative) return "recuperative";
  if (payerColor === "blue") return "ils_kaiser";
  if (payerColor === "forest") return "asc";
  return "filled"; // default occupied; also the active-but-no-resident edge case
}

/**
 * Full color/style descriptor for a bed. Wraps getBedStatus() and looks up
 * BED_STATUS_META. Desktop uses `cardStyle` (gradient for occupied substates,
 * flat for the rest); mobile uses `color` as the chip background + `textColor`.
 *
 * @returns {{
 *   status: string, color: string, borderColor: string, textColor: string,
 *   label: string, cardStyle: { background: string, borderColor: string }
 * }}
 */
export function getBedStatusColor(args) {
  const status = getBedStatus(args);
  const meta = BED_STATUS_META[status];
  return {
    status,
    color: meta.color,
    borderColor: meta.border,
    textColor: meta.fg,
    label: status === "billing_review" ? (BILLING_REVIEW_REASONS[args.billingReview] || meta.label) : meta.label,
    cardStyle: { background: meta.grad || meta.color, borderColor: meta.border },
  };
}

// Legend order (mirrors the desktop legend array in Occupancy.jsx). Handy for
// rendering a swatch key on mobile from the same source of truth. The slate
// not-in-use chip is last; show it only when a bed actually has that status.
export const BED_STATUS_LEGEND = [
  "filled",
  "vacant",
  "reserved",
  "on_hold",
  "recuperative",
  "ils_kaiser",
  "asc",
  "billing_review",
  "not_available",
].map((status) => ({ status, ...BED_STATUS_META[status] }));
