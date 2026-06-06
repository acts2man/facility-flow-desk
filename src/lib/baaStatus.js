const DAY_MS = 86400000;
export const EXPIRING_SOON_DAYS = 60;

/**
 * Display status for a BusinessAssociateAgreement is computed from its
 * expiry_date so the displayed value never drifts from the date. The stored
 * `status` field still wins for non-time-based states (`not_signed`,
 * `pending_review`).
 */
export function effectiveBaaStatus(baa, now = new Date()) {
  const stored = baa?.status || "current";
  if (stored === "not_signed" || stored === "pending_review") return stored;
  if (!baa?.expiry_date) return stored;
  const today = now.toISOString().slice(0, 10);
  const days = Math.floor((Date.parse(baa.expiry_date) - Date.parse(today)) / DAY_MS);
  if (Number.isNaN(days)) return stored;
  if (days < 0) return "expired";
  if (days <= EXPIRING_SOON_DAYS) return "expiring_soon";
  return "current";
}
