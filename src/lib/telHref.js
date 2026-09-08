/**
 * Build a dialable `tel:` href from a free-text phone column.
 *
 * Phone numbers are stored as typed (e.g. "(916) 555-0142", "916.555.0142",
 * "+1 916 555 0142"). Browsers and mobile dialers want digits (and an
 * optional leading "+") only, so everything else is stripped.
 *
 * Returns null when there is nothing dialable — null / undefined / "" /
 * whitespace / punctuation-only — so callers can render nothing at all
 * instead of an empty link.
 */
export function telHref(phone) {
  if (phone == null) return null;
  const digits = String(phone).replace(/[^\d+]/g, "");
  return digits ? `tel:${digits}` : null;
}
