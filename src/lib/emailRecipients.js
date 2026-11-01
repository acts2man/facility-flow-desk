/**
 * Pure helpers for the To / CC / BCC recipient fields (Compose and Reply).
 *
 * A field holds one or more addresses separated by commas or semicolons.
 * Suggestions are always for the address currently being typed — the text
 * after the last separator — and picking one replaces just that part.
 *
 * Server side: public.email_recipient_suggestions() and
 * public.save_communication_contact() (migration
 * 20261101151450_email_recipient_suggestions.sql). Calls live in
 * src/lib/emailRecipientsApi.js.
 */

// Same shape the database accepts in save_communication_contact().
const EMAIL_RE = /^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;

// The CRM's own mail domains. Team members are offered from the user
// directory, and a "Save as contact" box is never shown for these.
const OWN_DOMAIN_RE = /@([a-z0-9-]+\.)*sacseniorcarecrm\.com$/;

// The server is asked only from this many typed characters: a one-letter
// search scans every email the user can open (~0.7 s on live, 2026-11-01).
// One-letter matches still come from the lists already loaded in the browser.
export const SERVER_SUGGEST_MIN_CHARS = 2;

export function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

/** "Mimi Lee <Mimi@X.com>" → "mimi@x.com"; a bare address is just normalized. */
export function extractEmail(value) {
  const s = String(value || "");
  const angle = s.match(/<\s*([^<>\s]+@[^<>\s]+)\s*>/);
  return normalizeEmail(angle ? angle[1] : s);
}

export function isValidEmail(value) {
  return EMAIL_RE.test(normalizeEmail(value));
}

export function isOwnDomain(email) {
  return OWN_DOMAIN_RE.test(normalizeEmail(email));
}

/** Every address in a field, in order, normalized, blanks dropped. */
export function splitAddresses(field) {
  return String(field || "")
    .split(/[,;]/)
    .map(extractEmail)
    .filter(Boolean);
}

/**
 * The part of the field being typed (after the last comma/semicolon).
 * `head` is everything before it, kept untouched when a suggestion is picked.
 */
export function currentToken(field) {
  const s = String(field || "");
  const idx = Math.max(s.lastIndexOf(","), s.lastIndexOf(";"));
  if (idx === -1) return { head: "", token: s.trim() };
  return { head: s.slice(0, idx + 1), token: s.slice(idx + 1).trim() };
}

/**
 * Replace the address being typed with `email`.
 *  - single field (multiple=false): the whole value becomes `email`.
 *  - multi field: earlier addresses are kept and ", " is appended so the next
 *    address can be typed straight away.
 */
export function replaceCurrentToken(field, email, { multiple = true } = {}) {
  if (!multiple) return email;
  const { head } = currentToken(field);
  const prefix = head ? `${head.replace(/\s+$/, "")} ` : "";
  return `${prefix}${email}, `;
}

/**
 * Addresses that should get a "Save as contact" box: valid, not already a
 * saved contact, not a CRM address, each listed once (first field wins).
 *
 * @param {string[]} fields          raw To / CC / BCC strings
 * @param {Set<string>} savedEmails  lower-cased saved-contact addresses
 * @returns {string[]}               lower-cased addresses
 */
export function addressesOfferingSave(fields, savedEmails) {
  const out = [];
  const seen = new Set();
  for (const field of fields || []) {
    for (const email of splitAddresses(field)) {
      if (seen.has(email)) continue;
      seen.add(email);
      if (!isValidEmail(email)) continue;
      if (isOwnDomain(email)) continue;
      if (savedEmails && savedEmails.has(email)) continue;
      out.push(email);
    }
  }
  return out;
}

/**
 * Merge server suggestions (already ranked: typed-prefix first, then recent
 * and frequent use) with the browser-side directory matches (team members,
 * saved / resident / billing contacts). Server rows keep their order and come
 * first; directory rows fill the rest. One row per address.
 *
 * When the browser already holds a record for a server row's address, that
 * record is used in the server row's place: it carries the real record id
 * (Compose links a picked saved contact to the thread by that id).
 */
export function mergeSuggestions(serverRows, directoryRows, limit = 8) {
  const byEmail = new Map();
  for (const r of directoryRows || []) {
    const k = normalizeEmail(r?.email);
    if (k && !byEmail.has(k)) byEmail.set(k, r);
  }
  const out = [];
  const seen = new Set();
  const push = (row) => {
    const k = normalizeEmail(row?.email);
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push(row);
  };
  for (const r of serverRows || []) push(byEmail.get(normalizeEmail(r?.email)) || r);
  for (const r of directoryRows || []) push(r);
  return out.slice(0, limit);
}

/** Shape a server row like a directory candidate so one list can render both. */
export function serverRowToCandidate(row) {
  const email = normalizeEmail(row?.email);
  return {
    // Never "communication_contact": this row has no record id (see mergeSuggestions).
    source: row?.is_saved_contact ? "saved_contact" : "history",
    id: email,
    name: (row?.display_name || "").trim() || email,
    email,
    secondary: null,
    sublabel: row?.is_saved_contact
      ? "Contact"
      : (row?.use_count ? `Used ${row.use_count}×` : "Past email"),
  };
}

/**
 * Tidy a field before sending: trim each entry, drop blanks (a picked
 * suggestion leaves a trailing ", "), keep the text as typed (case and any
 * "Name <addr>" form), join with ", ".
 */
export function cleanAddressList(field) {
  return String(field || "")
    .split(/[,;]/)
    .map(s => s.trim())
    .filter(Boolean)
    .join(", ");
}

/** Toast text for a saveTicked() result, or null when nothing to say. */
export function describeSaveResult(result) {
  if (!result) return null;
  const parts = [];
  if (result.created.length) parts.push(`Saved ${result.created.length === 1 ? result.created[0] : `${result.created.length} addresses`} as contact.`);
  if (result.existed.length) parts.push(`${result.existed.length === 1 ? result.existed[0] + " was" : result.existed.length + " addresses were"} already a contact.`);
  if (result.failed.length) parts.push(`Could not save ${result.failed.join(", ")} as contact.`);
  if (!parts.length) return null;
  return { description: parts.join(" "), failed: result.failed.length > 0 };
}
