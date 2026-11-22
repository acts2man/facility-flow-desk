// ─────────────────────────────────────────────────────────────────────────────
// Billing Contacts Directory — which residents bill to each directory contact.
//
// DISPLAY AND EXPORT ONLY. Nothing here chooses an invoice recipient, writes a
// billing profile, or touches invoice delivery; it reads existing links and
// shapes them for a card, a clipboard string and a CSV.
//
// The link is billing_profile.billing_contact_id -> billing_contact.id. The
// denormalized billing_profile.billing_contact_name is deliberately NOT used:
// two directory entries can share a name (live data has two rows named
// "Jim Moore (conservator)", one payee_service with a resident and one "other"
// with none), so grouping by name would merge them. The id is the only key.
//
// Home comes from resident.assigned_facility_id -> facility.display_name,
// which is facility.name with the UI-only "#NN " prefix already stripped (see
// CLAUDE.md §15). Placement truth lives in the Assignment chain, but this is a
// directory label, not a placement or billing decision, and the page has no
// assignment fetch; `assigned_facility_id` is the denormalized convenience
// copy kept in sync by syncResidentFromAssignment().
// ─────────────────────────────────────────────────────────────────────────────

export const PAYEE_SERVICE = "payee_service";

/** Shown when a resident has no facility, or the facility has no name. */
export const NO_HOME = "No home on file";

/** Resident statuses that are "still here". Everything else is past. */
export const ACTIVE_STATUSES = new Set(["active"]);

const STATUS_LABELS = {
  active: "Active",
  discharged: "Discharged",
  deceased: "Deceased",
  pending: "Pending",
};

/** "discharged" -> "Discharged"; an unknown value is title-cased, not hidden. */
export function statusLabel(status) {
  const key = (status || "").trim();
  if (!key) return "Unknown";
  return STATUS_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1).replace(/_/g, " ");
}

export const isActiveResident = (resident) => ACTIVE_STATUSES.has((resident?.status || "").trim());

// A row is live unless it is explicitly flagged deleted. `undefined` (a fetch
// that didn't select the column) counts as live, never as deleted.
const notDeleted = (row) => row?.is_soft_deleted !== true;

/** facility.display_name, falling back to name with the "#NN " prefix stripped. */
export function homeName(facility) {
  const display = (facility?.display_name || "").trim();
  if (display) return display;
  const stripped = (facility?.name || "").replace(/^#\d+\s*/, "").trim();
  return stripped || NO_HOME;
}

const residentName = (r) => `${(r?.first_name || "").trim()} ${(r?.last_name || "").trim()}`.trim();

// Last name, then first name — the order the directory is read in.
function byName(a, b) {
  const last = (a.lastName || "").localeCompare(b.lastName || "", "en", { sensitivity: "base" });
  if (last !== 0) return last;
  return (a.firstName || "").localeCompare(b.firstName || "", "en", { sensitivity: "base" });
}

/**
 * contactId -> resident rows, deduped and sorted.
 *
 * A resident with two billing profiles pointing at the same contact appears
 * ONCE (deduped on resident id), which is why the count is "residents", not
 * "profiles". Soft-deleted profiles and soft-deleted residents are dropped, and
 * a profile whose resident is missing from the fetch is dropped rather than
 * rendered as a blank line.
 *
 * Returns a plain object so it is cheap to read in render and easy to assert on.
 */
export function buildResidentsByContact({ billingProfiles = [], residents = [], facilities = [] } = {}) {
  const residentById = new Map(residents.filter(notDeleted).map(r => [r.id, r]));
  const facilityById = new Map(facilities.map(f => [f.id, f]));

  const byContact = {};
  const seen = new Set(); // `${contactId}|${residentId}`

  for (const profile of billingProfiles) {
    if (!notDeleted(profile)) continue;
    const contactId = profile.billing_contact_id;
    if (!contactId) continue;
    const resident = residentById.get(profile.resident_id);
    if (!resident) continue;

    const dedupeKey = `${contactId}|${resident.id}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    (byContact[contactId] ||= []).push({
      residentId: resident.id,
      name: residentName(resident) || "(no name)",
      firstName: (resident.first_name || "").trim(),
      lastName: (resident.last_name || "").trim(),
      status: (resident.status || "").trim(),
      statusLabel: statusLabel(resident.status),
      home: homeName(facilityById.get(resident.assigned_facility_id)),
      isActive: isActiveResident(resident),
    });
  }

  for (const rows of Object.values(byContact)) rows.sort(byName);
  return byContact;
}

/** The rows a card shows: active only, or every status when `showPast`. */
export function visibleRows(rows = [], showPast = false) {
  return showPast ? rows : rows.filter(r => r.isActive);
}

/** Distinct home names of the rows shown, alphabetical, comma separated. */
export function homesLine(rows = []) {
  const homes = [...new Set(rows.map(r => r.home).filter(Boolean))];
  homes.sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
  return homes.join(", ");
}

export const CSV_HEADERS = ["Contact", "Resident", "Home", "Status"];

/** CSV body rows for one contact. A contact with nothing shown gets no rows. */
export function csvRowsForContact(contactName, rows = []) {
  return rows.map(r => [contactName, r.name, r.home, r.statusLabel]);
}

/**
 * CSV body rows for every payee_service contact in one file.
 *
 * A payee_service contact with no residents shown still gets ONE row, with the
 * resident, home and status columns blank, so the export really is "every
 * payee_service contact" and an empty one is visible rather than silently absent.
 */
export function csvRowsForAllPayeeServices(contacts = [], byContact = {}, showPast = false) {
  return contacts
    .filter(c => c.type === PAYEE_SERVICE)
    .flatMap(c => {
      const rows = visibleRows(byContact[c.id], showPast);
      return rows.length ? csvRowsForContact(c.name, rows) : [[c.name, "", "", ""]];
    });
}

/** Plain text a card's "Copy list" button puts on the clipboard. */
export function contactListText(contactName, rows = []) {
  const header = `${contactName} — ${rows.length} resident${rows.length === 1 ? "" : "s"}`;
  if (!rows.length) return `${header}\nNo residents linked to this contact.`;
  const lines = rows.map(r => `${r.name} — ${r.home} — ${r.statusLabel}`);
  return [header, "", ...lines, "", `Homes: ${homesLine(rows)}`].join("\n");
}

/**
 * "Homes by contact" — each home once, the residents under it, and the contact
 * each resident bills to. payee_service contacts only (this is the list CEPS
 * asked for: the care homes we send checks for).
 *
 * A resident linked to two payee_service contacts is listed under their home
 * once per contact, because the point of the list is who to send which check to.
 */
export function homesByContact(contacts = [], byContact = {}, showPast = false) {
  const homes = new Map(); // home -> rows

  for (const contact of contacts) {
    if (contact.type !== PAYEE_SERVICE) continue;
    for (const row of visibleRows(byContact[contact.id], showPast)) {
      if (!homes.has(row.home)) homes.set(row.home, []);
      homes.get(row.home).push({
        residentId: row.residentId,
        name: row.name,
        lastName: row.lastName,
        firstName: row.firstName,
        statusLabel: row.statusLabel,
        contactName: contact.name,
      });
    }
  }

  return [...homes.entries()]
    .map(([home, rows]) => ({ home, rows: rows.sort(byName) }))
    .sort((a, b) => a.home.localeCompare(b.home, "en", { sensitivity: "base" }));
}

/** Plain text the "Homes by contact" Copy button puts on the clipboard. */
export function homesByContactText(groups = []) {
  if (!groups.length) return "No payee service residents to list.";
  return groups
    .map(g => [`${g.home} (${g.rows.length})`, ...g.rows.map(r => `  ${r.name} — ${r.contactName}`)].join("\n"))
    .join("\n\n");
}
