/** Pure helpers for the citation / AWOL trainings page (migration 20261230170000). */

/** One https link per line (commas also split). Anything not https is dropped; the database re-checks. */
export function parseDocLinks(text) {
  return String(text || "")
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter((s) => /^https:\/\//i.test(s));
}

/** "Due Jan 8" style label from a yyyy-mm-dd date; empty when there is none. */
export function trainingDueLabel(ymd) {
  if (!ymd) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd));
  if (!m) return "";
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `Due ${names[Number(m[2]) - 1]} ${Number(m[3])}`;
}
