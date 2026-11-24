// Security Policies — pure rules (no fetching, no browser APIs). The page, the
// PDF and the tests all use these, so the limits and the wording live once.
// Limits mirror the CHECKs / checks in migration 20261124032000_security_policies.sql;
// securityPolicies.test.js fails if they drift.

export const TITLE_MAX = 200;
export const BODY_MAX = 200000;
export const NOTE_MAX = 2000;
export const ORGANIZATION_NAME = "Sacramento Senior Care";

// Who may see a document. The database decides (row security); these words are
// only what an EDITOR sees on screen. 'technical' = Troy and Nina only.
export const VISIBILITY_EXECUTIVES = "executives";
export const VISIBILITY_TECHNICAL = "technical";
export const VISIBILITY_LEVELS = [VISIBILITY_EXECUTIVES, VISIBILITY_TECHNICAL];
export const VISIBILITY_LABELS = {
  [VISIBILITY_EXECUTIVES]: "All executives (Troy, Nina, Mark, Javier)",
  [VISIBILITY_TECHNICAL]: "Troy and Nina only (technical)",
};
export const VISIBILITY_SHORT = { [VISIBILITY_EXECUTIVES]: "All executives", [VISIBILITY_TECHNICAL]: "Troy and Nina only" };

/** "2026-11-01" -> "Nov 1, 2026". No Date object, so no timezone shift. Blank -> "Not set". */
export function formatPolicyDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  if (!m) return "Not set";
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const month = names[Number(m[2]) - 1];
  if (!month) return "Not set";
  return `${month} ${Number(m[3])}, ${m[1]}`;
}

/** Date of a timestamp as shown in the list ("last updated"), in Pacific time. Blank -> "—". */
export function formatUpdatedAt(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric" });
}

/** Returns a plain sentence describing the first problem, or null when the edit can be saved. */
export function validateEdit({ title, body, changeNote, visibility }) {
  if (!String(title || "").trim()) return "Please enter a title.";
  if (String(title).length > TITLE_MAX) return `The title is too long (most ${TITLE_MAX} characters).`;
  if (!String(body || "").trim()) return "Please enter the policy text.";
  if (String(body).length > BODY_MAX) return "The policy text is too long.";
  if (!VISIBILITY_LEVELS.includes(visibility)) return "Please choose who can see this document.";
  if (!String(changeNote || "").trim()) return "Please say what changed and why.";
  if (String(changeNote).length > NOTE_MAX) return `"What changed and why" is too long (most ${NOTE_MAX} characters).`;
  return null;
}

/** True when nothing differs from the saved policy (so there is nothing to save). */
export function isUnchanged(policy, { title, body, effectiveDate, visibility }) {
  return (
    String(policy?.title ?? "") === String(title ?? "") &&
    String(policy?.body ?? "") === String(body ?? "") &&
    String(policy?.effective_date ?? "") === String(effectiveDate ?? "") &&
    String(policy?.visibility ?? "") === String(visibility ?? "")
  );
}

/** Turn a database / network error into a plain sentence for the screen. */
export function explainPolicyError(err) {
  const code = String(err?.code || "");
  const msg = String(err?.message || "");
  if (code === "42501") return "You do not have permission to do this.";
  if (code === "40001") return "Someone else changed this policy while you were editing. Reload the page and try again.";
  if (code === "22023" && msg) return msg;
  if (code === "P0002") return "That policy could not be found.";
  return "Something went wrong. Please try again.";
}

/** File name for a downloaded PDF: title + version, safe characters only. */
export function policyFileName(title, version) {
  const clean = String(title || "policy").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "policy";
  return `${clean}_v${version}.pdf`;
}

/**
 * Text as jsPDF's built-in fonts can draw it. They cover Latin-1 plus the
 * Windows punctuation (curly quotes, dashes, bullet); anything else would print
 * as garbage, so a few common symbols are spelled out and the rest become "?".
 * Line breaks and numbering are kept exactly as written; tabs become 4 spaces.
 */
export function toPdfText(text) {
  const swaps = { "→": "->", "←": "<-", "≥": ">=", "≤": "<=", "≠": "!=", "✓": "[x]", "✔": "[x]", "☐": "[ ]" };
  return String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "    ")
    .replace(/[^\n -~ -ÿ–—‘’“”•…]/gu, (ch) => swaps[ch] ?? "?");
}

/**
 * What the menu and the screen show, from the database's own answer
 * (security_policy_my_access). Nothing is shown until the answer is in, and
 * anyone who can see no document gets neither the menu item nor the screen -
 * except that an editor (Troy, Nina) still gets the screen's empty state.
 */
export function policyAccessView(access) {
  const visible = Number(access?.visible ?? 0);
  const executive = access?.executive === true;
  const editor = access?.editor === true;
  return {
    executive,
    editor,
    visible,
    showMenu: executive && visible > 0,
    showScreen: executive && (visible > 0 || editor),
  };
}

/**
 * One audit line for an editor: who REALLY made the change, and, only when
 * different, who it is attributed to and whom the app said they were viewing as.
 *   real = the login (raw auth.uid()), effective = updated_by / saved_by,
 *   viewAs = updated_view_as / saved_view_as.
 * `names` maps id -> display name; an unknown id shows as "unknown user".
 */
export function auditLine({ real, effective, viewAs }, names = {}) {
  const nm = (id) => (id ? names[id] || "unknown user" : null);
  if (!real && !effective) return "Loaded directly in the database";
  const parts = [`Saved by ${nm(real) || "a login that was not recorded"}`];
  if (effective && effective !== real) parts.push(`recorded as ${nm(effective)}`);
  if (viewAs) parts.push(`while viewing as ${nm(viewAs)}`);
  return parts.join(", ");
}
