// Insurance carrier filter for the Financial Reports -> Insurance report.
// policy_name is free text, so carriers are compared case-insensitively with
// surrounding / repeated whitespace ignored. Read-only helpers.

export function carrierKey(name) {
  return String(name ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Distinct carrier options from a list of policies.
 * Returns [{ key, label }] sorted by label; label = first spelling seen.
 */
export function buildCarrierOptions(policies) {
  const seen = new Map();
  for (const p of policies || []) {
    const key = carrierKey(p?.policy_name);
    if (!key || seen.has(key)) continue;
    seen.set(key, String(p.policy_name).trim().replace(/\s+/g, " "));
  }
  return [...seen.entries()]
    .map(([key, label]) => ({ key, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * True when no carrier is selected (no filter) or ANY of the resident's
 * policies matches ANY selected carrier key.
 */
export function residentMatchesCarriers(policies, selectedKeys) {
  if (!selectedKeys || selectedKeys.length === 0) return true;
  const wanted = new Set(selectedKeys);
  return (policies || []).some(p => wanted.has(carrierKey(p?.policy_name)));
}
