// Rules for the "look it up in the database" half of the global search bar (invoice numbers, check numbers,
// phone numbers, responsible parties). Pure functions, no imports, so a test can pin them.
//
// Why a second path: the first half of the search loads whole lists in the browser (residents, leads, 300 newest
// invoices and payments). That cannot find an older invoice number, a check number, or a phone number. This half
// asks the database for the few rows that match, under the SAME row security as every page.
// WHO may see a group is decided in useGlobalSearch (the page the data comes from), never here.

export const LOOKUP_LIMIT = 8;

/** Digits only. */
export const digitsOf = (s) => String(s || "").replace(/\D/g, "");

/** Digits to search with: a typed US country code (+1 / 1-) is dropped so "+1 916.555.0142" finds 916-555-0142. */
export function searchDigits(q) {
  const d = digitsOf(q);
  return d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
}

/** True when the typed text looks like (part of) a phone number: only digits and ( ) - + . spaces, 3+ digits. */
export function isPhoneQuery(q) {
  const t = String(q || "").trim();
  return /^[\d\s().+-]+$/.test(t) && digitsOf(t).length >= 3;
}

/** ilike pattern that finds the digits in order whatever the punctuation: "916555" -> %9%1%6%5%5%5%. */
export function phonePattern(q) {
  return `%${searchDigits(q).split("").join("%")}%`;
}

/** The stored phone really contains the typed digits in a row (drops the wildcard pattern's false hits). */
export function phoneMatches(stored, q) {
  const want = searchDigits(q);
  return want.length >= 3 && digitsOf(stored).includes(want);
}

/** Text safe to put inside a PostgREST .or() filter and an ilike pattern (no commas, parens, % _ * or quotes). */
export function safeText(q) {
  return String(q || "").replace(/[,()%_*\\"']/g, " ").replace(/\s+/g, " ").trim();
}

/** A lookup is worth running at 2+ characters (3+ for a bare number, so "12" does not scan everything). */
export function lookupWanted(q) {
  const t = safeText(q);
  if (t.length < 2) return false;
  if (/^[\d\s().+-]+$/.test(t)) return digitsOf(t).length >= 3;
  return true;
}

/** Merge rows from two sources by id, first one wins. */
export function mergeById(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const row of list || []) {
      if (!row || seen.has(row.id)) continue;
      seen.add(row.id);
      out.push(row);
    }
  }
  return out;
}
