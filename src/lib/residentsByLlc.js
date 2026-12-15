// ─────────────────────────────────────────────────────────────────────────────
// Residents by LLC — the rules behind the Financial Reports report of the same
// name (Reports > Financial Reports > Resident Data > "Residents by LLC").
//
// READ ONLY. Nothing here writes, and nothing here decides placement, billing
// or occupancy. It reads existing resident rows and shapes them into a roster
// grouped by the LLC that owns the resident, for a screen, a CSV, an XLSX and
// a PDF.
//
// WHICH LLC a resident is under: `resident.llc_id`, matched against
// `llc.llc_id` — both are the LLC *code* text ("LLC-0013"), never the LLC
// row's uuid. CLAUDE.md §3 is explicit that `Resident.llc_id` is a
// denormalized convenience copy and that finance truth is
// Assignment → Facility → llc_id. This is a roster listing, not a finance
// calculation: it groups by the copy the resident row carries, which is what
// "one row per resident under their LLC" means and what
// syncResidentFromAssignment() keeps in step. No invoice, rate or payout is
// derived from it.
//
// HOW an LLC is NAMED: always through llcShortName() from @/lib/llcLabel — the
// DBA / operating name when the LLC has one ("Abundant Peace"), else the
// registered legal name. A bare code ("LLC-0013") is only ever the last resort
// for a code with no LLC row at all, because an unresolved key still beats an
// empty heading.
//
// HOME comes from resident.assigned_facility_id -> facility.display_name,
// falling back to facility.name with the UI-only "#NN " prefix stripped. That
// is homeName() from @/lib/billingContactResidents, reused rather than
// restated, for the same reason given there: this is a directory label, not a
// placement decision.
// ─────────────────────────────────────────────────────────────────────────────

import { llcShortName, llcSearchText } from "@/lib/llcLabel";
import { homeName, statusLabel } from "@/lib/billingContactResidents";

/** Shown when a resident has no room on file. */
export const NO_ROOM = "—";

/**
 * The Status filter's options. "Active" is the default: the report answers
 * "who is in our homes right now", and that is the only status that means
 * "still here" (see ACTIVE_STATUSES in billingContactResidents).
 *
 * "all" means every status, `pending` included — it is deliberately not a
 * hard-coded list of the three named ones, so a status added later is not
 * silently dropped from the one option that claims to show everything.
 */
export const STATUS_FILTERS = [
  { value: "active",     label: "Active" },
  { value: "discharged", label: "Discharged" },
  { value: "deceased",   label: "Deceased" },
  { value: "all",        label: "All Statuses" },
];

export const DEFAULT_STATUS_FILTER = "active";

/**
 * `resident.placement_type` labels. The column reports what is ON FILE and
 * nothing more: a resident with no placement_type reads "Not set", never
 * "In house". Bed-lease status is read from placement_type only — never
 * inferred from facility.facility_type (see src/lib/bedLeasePrivatePay.js,
 * which is explicit that the facility type is not the trigger).
 */
export const PLACEMENT_TYPE_LABELS = {
  in_house:    "In house",
  bed_lease:   "Bed lease",
  transferred: "Transferred",
};

/** "bed_lease" -> "Bed lease"; blank -> "Not set"; anything else title-cased. */
export function placementTypeLabel(value) {
  const key = String(value ?? "").trim();
  if (!key) return "Not set";
  if (PLACEMENT_TYPE_LABELS[key]) return PLACEMENT_TYPE_LABELS[key];
  const words = key.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// A row is live unless it is explicitly flagged deleted. `undefined` (a fetch
// that did not select the column) counts as live, never as deleted.
const notDeleted = (row) => row?.is_soft_deleted !== true;

const clean = (v) => String(v ?? "").trim();

/** "Doe, Jane" — the order the roster is read in. A nameless row is not blank. */
export function residentDisplayName(resident) {
  const last = clean(resident?.last_name);
  const first = clean(resident?.first_name);
  if (last && first) return `${last}, ${first}`;
  return last || first || "(no name)";
}

/** Case-insensitive "Last, First" comparison. */
function byName(a, b) {
  const last = a.lastName.localeCompare(b.lastName, "en", { sensitivity: "base" });
  if (last !== 0) return last;
  return a.firstName.localeCompare(b.firstName, "en", { sensitivity: "base" });
}

/** Does this resident pass the Status filter? */
export function matchesStatusFilter(resident, statusFilter = DEFAULT_STATUS_FILTER) {
  if (statusFilter === "all") return true;
  return clean(resident?.status) === statusFilter;
}

/**
 * One row per resident, already filtered and sorted by "Last, First".
 *
 * @param {object}   args
 * @param {object[]} args.residents        Every resident record
 * @param {object[]} args.facilities       Every facility record (home names)
 * @param {object[]} args.rooms            Every room record (room numbers)
 * @param {object[]} args.llcs             Every LLC record (names)
 * @param {string}   args.statusFilter     One of STATUS_FILTERS' values
 * @param {Set<string>|null} args.scopedLLCCodes  LLC codes the page's scope
 *        allows, or null for "no narrowing" (buildScopedLLCCodes's contract)
 * @param {string}   args.llcFilter        "all", or one LLC code to keep
 * @param {string|null} args.facilityId    Optional single home filter
 * @param {string|null} args.residentId    Optional single resident filter
 * @param {string}   args.search           Free text: resident, home, or LLC name
 * @returns {object[]}
 */
export function buildResidentsByLlcRows({
  residents = [],
  facilities = [],
  rooms = [],
  llcs = [],
  statusFilter = DEFAULT_STATUS_FILTER,
  scopedLLCCodes = null,
  llcFilter = "all",
  facilityId = null,
  residentId = null,
  search = "",
} = {}) {
  const facilityById = new Map((facilities || []).map(f => [f.id, f]));
  const roomById = new Map((rooms || []).map(r => [r.id, r]));
  const llcByCode = Object.fromEntries((llcs || []).filter(l => l?.llc_id).map(l => [l.llc_id, l]));

  const q = clean(search).toLowerCase();
  const wantedLlc = clean(llcFilter);

  const rows = [];
  for (const resident of residents || []) {
    if (!notDeleted(resident)) continue;
    if (!matchesStatusFilter(resident, statusFilter)) continue;
    if (residentId && resident.id !== residentId) continue;

    const code = clean(resident.llc_id);
    if (scopedLLCCodes && !scopedLLCCodes.has(code)) continue;
    if (wantedLlc && wantedLlc !== "all" && code !== wantedLlc) continue;
    if (facilityId && resident.assigned_facility_id !== facilityId) continue;

    const facility = facilityById.get(resident.assigned_facility_id);
    const room = roomById.get(resident.assigned_room_id);
    const row = {
      residentId: resident.id,
      name: residentDisplayName(resident),
      firstName: clean(resident.first_name),
      lastName: clean(resident.last_name),
      llcCode: code,
      llcName: llcShortName(code, llcByCode),
      home: homeName(facility),
      room: clean(room?.room_number) || NO_ROOM,
      moveInDate: resident.move_in_date || null,
      placementType: clean(resident.placement_type) || null,
      placementLabel: placementTypeLabel(resident.placement_type),
      status: clean(resident.status),
      statusLabel: statusLabel(resident.status),
    };

    // The search box matches the resident, their home, or either name of their
    // LLC (and the code), so typing a home or an entity narrows the roster too.
    if (q) {
      const haystack = [
        row.name,
        row.firstName,
        row.lastName,
        row.home,
        row.room,
        llcSearchText(code, llcByCode),
      ].join(" ").toLowerCase();
      if (!haystack.includes(q)) continue;
    }

    rows.push(row);
  }

  return rows.sort(byName);
}

/**
 * Group rows under their LLC, each group carrying its own resident count.
 *
 * Groups are ordered by the name shown on screen, so the headings read
 * alphabetically whether the label came from a DBA name or a legal name.
 *
 * @param {object[]} rows                 From buildResidentsByLlcRows
 * @param {object}   [options]
 * @param {boolean}  [options.includeEmpty=false]  Also list in-scope LLCs with
 *        no residents (the "Show LLCs with no residents" toggle). Off by
 *        default: a roster of empty headings is noise.
 * @param {object[]} [options.llcs=[]]     Every LLC record — only read when
 *        includeEmpty is on, to know which LLCs produced no rows
 * @param {Set<string>|null} [options.scopedLLCCodes=null]  Page scope
 * @param {string}   [options.llcFilter="all"]  In-report LLC filter
 * @returns {{llcCode: string, llcName: string, count: number, rows: object[]}[]}
 */
export function groupRowsByLlc(rows = [], {
  includeEmpty = false,
  llcs = [],
  scopedLLCCodes = null,
  llcFilter = "all",
} = {}) {
  const llcByCode = Object.fromEntries((llcs || []).filter(l => l?.llc_id).map(l => [l.llc_id, l]));
  const groups = new Map(); // llcCode -> group

  for (const row of rows) {
    if (!groups.has(row.llcCode)) {
      groups.set(row.llcCode, { llcCode: row.llcCode, llcName: row.llcName, count: 0, rows: [] });
    }
    const group = groups.get(row.llcCode);
    group.rows.push(row);
    group.count += 1;
  }

  if (includeEmpty) {
    const wanted = clean(llcFilter);
    for (const llc of llcs || []) {
      const code = clean(llc?.llc_id);
      if (!code || groups.has(code)) continue;
      if (scopedLLCCodes && !scopedLLCCodes.has(code)) continue;
      if (wanted && wanted !== "all" && code !== wanted) continue;
      groups.set(code, { llcCode: code, llcName: llcShortName(code, llcByCode), count: 0, rows: [] });
    }
  }

  return [...groups.values()].sort((a, b) =>
    a.llcName.localeCompare(b.llcName, "en", { sensitivity: "base" }),
  );
}

export const EXPORT_HEADERS = [
  "llc", "resident", "home", "room", "move_in_date", "placement_type", "status",
];

/**
 * The export payload for CSV / XLSX / PDF (see @/lib/reportExporters). The
 * grand total is the last line, so a printed copy carries the same figure the
 * screen does.
 */
export function buildResidentsByLlcExport(groups = [], { filename = "residents_by_llc", title = "Residents by LLC" } = {}) {
  const rows = [];
  for (const group of groups) {
    for (const r of group.rows) {
      rows.push([
        group.llcName,
        r.name,
        r.home,
        r.room,
        r.moveInDate || "",
        r.placementLabel,
        r.statusLabel,
      ]);
    }
  }
  const total = groups.reduce((sum, g) => sum + g.count, 0);
  rows.push([`Grand total — ${total} resident${total === 1 ? "" : "s"}`, "", "", "", "", "", ""]);
  return { filename, title, headers: EXPORT_HEADERS, rows };
}

/** Total residents across every group — the figure under the table. */
export function totalResidents(groups = []) {
  return groups.reduce((sum, g) => sum + g.count, 0);
}
