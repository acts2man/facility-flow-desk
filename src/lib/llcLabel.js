/**
 * Display labels for an LLC — the SINGLE source of truth for how an LLC is
 * named on screen and in documents. Everywhere an LLC is named should route
 * through one of these functions so the convention can never drift between
 * screens.
 *
 * An LLC has TWO names:
 *   - `name`      the registered LEGAL entity name
 *                 ("1 North American Investment Company LLC")
 *   - `dba_name`  the DBA / operating name the business is actually known by
 *                 ("Abundant Peace"). NULLABLE — most LLCs have none.
 * `llc_id` ("LLC-0002") is a database key, not a name.
 *
 * The display convention (see the DBA-name feature brief):
 *   - Combined  → "Abundant Peace (1 North American Investment Company LLC)"
 *                 DBA first, legal in parentheses. The default when both the
 *                 operating name and the legal name matter in the same place.
 *   - Short     → "Abundant Peace"
 *                 DBA alone. Tight spaces: dropdowns, table cells, headers.
 *   - Legal     → "1 North American Investment Company LLC"
 *                 The legal name only. Invoices, exports, anything a payer or
 *                 auditor sees.
 *   - Prose     → "1 North American Investment Company LLC, dba Abundant Peace"
 *                 For sentences ("… is always paid by <prose>").
 *
 * When an LLC has NO dba_name, every form falls back cleanly to the legal name
 * — never blank, never "null (Legal Name)". When there is no legal name either
 * (an unresolved code, or a row the reader's RLS scope hides), the code itself
 * is the last resort, because an unresolved key still beats an empty cell.
 *
 * Every function accepts EITHER shape, since both call patterns exist across
 * the app:
 *   - an LLC row object:            llcShortName(llc)
 *   - a code string + a code→row map: llcShortName("LLC-0002", llcByCode)
 */

function clean(v) {
  return String(v ?? "").trim();
}

// Resolve either call shape to an LLC-like row ({ llc_id, name, dba_name }),
// or null when there is nothing to name at all.
function resolveRow(codeOrLlc, llcByCode) {
  if (codeOrLlc && typeof codeOrLlc === "object") return codeOrLlc;
  const key = clean(codeOrLlc);
  if (!key) return null;
  const hit = llcByCode && llcByCode[key];
  return hit || { llc_id: key, name: "", dba_name: null };
}

/** The registered legal name. Payer/auditor-facing surfaces use this. */
export function llcLegalName(codeOrLlc, llcByCode = {}) {
  const row = resolveRow(codeOrLlc, llcByCode);
  if (!row) return "No LLC";
  return clean(row.name) || clean(row.llc_id) || "No LLC";
}

/** The DBA / operating name, trimmed, or null when the LLC has none. */
export function llcDbaName(codeOrLlc, llcByCode = {}) {
  const row = resolveRow(codeOrLlc, llcByCode);
  return row ? clean(row.dba_name) || null : null;
}

/**
 * DBA alone when there is one, else the legal name, else the code. This is the
 * everyday screen label — dropdowns, table cells, headers.
 */
export function llcShortName(codeOrLlc, llcByCode = {}) {
  const row = resolveRow(codeOrLlc, llcByCode);
  if (!row) return "No LLC";
  return clean(row.dba_name) || clean(row.name) || clean(row.llc_id) || "No LLC";
}

/**
 * "Abundant Peace (1 North American Investment Company LLC)" — DBA first, legal
 * in parentheses. Falls back to the legal name alone when there is no DBA (and
 * to the DBA alone, then the code, when there is no legal name).
 */
export function llcCombinedName(codeOrLlc, llcByCode = {}) {
  const row = resolveRow(codeOrLlc, llcByCode);
  if (!row) return "No LLC";
  const dba = clean(row.dba_name);
  const legal = clean(row.name);
  if (dba && legal && dba.toLowerCase() !== legal.toLowerCase()) {
    return `${dba} (${legal})`;
  }
  return legal || dba || clean(row.llc_id) || "No LLC";
}

/**
 * Sentence form: "Legal Name, dba Trading Name" (or the legal name alone when
 * there is no DBA). For prose like "… is always paid by <this>".
 */
export function llcProseName(codeOrLlc, llcByCode = {}) {
  const row = resolveRow(codeOrLlc, llcByCode);
  if (!row) return "";
  const dba = clean(row.dba_name);
  const legal = clean(row.name);
  if (!legal) return clean(row.llc_id) || dba || "";
  return dba && dba.toLowerCase() !== legal.toLowerCase()
    ? `${legal}, dba ${dba}`
    : legal;
}

/**
 * Lowercased haystack of every name an LLC answers to — DBA, legal name, and
 * code — for search boxes and sort keys. Someone typing EITHER name (or the
 * code) should match.
 */
export function llcSearchText(codeOrLlc, llcByCode = {}) {
  const row = resolveRow(codeOrLlc, llcByCode);
  if (!row) return "";
  return [row.dba_name, row.name, row.llc_id]
    .map(clean)
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/**
 * Backward-compatible name used by the collections screens. Historically
 * returned the legal name; now returns the everyday short label (DBA when
 * present, else legal). "No LLC" when the code is empty.
 */
export function llcDisplayName(codeOrLlc, llcByCode = {}) {
  const key = typeof codeOrLlc === "string" ? clean(codeOrLlc) : codeOrLlc;
  if (typeof key === "string" && !key) return "No LLC";
  return llcShortName(codeOrLlc, llcByCode);
}

/**
 * Short name plus the code in parentheses — "Abundant Peace (LLC-0002)". Used
 * where the reader also needs the canonical key (collections rollups). Falls
 * back to the bare code when there is no name to show.
 */
export function llcDisplayLabel(code, llcByCode = {}) {
  const key = clean(code);
  if (!key) return "No LLC";
  const row = (llcByCode && llcByCode[key]) || { llc_id: key, name: "", dba_name: null };
  const short = clean(row.dba_name) || clean(row.name);
  return short ? `${short} (${key})` : key;
}

/**
 * Sort LLC rows alphabetically by their displayed label (llcShortName —
 * DBA when present, else legal name, else code), case-insensitive. The
 * SINGLE sort every LLC picker in the app should use, so the order in the
 * dropdown always matches what the user reads, and every picker agrees.
 * Returns a NEW array; does not mutate the input.
 */
export function sortLlcsByLabel(llcs, llcByCode = {}) {
  return [...(llcs || [])].sort((a, b) =>
    llcShortName(a, llcByCode).localeCompare(llcShortName(b, llcByCode), undefined, { sensitivity: "base" })
  );
}

/**
 * Facility label in the UI form the business uses — "#12 Golden Heritage III".
 * PDFs and other external documents must strip the "#NN" prefix (CLAUDE.md
 * rule 8); this helper is for on-screen use only.
 */
export function facilityDisplayLabel(facility) {
  if (!facility) return "Unassigned home";
  const name = String(facility.name || "").trim() || "Unnamed home";
  if (/^#\d+/.test(name)) return name;
  return facility.home_number ? `#${facility.home_number} ${name}` : name;
}
