/**
 * Mailbox signatures for the Communications composers (New Email, Reply,
 * Reply All, Forward).
 *
 * The signature follows the FROM ADDRESS, not the logged-in user:
 *   - Resident Services mailbox + Alyssa Kerswell's mailbox → Resident Services block
 *   - Billing + Accounting mailboxes + Desiree Morales's mailbox → Accounting block
 *   - Any other department mailbox → "Thank you," + its public display name
 *   - Any other address (a personal mailbox) → the logged-in user's saved
 *     signature, unchanged
 * LLC mailboxes are NOT handled here — they keep buildLlcSignatureHtml()
 * (src/lib/llcSenders.js).
 *
 * The generated HTML carries no inline color/font styles, so the sent email
 * renders in the recipient client's default (dark) text color. Never paste
 * styled text in here — that is how the near-white saved signatures happened.
 */
import { DEPARTMENT_EMAIL_CONFIG } from "@/lib/departmentEmailConfig";

export const SIGNATURE_CLASS = "comms-signature";

const RESIDENT_SERVICES_LINES = [
  "Thank you,",
  "",
  "Resident Services",
  "(916) 538-6066 Office",
  "(916) 494-9033 Cell",
];

const ACCOUNTING_LINES = [
  "Thank you,",
  "",
  "Accounting Department",
  "(916) 538-6066 Office",
];

// Personal mailboxes that sign as a department. Addresses are
// user_profile.inbox_email (Alyssa Kerswell, Desiree Morales).
const PERSONAL_ADDRESS_LINES = {
  "akerswell@inbox.sacseniorcarecrm.com": RESIDENT_SERVICES_LINES,
  "dmorales@inbox.sacseniorcarecrm.com": ACCOUNTING_LINES,
};

// Departments with a fixed block. Every other department signs with its
// public display name.
const DEPARTMENT_LINES = {
  resident_services: RESIDENT_SERVICES_LINES,
  billing: ACCOUNTING_LINES,
  accounting: ACCOUNTING_LINES,
};

const norm = (email) => String(email || "").trim().toLowerCase();

const escapeHtml = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const linesToHtml = (lines) =>
  lines.map((l) => (l === "" ? "<div><br></div>" : `<div>${escapeHtml(l)}</div>`)).join("");

/** Department key whose public / reply-to / inbox address matches, else null. */
function departmentKeyForAddress(email) {
  const key = norm(email);
  if (!key) return null;
  for (const [deptKey, cfg] of Object.entries(DEPARTMENT_EMAIL_CONFIG)) {
    const addresses = [cfg.public_email, cfg.reply_to_email, cfg.inbox_email, ...(cfg.legacy_inbox_emails || [])];
    if (addresses.some((a) => norm(a) === key)) return deptKey;
  }
  return null;
}

/**
 * Signature HTML for a (non-LLC) From address. Falls back to the logged-in
 * user's saved signature only when the address is not a department mailbox
 * or one of the named personal mailboxes.
 */
export function mailboxSignatureHtml(fromEmail, userSignatureHtml = "") {
  const personal = PERSONAL_ADDRESS_LINES[norm(fromEmail)];
  if (personal) return linesToHtml(personal);

  const deptKey = departmentKeyForAddress(fromEmail);
  if (deptKey) {
    if (DEPARTMENT_LINES[deptKey]) return linesToHtml(DEPARTMENT_LINES[deptKey]);
    const cfg = DEPARTMENT_EMAIL_CONFIG[deptKey];
    const name = (cfg.display_name || cfg.department_name || "").trim();
    if (name) return linesToHtml(["Thank you,", "", name]);
  }

  return (userSignatureHtml || "").trim();
}

/** Signature block seeded into a fresh body (blank line to type above it). */
export function signatureBlockHtml(sigHtml) {
  const sig = (sigHtml || "").trim();
  return sig ? `<div><br></div><div class="${SIGNATURE_CLASS}">${sig}</div>` : "";
}

/** The signature element the composer seeded, or null. */
export function findSignatureElement(editor) {
  return editor?.querySelector?.(`.${SIGNATURE_CLASS}`) || null;
}

/**
 * Replace the signature after the From address changes.
 *
 * `lastAutoHtml` is the signature element's innerHTML as the composer last
 * set it. If the element now holds something else, the user edited the
 * signature by hand (or deleted it), so it is left alone (returns "edited").
 * If there is no signature element yet (the previous From had no signature),
 * a new block is inserted before `insertBefore` (e.g. the quoted message) or
 * appended at the end.
 *
 * @returns {{ status: "replaced"|"inserted"|"edited"|"none", html: string|null }}
 *   `html` is the element's innerHTML after the change — store it as the next
 *   `lastAutoHtml`.
 */
export function swapSignature(editor, newSigHtml, lastAutoHtml, { insertBefore = null } = {}) {
  if (!editor) return { status: "none", html: lastAutoHtml ?? null };
  const sig = (newSigHtml || "").trim();
  const el = findSignatureElement(editor);

  if (el) {
    if (lastAutoHtml != null && el.innerHTML !== lastAutoHtml) {
      return { status: "edited", html: lastAutoHtml };
    }
    el.innerHTML = sig;
    return { status: "replaced", html: el.innerHTML };
  }

  // A signature was placed and the user deleted it — respect that.
  if (lastAutoHtml) return { status: "edited", html: lastAutoHtml };
  if (!sig) return { status: "none", html: null };
  const doc = editor.ownerDocument;
  const spacer = doc.createElement("div");
  spacer.appendChild(doc.createElement("br"));
  const block = doc.createElement("div");
  block.className = SIGNATURE_CLASS;
  block.innerHTML = sig;
  const anchor = insertBefore && insertBefore.parentNode === editor ? insertBefore : null;
  editor.insertBefore(spacer, anchor);
  editor.insertBefore(block, anchor);
  return { status: "inserted", html: block.innerHTML };
}
